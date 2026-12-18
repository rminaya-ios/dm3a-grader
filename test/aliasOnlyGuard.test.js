// A course that already has a roster anywhere can never become alias-only, and an
// alias-only course can never gain a passphrase vault. Real server, in-memory database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startRealServer, serverRequire as require, sessionCookie } from './helpers/realServer.js';

const User = require('./models/User.js');
const Course = require('./models/Course.js');
const RosterVault = require('./models/RosterVault.js');

let srv, BASE, ME, OTHER;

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
const flagged = async (who, code) => !!(await Course.findOne({ userId: who.user._id, courseCode: code }).lean())?.aliasOnly;
const courseId = async (who, code) => String((await Course.findOne({ userId: who.user._id, courseCode: code }).lean())._id);
const BLOB = { v: 1, iv: 'abc', ct: 'ciphertext-only' };

before(async () => {
  srv = await startRealServer({ ROSTER_KEK: crypto.randomBytes(32).toString('base64'), ROSTER_KEK_VERSION: '1' });
  BASE = srv.base;
  const mk = async (email) => { const user = await User.create({ email, passwordHash: 'x' }); return { user, cookie: sessionCookie(user) }; };
  ME = await mk('me@inst.edu');
  OTHER = await mk('other@inst.edu');
});
after(async () => { await srv?.stop(); });

test('a course marked secured is refused', async () => {
  assert.equal((await call('PUT', '/api/my/courses/SEC1', { who: ME, body: { vaulted: true } })).status, 200);
  const res = await call('PUT', '/api/my/courses/SEC1', { who: ME, body: { aliasOnly: true } });
  assert.equal(res.status, 409);
  assert.match(res.data.error, /secured course/);
  assert.equal(await flagged(ME, 'SEC1'), false);
});

test('a passphrase vault I own is refused — even when the course says it is not secured', async () => {
  assert.equal((await call('PUT', '/api/my/courses/VLT1', { who: ME, body: {} })).status, 200);
  assert.equal((await call('PUT', '/api/courses/VLT1/roster-vault', { who: ME, body: { blob: BLOB } })).status, 200);
  const res = await call('PUT', '/api/my/courses/VLT1', { who: ME, body: { aliasOnly: true, vaulted: false } });
  assert.equal(res.status, 409);
  assert.match(res.data.error, /passphrase-secured roster/);
  assert.equal(await flagged(ME, 'VLT1'), false);
});

test('an ownerless vault for the code is refused (it would be claimed by this course)', async () => {
  await RosterVault.create({ courseId: 'OLD1', ownerId: null, blob: BLOB });
  assert.equal((await call('PUT', '/api/my/courses/OLD1', { who: ME, body: {} })).status, 200);
  assert.equal((await call('PUT', '/api/my/courses/OLD1', { who: ME, body: { aliasOnly: true } })).status, 409);
  assert.equal(await flagged(ME, 'OLD1'), false);
});

test("another instructor's vault on the same code does not block my course", async () => {
  await RosterVault.create({ courseId: 'SAME1', ownerId: OTHER.user._id, blob: BLOB });
  assert.equal((await call('PUT', '/api/my/courses/SAME1', { who: ME, body: { aliasOnly: true } })).status, 200);
  assert.equal(await flagged(ME, 'SAME1'), true);
});

test('a server roster with names is refused; one holding only aliases is not', async () => {
  assert.equal((await call('PUT', '/api/my/courses/NAMED1', { who: ME, body: {} })).status, 200);
  const named = await call('PUT', `/api/my/roster/${await courseId(ME, 'NAMED1')}`, { who: ME, body: { students: [{ alias: 'NAMED1-AB23', studentName: 'Ada Testwell' }] } });
  assert.equal(named.status, 200);
  const res = await call('PUT', '/api/my/courses/NAMED1', { who: ME, body: { aliasOnly: true } });
  assert.equal(res.status, 409);
  assert.match(res.data.error, /student details/);
  assert.equal(await flagged(ME, 'NAMED1'), false);

  assert.equal((await call('PUT', '/api/my/courses/BARE1', { who: ME, body: {} })).status, 200);
  assert.equal((await call('PUT', `/api/my/roster/${await courseId(ME, 'BARE1')}`, { who: ME, body: { students: [{ alias: 'BARE1-AB23' }] } })).status, 200);
  assert.equal((await call('PUT', '/api/my/courses/BARE1', { who: ME, body: { aliasOnly: true } })).status, 200);
});

test('a refused flag changes nothing else in the same request', async () => {
  const res = await call('PUT', '/api/my/courses/VLT1', { who: ME, body: { aliasOnly: true, professorEmail: 'changed@inst.edu' } });
  assert.equal(res.status, 409);
  assert.notEqual((await Course.findOne({ userId: ME.user._id, courseCode: 'VLT1' }).lean()).professorEmail, 'changed@inst.edu');
});

test('create and import apply the same rule', async () => {
  await RosterVault.create({ courseId: 'NEWV1', ownerId: ME.user._id, blob: BLOB });
  const created = await call('POST', '/api/my/courses', { who: ME, body: { courseCode: 'NEWV1', aliasOnly: true } });
  assert.equal(created.status, 409);
  assert.equal(await Course.exists({ userId: ME.user._id, courseCode: 'NEWV1' }), null);

  await RosterVault.create({ courseId: 'IMPV1', ownerId: ME.user._id, blob: BLOB });
  const imp = await call('POST', '/api/my/courses/import', { who: ME, body: { courses: [{ courseCode: 'IMPV1', aliasOnly: true }, { courseCode: 'IMPOK1', aliasOnly: true }] } });
  assert.equal(imp.status, 200);
  assert.equal(await flagged(ME, 'IMPV1'), false, 'imported, but not as alias-only');
  assert.equal(await flagged(ME, 'IMPOK1'), true, 'a clean course still imports as alias-only');
});

test('an alias-only course re-syncing its own flag is not re-checked into a refusal', async () => {
  assert.equal((await call('PUT', '/api/my/courses/SAME1', { who: ME, body: { aliasOnly: true, professorEmail: 'v@inst.edu' } })).status, 200);
});

test('an alias-only course cannot gain a passphrase vault', async () => {
  assert.equal((await call('PUT', '/api/my/courses/ALIAS9', { who: ME, body: { aliasOnly: true } })).status, 200);
  const res = await call('PUT', '/api/courses/ALIAS9/roster-vault', { who: ME, body: { blob: BLOB } });
  assert.equal(res.status, 409);
  assert.match(res.data.error, /alias-only course/);
  assert.equal(await RosterVault.exists({ courseId: 'ALIAS9' }), null);
});
