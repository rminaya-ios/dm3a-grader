// /api/admin/stats/by-course against the real server and a throwaway database:
// students are counted by distinct alias (a number only), resubmissions are
// grouped by alias, and there is no cost field (it could only ever be partial).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startRealServer, serverRequire as require } from './helpers/realServer.js';

const Submission = require('./models/Submission.js');
const KEY = 'test-admin-key-' + 'k'.repeat(24);
let srv;

const row = (over) => ({
  professorEmail: 'prof.one@demo.edu', courseCode: 'DEMO101', assignmentName: 'Quiz 1',
  pScore: 3, pLabel: 'P3',
  rubricBreakdown: { conceptualUnderstanding: 3, problemSolving: 3, workShown: 3, accuracy: 3 },
  apiUsage: { estimatedCostUSD: 0.5 },
  ...over,
});

before(async () => {
  srv = await startRealServer({ ADMIN_DASHBOARD_KEY: KEY });
  await Submission.create([
    // DEMO101: 3 aliases; A resubmits Quiz 1 once → 4 papers, 1 beyond the first.
    row({ alias: 'DEMO1-AAAA' }),
    row({ alias: 'DEMO1-AAAA' }),
    row({ alias: 'DEMO1-BBBB' }),
    row({ alias: 'DEMO1-CCCC', assignmentName: 'Quiz 2' }),
    // A legacy row: email, no alias. Not counted as a student or a resubmission.
    row({ studentEmail: 'ada.testwell@student.demo.edu', studentName: 'Ada Testwell' }),
    // MATH200: one alias, two different assignments → no resubmission.
    row({ courseCode: 'MATH200', alias: 'MATH2-DDDD' }),
    row({ courseCode: 'MATH200', alias: 'MATH2-DDDD', assignmentName: 'Quiz 2' }),
  ]);
});
after(async () => { await srv?.stop(); });

const get = (key) => fetch(`${srv.base}/api/admin/stats/by-course`, { headers: key ? { 'x-admin-key': key } : {} });

test('by-course: refused without the admin key', async () => {
  assert.equal((await get()).status, 401);
});

test('by-course: distinct aliases counted, resubmissions grouped by alias', async () => {
  const { courses } = await (await get(KEY)).json();
  const by = Object.fromEntries(courses.map((c) => [c.courseCode, c]));
  assert.equal(by.DEMO101.submissions, 5);
  assert.equal(by.DEMO101.distinctStudents, 3);
  assert.equal(by.DEMO101.resubmissionRate, 1 / 4);
  assert.equal(by.MATH200.distinctStudents, 1);
  assert.equal(by.MATH200.resubmissionRate, 0);
});

test('by-course: no cost, and no alias, email or name in the response', async () => {
  const text = await (await get(KEY)).text();
  for (const c of JSON.parse(text).courses) assert.equal(c.estimatedCostUSD, undefined);
  assert.ok(!/estimatedCost/.test(text));
  assert.ok(!/DEMO1-|MATH2-/.test(text), 'aliases are counted, not listed');
  assert.ok(!/@student\.demo\.edu|Testwell/i.test(text));
});
