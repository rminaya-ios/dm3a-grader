// /api/admin/stats/validator-activity end to end, against the real server and a
// throwaway in-memory database. Owner-only (admin key), and no student name, email or
// Blackboard username reaches the response — not from legacy Submission rows that
// still carry them, and not from an audit item that somehow stored one.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startRealServer, serverRequire as require } from './helpers/realServer.js';

const mongoose = require('mongoose');
const User = require('./models/User.js');
const Submission = require('./models/Submission.js');

const KEY = 'test-admin-key-' + 'v'.repeat(24);
const ROSTER = [
  { studentName: 'Ada Testwell', studentEmail: 'ada.testwell@student.demo.edu', bbUsername: 'atestwell', alias: 'DEMO10-7F3K' },
  { studentName: 'Bruno Sample', studentEmail: 'bruno.sample@student.demo.edu', bbUsername: 'bsample', alias: 'DEMO10-QT92' },
  { studentName: 'Chen, Li', studentEmail: 'li.chen@student.demo.edu', bbUsername: 'lchen', alias: 'DEMO10-4XBN' },
];
const NEEDLES = ROSTER.flatMap((r) => [r.studentName, r.studentEmail, r.bbUsername, 'Testwell', 'Bruno', 'Sample']);
let srv, ana, ben;

const sub = (over) => ({
  courseCode: 'DEMO10', assignmentName: 'Quiz 1', pScore: 3, pLabel: 'P3',
  rubricBreakdown: { conceptualUnderstanding: 3, problemSolving: 3, workShown: 3, accuracy: 3 },
  ...over,
});

before(async () => {
  srv = await startRealServer({ ADMIN_DASHBOARD_KEY: KEY });
  [ana, ben] = await User.create([
    { email: 'ana@demo.edu', passwordHash: 'x', name: 'Dr. Ana Prof' },
    { email: 'ben@demo.edu', passwordHash: 'x', name: 'Ben Prof' },
  ]);
  await Submission.create([
    // Legacy rows with real names + emails, keyed by professorEmail only.
    sub({ professorEmail: 'ana@demo.edu', studentName: ROSTER[0].studentName, studentEmail: ROSTER[0].studentEmail, pLabel: 'P2', pScore: 2 }),
    sub({ professorEmail: 'ana@demo.edu', studentName: ROSTER[1].studentName, studentEmail: ROSTER[1].studentEmail }),
    // A blind, alias-only row for another instructor and assignment.
    sub({ professorEmail: 'ben@demo.edu', userId: ben._id, alias: ROSTER[2].alias, assignmentName: 'HW 4', pLabel: 'P4', pScore: 4 }),
    // CheckPoint bridge rows are not grading runs.
    sub({ professorEmail: 'ana@demo.edu', alias: ROSTER[2].alias, source: 'checkpoint', assignmentName: 'In-class check' }),
  ]);
  // An audit written straight to the collection (bypassing the API's whitelist), with a
  // name where an alias belongs — the route must still not let it out.
  await mongoose.connection.db.collection('auditBatches').insertOne({
    instructorId: ana._id, courseCode: 'DEMO10', assignment: 'Quiz 1', date: new Date(), seed: 'abc123',
    graded: 2, counts: { P4: 0, P3: 1, P2: 1, P1: 0 },
    p12Audited: 1, p12Errors: 0, p34Audited: 1, p34Errors: 1, identityErrors: 0, tightened: false,
    items: [
      { alias: ROSTER[0].alias, graderLevel: 'P2', instructorLevel: 'P2', errorType: null, aliasConfirmed: true },
      { alias: ROSTER[1].studentName, graderLevel: 'P3', instructorLevel: 'P2', errorType: 'level', aliasConfirmed: true },
    ],
  });
});
after(async () => { await srv?.stop(); });

const get = (key) => fetch(`${srv.base}/api/admin/stats/validator-activity?days=30`, { headers: key ? { 'x-admin-key': key } : {} });

test('validator activity: owner-only', async () => {
  assert.equal((await get()).status, 401);
  assert.equal((await get('not-the-key')).status, 401);
  assert.equal((await get(KEY)).status, 200);
});

test('validator activity: runs per instructor, audit merged, agreement rate', async () => {
  const body = await (await get(KEY)).json();
  const byEmail = Object.fromEntries(body.instructors.map((i) => [i.email, i]));
  assert.deepEqual(Object.keys(byEmail).sort(), ['ana@demo.edu', 'ben@demo.edu']);

  const anaRuns = byEmail['ana@demo.edu'].runs;
  assert.equal(anaRuns.length, 1, 'the recorded Quiz 1 and its audit are one run; the CheckPoint row is not a run');
  assert.equal(anaRuns[0].source, 'audit');
  assert.equal(anaRuns[0].papers, 2);
  assert.equal(anaRuns[0].agreement, 0.5);
  assert.deepEqual(anaRuns[0].items.map((i) => i.alias), [ROSTER[0].alias, 'SUB-2']);

  const benRuns = byEmail['ben@demo.edu'].runs;
  assert.equal(benRuns.length, 1);
  assert.equal(benRuns[0].assignment, 'HW 4');
  assert.deepEqual(benRuns[0].counts, { P4: 1, P3: 0, P2: 0, P1: 0 });
  assert.equal(benRuns[0].agreement, null);
});

test('validator activity: no student name, email or username anywhere in the response', async () => {
  const text = (await (await get(KEY)).text()).toLowerCase();
  const found = NEEDLES.filter((n) => text.includes(n.toLowerCase()));
  assert.deepEqual(found, [], 'student identity reached the admin page');
  assert.ok(!text.includes('@student.demo.edu'));
});
