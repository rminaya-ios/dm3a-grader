// The grading audit API end to end, against the real server and a throwaway in-memory
// database: a demo batch is audited and saved, the accuracy record reads it back, and no
// roster name ever lands in the auditBatches collection — not even when a client tries
// to send one.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startRealServer, serverRequire as require, sessionCookie } from './helpers/realServer.js';
import {
  snapshotPapers, buildQueue, applyTightening, buildAuditDoc, newSeed, papersLeft, accuracyStats, tighteningState, auditCsv,
} from '../src/audit/auditLogic.js';
import { LEVEL_VERSION } from '../src/levels.js';

const User = require('./models/User.js');
const AuditBatch = require('./models/AuditBatch.js');
const mongoose = require('mongoose');

const ROSTER = [
  { alias: 'DEMO10-7F3K', studentName: 'Ada Testwell', firstName: 'Ada', lastName: 'Testwell', bbUsername: 'atestwell', studentEmail: 'ada@demo.edu' },
  { alias: 'DEMO10-QT92', studentName: 'Bruno Sample', firstName: 'Bruno', lastName: 'Sample', bbUsername: 'bsample', studentEmail: 'bruno@demo.edu' },
  { alias: 'DEMO10-4XBN', studentName: 'Chen, Li', firstName: 'Li', lastName: 'Chen', bbUsername: 'lchen', studentEmail: 'li@demo.edu' },
  { alias: 'DEMO10-ZZ88', studentName: 'Dara Quill', firstName: 'Dara', lastName: 'Quill', bbUsername: 'dquill', studentEmail: 'dara@demo.edu' },
  { alias: 'DEMO10-M3WP', studentName: 'Eli Vantor', firstName: 'Eli', lastName: 'Vantor', bbUsername: 'evantor', studentEmail: 'eli@demo.edu' },
  { alias: 'DEMO10-H7RT', studentName: 'Fay Ostrow', firstName: 'Fay', lastName: 'Ostrow', bbUsername: 'fostrow', studentEmail: 'fay@demo.edu' },
];
const NEEDLES = ROSTER.flatMap((r) => [r.studentName, r.firstName, r.lastName, r.bbUsername, r.studentEmail]);
// Every key and string value in a record, checked for each roster name as a whole word
// (so the first name "Li" is caught on its own but not inside "aliasConfirmed").
function stringsIn(v, out = []) {
  if (v == null) return out;
  if (typeof v === 'string') { out.push(v); return out; }
  if (Array.isArray(v)) { v.forEach((x) => stringsIn(x, out)); return out; }
  if (typeof v === 'object') {
    if (typeof v.toHexString === 'function' || v instanceof Date) { out.push(String(v)); return out; }
    for (const [k, x] of Object.entries(v)) { out.push(k); stringsIn(x, out); }
  }
  return out;
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function findNames(record, needles) {
  const all = stringsIn(record);
  return needles.filter((n) => { const re = new RegExp(`(^|[^a-z0-9])${esc(n)}($|[^a-z0-9])`, 'i'); return all.some((s) => re.test(s)); });
}

const LEVELS = ['P1', 'P2', 'P3', 'P3', 'P4', 'P4'];

let srv, BASE, OWNER, OTHER;

async function call(method, url, { who, body } = {}) {
  const res = await fetch(BASE + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(who ? { Cookie: who.cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

// Every auditBatches document, raw from Mongo, checked for every roster name.
async function assertCollectionHasNoNames() {
  const raw = await mongoose.connection.db.collection('auditBatches').find({}).toArray();
  assert.ok(raw.length > 0, 'there is something to check');
  assert.deepEqual(findNames(raw, NEEDLES), [], 'a roster name was found in auditBatches');
  return raw;
}

// A demo batch: graded rows carrying real names in every place a name can hide.
function demoBatch() {
  const results = ROSTER.map((r, i) => ({
    studentName: `Student_${r.bbUsername}`, overallTier: LEVELS[i], levelVersion: LEVEL_VERSION,
    dimensions: { conceptualUnderstanding: LEVELS[i], problemSolving: LEVELS[i] },
    problems: [{ id: '1', tier: LEVELS[i], reasoning: `${r.studentName} set it up correctly` }],
    feedback: `Good effort, ${r.firstName}.`,
  }));
  const overrides = { [results[0].studentName]: { renamedName: ROSTER[0].studentName } };
  const mapping = Object.fromEntries(ROSTER.map((r, i) => [i, r.alias]));
  const papers = snapshotPapers(results, overrides, mapping, true);
  const seed = newSeed();
  let queue = buildQueue(papers, { seed });
  // The instructor agrees with everything except one sampled P3/P4 paper.
  const k = queue.items.findIndex((it) => it.graderLevel === 'P3' || it.graderLevel === 'P4');
  queue.items = queue.items.map((it, j) => ({ ...it, aliasConfirmed: true, ...(j === k
    ? { verdict: 'disagree', instructorLevel: it.graderLevel === 'P4' ? 'P3' : 'P2', errorType: 'level' }
    : { verdict: 'agree' }) }));
  queue = applyTightening(queue, papers);
  queue.items = queue.items.map((it) => (it.verdict ? it : { ...it, verdict: 'agree', aliasConfirmed: true }));
  return { papers, seed, queue };
}

before(async () => {
  srv = await startRealServer();
  BASE = srv.base;
  const mk = async (email) => {
    const user = await User.create({ email, passwordHash: 'x' });
    return { user, cookie: sessionCookie(user) };
  };
  OWNER = await mk('audit-owner@inst.edu');
  OTHER = await mk('audit-other@inst.edu');
});

after(async () => { if (srv) await srv.stop(); });

test('demo batch end to end: audit, tighten, save, read back, accuracy, CSV', async () => {
  const { papers, seed, queue } = demoBatch();
  assert.equal(queue.tightened, true, 'the P3/P4 miss pulled in the rest');
  assert.equal(queue.items.length, 6);
  assert.equal(papersLeft(queue), 0);

  const doc = buildAuditDoc({ courseCode: 'DEMO101', assignment: 'HW 5.1', date: '2026-11-03T15:00:00Z', seed, queue, papers });
  const put = await call('PUT', '/api/my/audit', { who: OWNER, body: doc });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.equal(put.data.batch.p34Errors, 1);
  assert.equal(put.data.batch.tightened, true);

  // Re-saving the same batch (a changed verdict) replaces it rather than adding one.
  const again = await call('PUT', '/api/my/audit', { who: OWNER, body: doc });
  assert.equal(again.status, 200);
  assert.equal(await AuditBatch.countDocuments({ seed }), 1);

  const list = await call('GET', '/api/my/audit?courseCode=demo101', { who: OWNER });
  assert.equal(list.status, 200);
  assert.equal(list.data.batches.length, 1);
  const [b] = list.data.batches;
  assert.equal(b.instructorId, undefined, 'the owner id is not echoed');
  assert.deepEqual(b.counts, { P4: 2, P3: 2, P2: 1, P1: 1 });
  assert.equal(b.items.length, 6);
  assert.ok(b.items.every((it) => /^DEMO10-[A-Z0-9]{4}$/.test(it.alias)));

  const stats = accuracyStats(list.data.batches);
  assert.equal(stats.audited, 6);
  assert.equal(stats.errors, 1);
  assert.equal(tighteningState(list.data.batches).tightenNext, true, 'the next batch in this course starts tightened');
  assert.match(auditCsv(list.data.batches), /^Date,Course,Assignment,/);

  // Another instructor sees none of it.
  const other = await call('GET', '/api/my/audit', { who: OTHER });
  assert.equal(other.status, 200);
  assert.equal(other.data.batches.length, 0);
  // Signed out: refused.
  assert.equal((await call('GET', '/api/my/audit')).status, 401);

  await assertCollectionHasNoNames();
});

test('a name sent by a client never reaches auditBatches', async () => {
  const { papers, seed, queue } = demoBatch();
  const good = buildAuditDoc({ courseCode: 'DEMO101', assignment: 'Quiz 2', date: '2026-11-10', seed, queue, papers });

  const attempts = [
    { ...good, items: good.items.map((it, i) => (i === 0 ? { ...it, alias: 'Ada Testwell' } : it)) },
    { ...good, items: good.items.map((it, i) => (i === 0 ? { ...it, alias: 'atestwell' } : it)) },
    { ...good, items: good.items.map((it, i) => (i === 0 ? { ...it, studentName: 'Bruno Sample' } : it)) },
    { ...good, studentEmail: 'li@demo.edu' },
    { ...good, assignment: 'Quiz 2 — ask dara@demo.edu' },
  ];
  for (const body of attempts) {
    const r = await call('PUT', '/api/my/audit', { who: OWNER, body: { ...body, seed: newSeed() } });
    assert.equal(r.status, 400, `accepted: ${JSON.stringify(body).slice(0, 200)}`);
  }
  // Unknown fields are dropped by the whitelist, not stored.
  const r = await call('PUT', '/api/my/audit', { who: OWNER, body: { ...good, notes: 'Fay Ostrow was absent', extra: { who: 'Eli Vantor' } } });
  assert.equal(r.status, 200);

  const raw = await assertCollectionHasNoNames();
  assert.ok(raw.every((d) => !('notes' in d) && !('extra' in d)));
  // Even a direct write that bypasses the route can't add a field the schema lacks.
  await assert.rejects(() => AuditBatch.create({ instructorId: OWNER.user._id, courseCode: 'X', date: new Date(), seed: 'ffffffffffffffff', studentName: 'Ada Testwell' }));
  await assertCollectionHasNoNames();
});
