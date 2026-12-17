// /api/admin/stats/by-user, end to end against the real server and a throwaway
// database: instructors are listed, and no student email or name reaches the admin
// dashboard — not even from legacy rows that still carry them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startRealServer, serverRequire as require } from './helpers/realServer.js';

const Submission = require('./models/Submission.js');
const KEY = 'test-admin-key-' + 'k'.repeat(24);
const STUDENTS = [
  { studentName: 'Ada Testwell', studentEmail: 'ada.testwell@student.demo.edu' },
  { studentName: 'Bruno Sample', studentEmail: 'bruno.sample@student.demo.edu' },
];
let srv;

const row = (over) => ({
  professorEmail: 'prof.one@demo.edu', courseCode: 'DEMO101', assignmentName: 'Quiz 1',
  pScore: 3, pLabel: 'P3',
  rubricBreakdown: { conceptualUnderstanding: 3, problemSolving: 3, workShown: 3, accuracy: 3 },
  ...over,
});

before(async () => {
  srv = await startRealServer({ ADMIN_DASHBOARD_KEY: KEY });
  await Submission.create([
    row({ ...STUDENTS[0] }), // legacy, name + email
    row({ ...STUDENTS[1], professorEmail: 'prof.two@demo.edu' }),
    row({ alias: 'DEMO10-7F3K' }), // blind
  ]);
});
after(async () => { await srv?.stop(); });

const get = (key) => fetch(`${srv.base}/api/admin/stats/by-user`, { headers: key ? { 'x-admin-key': key } : {} });

test('by-user: refused without the admin key', async () => {
  assert.equal((await get()).status, 401);
  assert.equal((await get('wrong-key')).status, 401);
});

test('by-user: lists instructors with their counts', async () => {
  const res = await get(KEY);
  assert.equal(res.status, 200);
  const body = await res.json();
  const byEmail = Object.fromEntries(body.professors.map((p) => [p.professorEmail, p.submissions]));
  assert.deepEqual(byEmail, { 'prof.one@demo.edu': 2, 'prof.two@demo.edu': 1 });
});

test('by-user: no student email or name anywhere in the response', async () => {
  const text = await (await get(KEY)).text();
  assert.equal(JSON.parse(text).students, undefined, 'the student list is gone');
  for (const s of STUDENTS) {
    assert.ok(!text.includes(s.studentEmail), 'a student email reached the dashboard');
    assert.ok(!text.toLowerCase().includes(s.studentName.toLowerCase()), 'a student name reached the dashboard');
  }
  assert.ok(!/@student\.demo\.edu/.test(text));
});
