// The grading audit's rules (src/audit/auditLogic.js): which papers are checked, when
// the check widens, the accuracy bound, and that no student name reaches a record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newSeed, seededShuffle, highBandSampleSize, isInconsistent, buildQueue, applyTightening,
  tighteningState, itemDone, papersLeft, batchCounts, buildAuditDoc, snapshotPapers, safeAlias,
  clopperPearsonUpper, binomCdf, papersNeeded, accuracyStats, auditCsv, CSV_COLUMNS,
} from '../src/audit/auditLogic.js';
import { LEVEL_VERSION } from '../src/levels.js';

const paper = (i, level, extra = {}) => ({ paperIndex: i, alias: `MATH11-${'ABCDEFGHJK'[i % 10]}${i}XY`.slice(0, 11), level, dimensionLevels: [level, level], suggestedLevel: level, ...extra });
const agree = (it) => ({ ...it, verdict: 'agree' });
const disagree = (it, lvl = 'P1', errorType = 'level') => ({ ...it, verdict: 'disagree', instructorLevel: lvl, errorType, reviewed: true });

// ── Sampling ──────────────────────────────────────────────────────────────────
test('seed: 16 hex chars from crypto.getRandomValues, different every time', () => {
  const a = newSeed(), b = newSeed();
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.notEqual(a, b);
});

test('sample size: half of P3/P4 rounded up, at least 3, all when fewer than 3', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 10, 11, 20].map(highBandSampleSize), [0, 1, 2, 3, 3, 3, 3, 4, 5, 6, 10]);
});

test('the queue holds every P1/P2 paper and a seeded half of P3/P4', () => {
  const papers = [
    ...Array.from({ length: 4 }, (_, i) => paper(i, i % 2 ? 'P1' : 'P2')),
    ...Array.from({ length: 10 }, (_, i) => paper(10 + i, i % 2 ? 'P3' : 'P4')),
    { paperIndex: 99, alias: '', level: 'ERROR', dimensionLevels: [] },
  ];
  const q = buildQueue(papers, { seed: 'deadbeef00112233' });
  const low = q.items.filter((it) => it.graderLevel === 'P1' || it.graderLevel === 'P2');
  const high = q.items.filter((it) => it.graderLevel === 'P3' || it.graderLevel === 'P4');
  assert.equal(low.length, 4);
  assert.equal(high.length, 5);
  assert.equal(new Set(high.map((it) => it.paperIndex)).size, 5);
  assert.ok(!q.items.some((it) => it.paperIndex === 99), 'ungraded rows are not audited');
  assert.equal(q.tightened, false);
  // Same seed, same sample; a different seed draws differently (over a few tries).
  assert.deepEqual(buildQueue(papers, { seed: 'deadbeef00112233' }).items.map((it) => it.paperIndex), q.items.map((it) => it.paperIndex));
  const draws = new Set(['0000000000000001', '00000000000000ff', 'ffffffff00000000', '1234567890abcdef'].map((s) => buildQueue(papers, { seed: s }).items.map((it) => it.paperIndex).join()));
  assert.ok(draws.size > 1);
});

test('fewer than 3 P3/P4 papers: all of them are checked', () => {
  const q = buildQueue([paper(0, 'P3'), paper(1, 'P4'), paper(2, 'P2')], { seed: newSeed() });
  assert.equal(q.items.length, 3);
});

test('seeded shuffle is a permutation and roughly uniform', () => {
  const counts = Array(5).fill(0);
  for (let s = 0; s < 4000; s++) {
    const out = seededShuffle([0, 1, 2, 3, 4], s.toString(16).padStart(16, '0'));
    assert.deepEqual([...out].sort(), [0, 1, 2, 3, 4]);
    counts[out[0]]++;
  }
  for (const c of counts) assert.ok(c > 650 && c < 950, `first-slot count ${c} is far from 800`);
});

// ── Auto-flag ─────────────────────────────────────────────────────────────────
test('internal inconsistency: overall below or above every dimension', () => {
  assert.equal(isInconsistent('P2', ['P3', 'P3']), true);
  assert.equal(isInconsistent('P4', ['P2', 'P3']), true);
  assert.equal(isInconsistent('P3', ['P3', 'P3']), false);
  assert.equal(isInconsistent('P3', ['P2', 'P4']), false);
  assert.equal(isInconsistent('P2', []), false);
  const q = buildQueue([paper(0, 'P2', { dimensionLevels: ['P3', 'P4'], suggestedLevel: 'P3' })], { seed: newSeed() });
  const it = q.items[0];
  assert.equal(it.autoFlagged, true);
  assert.equal(it.verdict, 'disagree');
  assert.equal(it.errorType, 'inconsistent');
  assert.equal(it.instructorLevel, 'P3');
  assert.equal(itemDone(it), false, 'still waits for the instructor to look');
  assert.equal(itemDone({ ...it, reviewed: true }), true);
});

test('snapshot: an explicit overall override outside the dimensions is auto-flagged', () => {
  const row = { studentName: 'X', overallTier: 'P3', levelVersion: LEVEL_VERSION, dimensions: { conceptualUnderstanding: 'P3', problemSolving: 'P3' }, problems: [] };
  const papers = snapshotPapers([row], { X: { overall: 'P1' } }, {}, false);
  assert.equal(papers[0].level, 'P1');
  assert.equal(papers[0].priorOverall, 'P1');
  assert.equal(buildQueue(papers, { seed: newSeed() }).items[0].autoFlagged, true);
});

// ── Tightening ────────────────────────────────────────────────────────────────
test('a sampled P3/P4 Disagree pulls in every remaining P3/P4 paper', () => {
  const papers = Array.from({ length: 12 }, (_, i) => paper(i, i < 2 ? 'P2' : 'P3'));
  let q = buildQueue(papers, { seed: 'aaaaaaaabbbbbbbb' });
  assert.equal(q.items.length, 2 + 5);
  // A P1/P2 disagreement does not tighten.
  q = applyTightening({ ...q, items: q.items.map((it) => (it.graderLevel === 'P2' ? disagree(it) : it)) }, papers);
  assert.equal(q.tightened, false);
  assert.equal(q.items.length, 7);
  // A P3/P4 one does.
  const k = q.items.findIndex((it) => it.graderLevel === 'P3');
  q = applyTightening({ ...q, items: q.items.map((it, j) => (j === k ? disagree(it, 'P2') : it)) }, papers);
  assert.equal(q.tightened, true);
  assert.equal(q.items.length, 12);
  assert.equal(new Set(q.items.map((it) => it.paperIndex)).size, 12);
  // Earlier verdicts survive the expansion.
  assert.equal(q.items[k].verdict, 'disagree');
  assert.equal(papersLeft(q), 12 - 3);
});

test('a tightened batch checks every P3/P4 paper from the start', () => {
  const papers = Array.from({ length: 9 }, (_, i) => paper(i, 'P4'));
  const q = buildQueue(papers, { seed: newSeed(), tightened: true });
  assert.equal(q.items.length, 9);
  assert.equal(q.tightened, true);
});

test('3 clean batches in a row after a P3/P4 miss return to normal sampling', () => {
  const b = (day, p34Errors = 0, p12Errors = 0) => ({ date: `2026-10-${String(day).padStart(2, '0')}`, p34Errors, p12Errors });
  assert.deepEqual(tighteningState([]), { tightenNext: false, cleanStreak: 0 });
  assert.equal(tighteningState([b(1, 0, 2)]).tightenNext, false, 'P1/P2 errors alone never tighten');
  assert.deepEqual(tighteningState([b(1, 1)]), { tightenNext: true, cleanStreak: 0 });
  assert.deepEqual(tighteningState([b(1, 1), b(2), b(3)]), { tightenNext: true, cleanStreak: 2 });
  assert.deepEqual(tighteningState([b(1, 1), b(2), b(3), b(4)]), { tightenNext: false, cleanStreak: 0 });
  // An error of any kind restarts the count.
  assert.deepEqual(tighteningState([b(1, 1), b(2), b(3), b(4, 0, 1), b(5)]), { tightenNext: true, cleanStreak: 1 });
  // Order is by date, not by array position.
  assert.equal(tighteningState([b(4), b(3), b(2), b(1, 1)]).tightenNext, false);
  assert.equal(tighteningState([b(2), b(3), b(4), b(5, 1)]).tightenNext, true);
});

// ── Completion + counts ───────────────────────────────────────────────────────
test('a Disagree needs an error type, and a Level error needs a different level', () => {
  const it = buildQueue([paper(0, 'P3')], { seed: newSeed() }).items[0];
  assert.equal(itemDone(it), false);
  assert.equal(itemDone(agree(it)), true);
  assert.equal(itemDone({ ...it, verdict: 'disagree', instructorLevel: 'P3' }), false);
  assert.equal(itemDone({ ...it, verdict: 'disagree', instructorLevel: 'P3', errorType: 'level' }), false);
  assert.equal(itemDone({ ...it, verdict: 'disagree', instructorLevel: 'P2', errorType: 'level' }), true);
  assert.equal(itemDone({ ...it, verdict: 'disagree', instructorLevel: 'P3', errorType: 'wrong_student' }), true);
});

test('counts: errors by the grader band, wrong-student as a subset', () => {
  const papers = [paper(0, 'P1'), paper(1, 'P2'), paper(2, 'P3'), paper(3, 'P4'), paper(4, 'P4')];
  const q = buildQueue(papers, { seed: newSeed() });
  q.items = q.items.map((it) => (it.paperIndex === 0 ? disagree(it, 'P2')
    : it.paperIndex === 2 ? disagree(it, 'P3', 'wrong_student') : agree(it)));
  const c = batchCounts(q, papers);
  assert.deepEqual(c.counts, { P4: 2, P3: 1, P2: 1, P1: 1 });
  assert.equal(c.graded, 5);
  assert.deepEqual([c.p12Audited, c.p12Errors, c.p34Audited, c.p34Errors, c.identityErrors], [2, 1, 3, 1, 1]);
});

// ── Bound math ────────────────────────────────────────────────────────────────
test('Clopper-Pearson: the brief\'s self-checks — 0→59, 1→93, 2→124, 3→153 papers', () => {
  assert.deepEqual([0, 1, 2, 3].map((x) => papersNeeded(x)), [59, 93, 124, 153]);
  assert.ok(clopperPearsonUpper(0, 59) <= 0.05 && clopperPearsonUpper(0, 58) > 0.05);
  assert.ok(clopperPearsonUpper(1, 93) <= 0.05 && clopperPearsonUpper(1, 92) > 0.05);
  assert.ok(clopperPearsonUpper(2, 124) <= 0.05 && clopperPearsonUpper(2, 123) > 0.05);
  assert.ok(clopperPearsonUpper(3, 153) <= 0.05 && clopperPearsonUpper(3, 152) > 0.05);
});

test('Clopper-Pearson: known values and edges', () => {
  // Beta(2, 9) 0.95 quantile = 0.3942 (x=1, n=10); Beta(6, 15) = 0.4556 (x=5, n=20).
  assert.ok(Math.abs(clopperPearsonUpper(1, 10) - 0.3942) < 1e-3);
  assert.ok(Math.abs(clopperPearsonUpper(5, 20) - 0.4556) < 1e-3);
  assert.ok(Math.abs(clopperPearsonUpper(0, 10) - (1 - 0.05 ** 0.1)) < 1e-12);
  assert.equal(clopperPearsonUpper(5, 5), 1);
  assert.equal(clopperPearsonUpper(0, 0), 1);
  // At the bound, P(X <= x) is exactly 5%.
  assert.ok(Math.abs(binomCdf(2, 124, clopperPearsonUpper(2, 124)) - 0.05) < 1e-9);
  // Large n stays finite.
  const big = clopperPearsonUpper(10, 5000);
  assert.ok(big > 0.002 && big < 0.005);
});

test('accuracy stats + 95% verified badge', () => {
  const batch = (p12A, p12E, p34A, p34E) => ({ p12Audited: p12A, p12Errors: p12E, p34Audited: p34A, p34Errors: p34E, identityErrors: 0 });
  const s = accuracyStats([batch(30, 0, 29, 0)]);
  assert.equal(s.audited, 59);
  assert.equal(s.errors, 0);
  assert.equal(s.accuracy, 1);
  assert.equal(s.verified, true);
  const t = accuracyStats([batch(30, 1, 28, 0)]);
  assert.equal(t.verified, false);
  assert.equal(t.papersToVerify, 93 - 58);
  assert.ok(Math.abs(t.p12Accuracy - 29 / 30) < 1e-12);
  assert.equal(t.p34Accuracy, 1);
  assert.equal(accuracyStats([]).upperBound, null);
});

// ── CSV ───────────────────────────────────────────────────────────────────────
test('audit log CSV has exactly the agreed columns', () => {
  const csv = auditCsv([{ date: '2026-11-03T15:00:00.000Z', courseCode: 'MATH11003', assignment: 'HW 5.1, Part "A"', graded: 22,
    counts: { P4: 8, P3: 6, P2: 5, P1: 3 }, p12Audited: 8, p12Errors: 1, p34Audited: 7, p34Errors: 0, identityErrors: 1, tightened: true,
    items: [{ errorType: 'wrong_student' }] }]);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0], 'Date,Course,Assignment,Papers graded,P4,P3,P2,P1,P1/P2 audited,P1/P2 errors,P3/P4 audited,P3/P4 errors,Tightened,Notes');
  assert.equal(CSV_COLUMNS.length, 14);
  assert.equal(lines[1], '2026-11-03,MATH11003,"HW 5.1, Part ""A""",22,8,6,5,3,8,1,7,0,Yes,1 wrong-student');
});

// ── FERPA: no names, ever ─────────────────────────────────────────────────────
// A class whose results carry real names everywhere a name could hide: as the row's
// studentName (a non-secured course), in a rename override, in feedback, and in the
// Confirm Students mapping (which holds an email on a non-secured course).
const ROSTER = [
  { alias: 'MATH11-7F3K', studentName: 'Ada Testwell', firstName: 'Ada', lastName: 'Testwell', studentEmail: 'ada@demo.edu', bbUsername: 'atestwell' },
  { alias: 'MATH11-QT92', studentName: 'Bruno Sample', firstName: 'Bruno', lastName: 'Sample', studentEmail: 'bruno@demo.edu', bbUsername: 'bsample' },
  { alias: 'MATH11-4XBN', studentName: 'Chen, Li', firstName: 'Li', lastName: 'Chen', studentEmail: 'li@demo.edu', bbUsername: 'lchen' },
  { alias: 'MATH11-ZZ88', studentName: "Dara O'Brien", firstName: 'Dara', lastName: "O'Brien", studentEmail: 'dara@demo.edu', bbUsername: 'dobrien' },
];
const nameNeedles = ROSTER.flatMap((r) => [r.studentName, r.firstName, r.lastName, r.studentEmail, r.bbUsername]);
const row = (name, level, dims) => ({ studentName: name, overallTier: level, levelVersion: LEVEL_VERSION,
  dimensions: dims, problems: [{ id: '1', tier: level, reasoning: `${name} solved it` }], feedback: `Nice work, ${name}.` });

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
function assertNoNames(doc) {
  assert.deepEqual(findNames(doc, nameNeedles), [], 'a roster name appeared in an audit record');
}

test('the name check itself catches a name anywhere', () => {
  assert.deepEqual(findNames({ a: { b: ['x', 'Chen, Li'] } }, ['Li']), ['Li']);
  assert.deepEqual(findNames({ aliasConfirmed: true, dimensionLevels: [] }, ['Li']), []);
  assert.deepEqual(findNames({ 'ada@demo.edu': 1 }, ['ada@demo.edu']), ['ada@demo.edu']);
});

for (const vaulted of [true, false]) {
  test(`no roster name ever appears in an audit record (${vaulted ? 'secured' : 'non-secured'} course)`, () => {
    const results = [
      row('Student_atestwell', 'P1', { conceptualUnderstanding: 'P1', problemSolving: 'P1' }),
      row('Bruno Sample', 'P2', { conceptualUnderstanding: 'P2', problemSolving: 'P2' }),
      row('Chen, Li', 'P3', { conceptualUnderstanding: 'P3', problemSolving: 'P3' }),
      row("Dara O'Brien", 'P4', { conceptualUnderstanding: 'P4', problemSolving: 'P4' }),
    ];
    const overrides = { 'Student_atestwell': { renamedName: 'Ada Testwell' }, 'Chen, Li': { overall: 'P1' } };
    const mapping = vaulted
      ? { 0: 'MATH11-7F3K', 1: 'MATH11-QT92', 2: 'MATH11-4XBN', 3: 'MATH11-ZZ88' }
      : { 0: 'ada@demo.edu', 1: 'bruno@demo.edu', 2: 'li@demo.edu', 3: 'dara@demo.edu' };
    const papers = snapshotPapers(results, overrides, mapping, vaulted);
    assertNoNames(papers);
    const seed = newSeed();
    const q = buildQueue(papers, { seed });
    q.items = q.items.map((it, k) => (k === 0 ? { ...it, verdict: 'disagree', instructorLevel: 'P2', errorType: 'wrong_student', reviewed: true } : { ...agree(it), reviewed: true }));
    const doc = buildAuditDoc({ courseCode: 'math11003', assignment: 'HW 5.1', date: '2026-11-03', seed, queue: q, papers });
    assertNoNames(doc);
    for (const it of doc.items) assert.match(it.alias, vaulted ? /^MATH11-[A-Z0-9]{4}$/ : /^SUB-\d+$/);
    assert.equal(doc.courseCode, 'MATH11003');
  });
}

test('safeAlias lets only a course alias through', () => {
  assert.equal(safeAlias('math11-7f3k', 0), 'MATH11-7F3K');
  for (const bad of ['Ada Testwell', 'ada@demo.edu', 'Student_atestwell', 'atestwell', '', null, 'Chen, Li'])
    assert.equal(safeAlias(bad, 4), 'SUB-5');
});
