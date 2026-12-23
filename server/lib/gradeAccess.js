// lib/gradeAccess.js
// DM3A Grader — who may spend AI money, and how much per day.
//
// /grade and /detect-work call a paid model. Until 2026-12 they answered anyone,
// signed in or not, with no limit. Every call now has to come from one of:
//
//   account   a signed-in instructor            → daily limit per account
//   legacy    the shared-password session       → one shared daily limit
//   code      a class access code               → the code's daily limit
//   free      a ticket from /student-check-allowance (a student using the free
//             tier by email)                    → 5 per email, plus a daily limit
//                                                 per network and one for the whole
//                                                 free tier
//
// The free tier's site-wide limit is the one that bounds the bill: anyone can type
// a new email address, so the per-email count alone limits nobody.
//
// A use is RESERVED before the AI call and handed back if the call fails, so a
// burst of simultaneous requests can't slip past a limit and a student never loses
// a free try to an outage.
//
// If Redis is unreachable, signed-in instructors keep grading (an outage must not
// stop a class set) and signed-out requests are refused: nothing can vouch for them.
//
// PRIVACY: a free ticket is a random string. The email it stands for stays in
// Redis; it never travels with the student's work (middleware/piiGuard.js) and is
// never logged.

const crypto = require('crypto');

const DAY_TTL_S = 129600; // ~36h, so daily counters clean themselves up
const TICKET_TTL_S = 30 * 60;
const STUDENT_FREE_MAX = 5;

const num = (v, fallback) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? n : fallback;
};

// Counts are AI calls. An instructor's paper usually takes two (a scan, then the
// grade); a student self-check takes one.
function limitsFromEnv(env = process.env) {
  return {
    account: num(env.GRADE_ACCOUNT_DAILY_MAX, 600),
    legacy: num(env.GRADE_LEGACY_DAILY_MAX, 200),
    code: num(env.CODE_DAILY_MAX, 100),
    freeIp: num(env.FREE_IP_DAILY_MAX, 20),
    freeAll: num(env.FREE_SITE_DAILY_MAX, 100),
  };
}

const MESSAGES = {
  SIGN_IN_REQUIRED: 'Please sign in to grade. Students: enter your class code or email and try again.',
  TICKET_EXPIRED: 'Your session timed out. Please press “Get my feedback” again.',
  ACCOUNT_LIMIT: 'This account has reached its daily grading limit. It resets at midnight Eastern. Contact support@dm3agrader.com if you need more today.',
  CODE_LIMIT: "This class code has reached today's limit. Please try again tomorrow.",
  FREE_USED: "You've used your free submissions. Ask your instructor for a class code.",
  FREE_BUSY: "Free feedback has reached today's limit. Please try again tomorrow, or use a class code from your instructor.",
  UNAVAILABLE: "We couldn't check your access just now. Please try again in a few minutes.",
};
const STATUS = { SIGN_IN_REQUIRED: 401, TICKET_EXPIRED: 401, UNAVAILABLE: 503 };

const refusal = (code) => ({ ok: false, status: STATUS[code] || 429, code, error: MESSAGES[code] });

function normalizeCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
}

const emailKey = (email) => `student:subs:${email}`;
const ticketKey = (t) => `freeticket:${t}`;

// `redis` needs get/set/incr/decr/expire/del. `dayKey` returns today's YYYY-MM-DD.
function createGradeAccess({ redis, dayKey, limits = limitsFromEnv() }) {
  const day = () => dayKey();
  const freeIpKey = (ip) => `freeip:${ip}:${day()}`;
  const freeAllKey = () => `freeall:${day()}`;
  const codeCountKey = (code) => `codecount:${code}:${day()}`;

  async function count(key) {
    return parseInt((await redis.get(key)) ?? 0, 10) || 0;
  }

  async function giveBack(keys) {
    for (const k of keys) {
      try { await redis.decr(k); } catch { /* the day's count stays one high; harmless */ }
    }
  }

  // Takes one use from every counter, or none. → { counts } or { over: code }.
  async function reserve(counters) {
    const taken = [];
    const counts = [];
    try {
      for (const c of counters) {
        const n = await redis.incr(c.key);
        taken.push(c.key);
        if (n === 1 && c.daily) await redis.expire(c.key, DAY_TTL_S);
        if (n > c.max) {
          await giveBack(taken);
          return { over: c.code };
        }
        counts.push(n);
      }
    } catch (err) {
      await giveBack(taken);
      throw err;
    }
    return { counts, keys: taken };
  }

  // Which door this request is using. → { kind, ... } or a refusal.
  async function identify({ session, codeContext, freeTicket }) {
    const code = normalizeCode(codeContext && codeContext.code);
    if (code) {
      const raw = await redis.get(`accesscode:${code}`);
      if (raw) {
        const meta = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return { ok: true, kind: 'code', id: code, course: meta.course || '' };
      }
    }
    const ticket = typeof freeTicket === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(freeTicket) ? freeTicket : '';
    if (ticket) {
      const email = await redis.get(ticketKey(ticket));
      if (email) return { ok: true, kind: 'free', id: String(email) };
    }
    if (session && session.uid) return { ok: true, kind: 'account', id: String(session.uid) };
    if (session && session.legacy) return { ok: true, kind: 'legacy', id: 'shared' };
    return refusal(ticket ? 'TICKET_EXPIRED' : 'SIGN_IN_REQUIRED');
  }

  function countersFor(who, ip) {
    if (who.kind === 'code') return [{ key: codeCountKey(who.id), max: limits.code, code: 'CODE_LIMIT', daily: true }];
    if (who.kind === 'free') {
      return [
        { key: emailKey(who.id), max: STUDENT_FREE_MAX, code: 'FREE_USED' },
        { key: freeIpKey(ip), max: limits.freeIp, code: 'FREE_BUSY', daily: true },
        { key: freeAllKey(), max: limits.freeAll, code: 'FREE_BUSY', daily: true },
      ];
    }
    return [{ key: `gradecalls:${who.kind}:${who.id}:${day()}`, max: limits[who.kind], code: 'ACCOUNT_LIMIT', daily: true }];
  }

  // Before a grading call. → { ok:true, kind, count, course, refund() } or a refusal.
  async function admit(reqInfo) {
    const { session, ip } = reqInfo;
    try {
      const who = await identify(reqInfo);
      if (!who.ok) return who;
      const r = await reserve(countersFor(who, ip));
      if (r.over) return refusal(r.over);
      return { ...who, count: r.counts[0], refund: () => giveBack(r.keys) };
    } catch (err) {
      console.error('[GRADE ACCESS] check failed:', err.message);
      if (session && session.uid) return { ok: true, kind: 'account', id: String(session.uid), count: 0, refund: async () => {} };
      return refusal('UNAVAILABLE');
    }
  }

  // Before the cheap "is there any work here?" call: same doors. It does not use up
  // a submission, but has its own ceiling so a valid ticket can't be replayed forever.
  async function admitCheck(reqInfo) {
    const { ip } = reqInfo;
    try {
      const who = await identify(reqInfo);
      if (!who.ok) return who;
      const base = who.kind === 'free' ? STUDENT_FREE_MAX : limits[who.kind];
      const counters = [{ key: `detect:${who.kind}:${who.id}:${day()}`, max: base * 3, code: 'FREE_BUSY', daily: true }];
      if (who.kind === 'free') {
        counters.push({ key: `detect:ip:${ip}:${day()}`, max: limits.freeIp * 3, code: 'FREE_BUSY', daily: true });
        counters.push({ key: `detect:all:${day()}`, max: limits.freeAll * 3, code: 'FREE_BUSY', daily: true });
      }
      const r = await reserve(counters);
      return r.over ? refusal(r.over) : who;
    } catch (err) {
      console.error('[GRADE ACCESS] check failed:', err.message);
      return refusal('UNAVAILABLE');
    }
  }

  // The free tier's front desk: how many tries are left, and a ticket for one.
  // Throws when Redis is down; the route answers 503.
  async function freeAllowance(email, ip) {
    const used = await count(emailKey(email));
    const remaining = Math.max(0, STUDENT_FREE_MAX - used);
    const out = { used, remaining, max: STUDENT_FREE_MAX };
    if (!remaining) return { ...out, allowed: false, code: 'FREE_USED' };
    if ((await count(freeIpKey(ip))) >= limits.freeIp || (await count(freeAllKey())) >= limits.freeAll) {
      return { ...out, allowed: false, code: 'FREE_BUSY', error: MESSAGES.FREE_BUSY };
    }
    const ticket = crypto.randomBytes(24).toString('base64url');
    await redis.set(ticketKey(ticket), email, { ex: TICKET_TTL_S });
    return { ...out, allowed: true, ticket };
  }

  async function freeRemaining(email) {
    const used = await count(emailKey(email));
    return { used, remaining: Math.max(0, STUDENT_FREE_MAX - used), max: STUDENT_FREE_MAX };
  }

  return { admit, admitCheck, freeAllowance, freeRemaining };
}

module.exports = { createGradeAccess, limitsFromEnv, normalizeCode, MESSAGES, STUDENT_FREE_MAX };
