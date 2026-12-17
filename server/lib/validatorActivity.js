// lib/validatorActivity.js
// DM3A Grader — the owner-only "Validator activity" view: per instructor, the grading
// runs with date, course, assignment, paper count, level distribution and audit
// agreement rate. Pure: routes/adminStats.js runs the queries and hands the rows here.
//
// FERPA: the rows this module receives were selected field by field (no studentName,
// no studentEmail), and the only student-level value it ever outputs is a course alias
// from an audit item. Anything in that slot that is not alias-shaped is replaced by a
// position label, so a name can't come out even if one were stored by mistake.
//
// A "run" is one instructor + course + assignment + calendar day (US Eastern). Two
// sources describe runs:
//   • AuditBatch  — the instructor audited the run; carries counts and agreement.
//   • Submission  — the instructor clicked Confirm & record; level counts only.
// When both describe the same run, the audit wins (it has the agreement data).

const LEVELS = ['P4', 'P3', 'P2', 'P1'];
// A course alias as issued (PREFIX-XXXX) or a neutral position label (SUB-n) — the two
// shapes lib/auditRules.js lets into an audit item.
const SAFE_ALIAS = /^(?:[A-Z0-9]{1,8}-[A-Z0-9]{4,6}|SUB-\d{1,4})$/;
const TZ = 'America/New_York';

function dayKey(date, tz = TZ) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ');
const runKey = (owner, course, assignment, day) =>
  [owner, norm(course).toUpperCase(), norm(assignment).toLowerCase(), day].join('|');

// Agreement = papers audited without a level disagreement ÷ papers audited. The same
// definition as accuracyStats() in src/audit/auditLogic.js (checked by the tests).
function agreementRate(b) {
  const audited = (b.p12Audited || 0) + (b.p34Audited || 0);
  if (!audited) return null;
  return 1 - ((b.p12Errors || 0) + (b.p34Errors || 0)) / audited;
}

// The current term's first day in the dashboard time zone, as YYYY-MM-DD:
// Jan 1 (spring), Jun 1 (summer), Aug 1 (fall). The page lets the owner change it.
function semesterStart(now = new Date(), tz = TZ) {
  const [y, m] = dayKey(now, tz).split('-').map(Number);
  const month = m >= 8 ? 8 : m >= 6 ? 6 : 1;
  return `${y}-${String(month).padStart(2, '0')}-01`;
}

function safeAlias(alias, i) {
  const a = String(alias || '').trim().toUpperCase();
  return SAFE_ALIAS.test(a) ? a : `SUB-${i + 1}`;
}

// users:      [{ _id, name, email, linkedEmails }]
// audits:     AuditBatch rows (instructorId, courseCode, assignment, date, graded,
//             counts, p12Audited, p12Errors, p34Audited, p34Errors, identityErrors, items)
// recorded:   grouped Submission rows: { userId, professorEmail, courseCode,
//             assignmentName, day, P4, P3, P2, P1 }
// usage:      grouped GradingEvent rows since the semester start:
//             { ownerId, papers, calls, costUSD } — ownerId null = not signed in
function buildActivity({ users = [], audits = [], recorded = [], usage = [], tz = TZ } = {}) {
  const byEmail = new Map();
  const people = new Map();
  for (const u of users) {
    const id = String(u._id);
    people.set(id, { id, name: norm(u.name), email: String(u.email || '').toLowerCase() });
    for (const e of [u.email, ...(u.linkedEmails || [])]) if (e) byEmail.set(String(e).trim().toLowerCase(), id);
  }
  const ownerOf = (userId, email) => {
    if (userId) return String(userId);
    const e = String(email || '').trim().toLowerCase();
    return byEmail.get(e) || (e ? `unlinked:${e}` : 'unlinked:');
  };

  const runs = new Map();
  for (const r of recorded) {
    const owner = ownerOf(r.userId, r.professorEmail);
    const key = runKey(owner, r.courseCode, r.assignmentName, r.day);
    const counts = Object.fromEntries(LEVELS.map((l) => [l, Number(r[l]) || 0]));
    const prev = runs.get(key);
    if (prev) {
      for (const l of LEVELS) prev.counts[l] += counts[l];
      prev.papers = LEVELS.reduce((a, l) => a + prev.counts[l], 0);
      continue;
    }
    runs.set(key, {
      owner, date: r.day, courseCode: norm(r.courseCode).toUpperCase(), assignment: norm(r.assignmentName),
      papers: LEVELS.reduce((a, l) => a + counts[l], 0), counts,
      audited: 0, levelErrors: 0, identityErrors: 0, agreement: null, source: 'recorded', items: [],
    });
  }
  for (const b of audits) {
    const owner = ownerOf(b.instructorId, null);
    const day = dayKey(b.date, tz);
    const counts = Object.fromEntries(LEVELS.map((l) => [l, Number(b.counts && b.counts[l]) || 0]));
    runs.set(runKey(owner, b.courseCode, b.assignment, day), {
      owner, date: day, courseCode: norm(b.courseCode).toUpperCase(), assignment: norm(b.assignment),
      papers: Number(b.graded) || LEVELS.reduce((a, l) => a + counts[l], 0), counts,
      audited: (b.p12Audited || 0) + (b.p34Audited || 0),
      levelErrors: (b.p12Errors || 0) + (b.p34Errors || 0),
      identityErrors: b.identityErrors || 0,
      agreement: agreementRate(b),
      source: 'audit',
      items: (b.items || []).map((it, i) => ({
        alias: safeAlias(it.alias, i),
        graderLevel: LEVELS.includes(it.graderLevel) ? it.graderLevel : null,
        instructorLevel: LEVELS.includes(it.instructorLevel) ? it.instructorLevel : null,
        errorType: it.errorType || null,
      })),
    });
  }

  const out = new Map();
  const entry = (owner) => {
    if (!out.has(owner)) {
      const p = people.get(owner);
      out.set(owner, {
        id: p ? p.id : null,
        name: p ? p.name : owner.startsWith('unlinked:') ? '' : 'Account not found',
        email: p ? p.email : owner.startsWith('unlinked:') ? owner.slice('unlinked:'.length) : '',
        linked: !!p,
        runs: [],
        semester: { papers: 0, calls: 0, costUSD: 0 },
      });
    }
    return out.get(owner);
  };
  for (const run of runs.values()) {
    const { owner, ...rest } = run;
    entry(owner).runs.push(rest);
  }

  let notSignedIn = { papers: 0, calls: 0, costUSD: 0 };
  for (const u of usage) {
    const t = { papers: Number(u.papers) || 0, calls: Number(u.calls) || 0, costUSD: Number(u.costUSD) || 0 };
    if (!u.ownerId) { notSignedIn = t; continue; }
    // An owner id with no account (deleted user) is still counted, under its id.
    entry(String(u.ownerId)).semester = t;
  }

  const instructors = [...out.values()];
  for (const i of instructors) i.runs.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.courseCode.localeCompare(b.courseCode)));
  instructors.sort((a, b) => (b.semester.papers - a.semester.papers) || (b.runs.length - a.runs.length) || a.email.localeCompare(b.email));
  return { instructors, notSignedIn };
}

module.exports = { buildActivity, agreementRate, semesterStart, dayKey, safeAlias, LEVELS, TZ };
