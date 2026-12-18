// Alias-only courses, end to end against the real server and an in-memory database.
//
// An outside validator never uploads a roster. Their course holds { alias } entries
// and nothing else, results are recorded by alias, and an issued alias is permanent.
// This covers the server half: the course flag, the roster rule, alias permanence for
// name-less entries, and Confirm & record filing alias-only rows.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startRealServer, serverRequire as require, sessionCookie } from './helpers/realServer.js';

const User = require('./models/User.js');
const Course = require('./models/Course.js');
const Roster = require('./models/Roster.js');
const Submission = require('./models/Submission.js');

const CODE = 'VAL200';
const NAMED_CODE = 'NAMED101';
let srv, BASE, OWNER, COURSE_ID, NAMED_ID;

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

const LIST = [{ alias: 'VAL200-7F3K' }, { alias: 'VAL200-QT92' }, { alias: 'VAL200-4XBN' }];

before(async () => {
  srv = await startRealServer({ ROSTER_KEK: crypto.randomBytes(32).toString('base64'), ROSTER_KEK_VERSION: '1' });
  BASE = srv.base;
  const user = await User.create({ email: 'validator@inst.edu', passwordHash: 'x' });
  OWNER = { user, cookie: sessionCookie(user) };
  assert.equal((await call('PUT', `/api/my/courses/${CODE}`, { who: OWNER, body: { aliasOnly: true } })).status, 200);
  assert.equal((await call('PUT', `/api/my/courses/${NAMED_CODE}`, { who: OWNER, body: {} })).status, 200);
  COURSE_ID = String((await Course.findOne({ userId: user._id, courseCode: CODE }).lean())._id);
  NAMED_ID = String((await Course.findOne({ userId: user._id, courseCode: NAMED_CODE }).lean())._id);
});

after(async () => { await srv?.stop(); });

test('the course flag is stored, returned, and cannot be switched back off', async () => {
  const list = await call('GET', '/api/my/courses', { who: OWNER });
  const mine = list.data.courses.find((c) => c.courseCode === CODE);
  assert.equal(mine.aliasOnly, true);
  assert.equal(list.data.courses.find((c) => c.courseCode === NAMED_CODE).aliasOnly, false);

  // A stale browser copy syncing aliasOnly:false must not reopen the course to names.
  assert.equal((await call('PUT', `/api/my/courses/${CODE}`, { who: OWNER, body: { aliasOnly: false, professorEmail: 'v@inst.edu' } })).status, 200);
  const again = await Course.findById(COURSE_ID).lean();
  assert.equal(again.aliasOnly, true);
  assert.equal(again.professorEmail, 'v@inst.edu', 'the rest of the update still applies');
});

test('an alias-only list saves and reads back exactly', async () => {
  const put = await call('PUT', `/api/my/roster/${COURSE_ID}`, { who: OWNER, body: { students: LIST } });
  assert.equal(put.status, 200);
  assert.equal(put.data.studentCount, 3);
  const got = await call('GET', `/api/my/roster/${COURSE_ID}`, { who: OWNER });
  assert.equal(got.status, 200);
  assert.deepEqual(got.data.students, LIST);
});

test('no name, email, username or id can enter an alias-only course', async () => {
  for (const extra of [{ studentName: 'Ada Testwell' }, { firstName: 'Ada' }, { studentEmail: 'a@x.edu' }, { bbUsername: 'atest' }, { studentId: '0900' }]) {
    const students = [...LIST, { alias: 'VAL200-ZZ99', ...extra }];
    const res = await call('PUT', `/api/my/roster/${COURSE_ID}`, { who: OWNER, body: { students } });
    assert.equal(res.status, 400, `refused: ${Object.keys(extra)[0]}`);
    assert.match(res.data.error, /alias-only course/);
  }
  const blank = await call('PUT', `/api/my/roster/${COURSE_ID}`, { who: OWNER, body: { students: [...LIST, { alias: '  ' }] } });
  assert.equal(blank.status, 400, 'an empty alias is not an entry');
  const got = await call('GET', `/api/my/roster/${COURSE_ID}`, { who: OWNER });
  assert.deepEqual(got.data.students, LIST, 'a refused write changed nothing');
});

test('an ordinary course still accepts a named roster (the rule is per course)', async () => {
  const res = await call('PUT', `/api/my/roster/${NAMED_ID}`, { who: OWNER, body: { students: [{ alias: 'NAMED1-AB23', studentName: 'Ada Testwell' }] } });
  assert.equal(res.status, 200);
});

test('an issued alias cannot be removed or changed; adding cards keeps every one', async () => {
  const dropped = await call('PUT', `/api/my/roster/${COURSE_ID}`, { who: OWNER, body: { students: LIST.slice(1) } });
  assert.equal(dropped.status, 409, 'removing an issued card is refused');
  assert.deepEqual(dropped.data.violations.map((v) => v.from), ['VAL200-7F3K']);

  const swapped = [{ alias: 'VAL200-NEW9' }, ...LIST.slice(1)];
  assert.equal((await call('PUT', `/api/my/roster/${COURSE_ID}`, { who: OWNER, body: { students: swapped } })).status, 409, 'replacing one is refused too');

  const extended = [...LIST, { alias: 'VAL200-M8RT' }, { alias: 'VAL200-K4HW' }];
  const ok = await call('PUT', `/api/my/roster/${COURSE_ID}`, { who: OWNER, body: { students: extended } });
  assert.equal(ok.status, 200);
  const got = await call('GET', `/api/my/roster/${COURSE_ID}`, { who: OWNER });
  assert.deepEqual(got.data.students, extended);
  assert.equal((await Roster.findOne({ courseId: COURSE_ID }).lean()).studentCount, 5);
});

test('Confirm & record files alias-only rows and skips an alias not on the list', async () => {
  // Exactly what confirmRoster sends for a secured or alias-only course.
  const riskContext = {
    professorEmail: 'v@inst.edu', courseCode: CODE, assignmentName: 'Quiz 1', semesterTag: 'FA26',
    roster: [{ alias: 'VAL200-7F3K' }, { alias: 'VAL200-QT92' }],
  };
  const dims = { conceptualUnderstanding: 'P3', problemSolving: 'P3', workShown: 'P3', accuracy: 'P3' };
  const results = [
    { alias: 'VAL200-7F3K', overallTier: 'P3', dimensions: dims, feedback: 'ok' },
    { alias: 'VAL200-QT92', overallTier: 'P4', dimensions: { ...dims, accuracy: 'P4' }, feedback: 'ok' },
    { alias: 'VAL200-ZZZZ', overallTier: 'P2', dimensions: dims, feedback: 'not on the list' },
  ];
  const res = await call('POST', '/api/risk/record', { body: { riskContext, results } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.recorded, 2);
  assert.equal(res.data.skipped, 1);

  const rows = await Submission.find({ courseCode: CODE }).lean();
  assert.deepEqual(rows.map((r) => r.alias).sort(), ['VAL200-7F3K', 'VAL200-QT92']);
  for (const r of rows) {
    assert.ok(!r.studentName, 'no name on a recorded row');
    assert.ok(!r.studentEmail, 'no email on a recorded row');
  }
});

test('a name field in a record request is refused outright', async () => {
  const res = await call('POST', '/api/risk/record', {
    body: {
      riskContext: { professorEmail: 'v@inst.edu', courseCode: CODE, assignmentName: 'Quiz 1', roster: [{ alias: 'VAL200-7F3K', studentName: 'Ada' }] },
      results: [{ alias: 'VAL200-7F3K', overallTier: 'P3' }],
    },
  });
  assert.equal(res.status, 400);
});
