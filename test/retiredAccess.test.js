// The shared access password and 7-day trial passwords are retired (2026-12-17).
// Both still answer, with "retired", so an old bookmark or emailed password gets a
// clear message — and account sign-in is unaffected.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startRealServer, serverRequire as require } from './helpers/realServer.js';

const bcrypt = require('bcryptjs');
const User = require('./models/User.js');

let srv, BASE;
const post = async (url, body) => {
  const res = await fetch(BASE + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data, cookie: res.headers.get('set-cookie') || '' };
};

before(async () => {
  // A shared password IS configured, but the switch is off — as in production now.
  srv = await startRealServer({ ALLOW_LEGACY_LOGIN: 'false', LEGACY_SHARED_PASSWORD: 'shared-test-pass' });
  BASE = srv.base;
  await User.create({ email: 'instructor@inst.edu', passwordHash: await bcrypt.hash('account-pass-123', 10) });
});
after(async () => { await srv?.stop(); });

test('the shared password is refused as retired, even when it is correct', async () => {
  const res = await post('/api/auth/legacy-login', { password: 'shared-test-pass' });
  assert.equal(res.status, 403);
  assert.equal(res.data.retired, true);
  assert.match(res.data.error, /retired/);
  assert.equal(res.cookie.includes('dm3a_session'), false, 'no session is issued');
});

test('trial passwords: requesting one is refused, and none validates', async () => {
  const req = await post('/request-trial', { email: 'new@inst.edu' });
  assert.equal(req.status, 410);
  assert.equal(req.data.retired, true);
  assert.equal(req.data.success, false);
  const val = await post('/validate-trial', { password: 'trial-abc234' });
  assert.equal(val.status, 200);
  assert.equal(val.data.valid, false);
  assert.equal(val.data.reason, 'retired');
});

test('account sign-in still works', async () => {
  const ok = await post('/api/auth/login', { email: 'instructor@inst.edu', password: 'account-pass-123' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.ok(ok.cookie.includes('dm3a_session='), 'a session cookie is issued');
  const bad = await post('/api/auth/login', { email: 'instructor@inst.edu', password: 'wrong-pass-999' });
  assert.equal(bad.status, 401);
});
