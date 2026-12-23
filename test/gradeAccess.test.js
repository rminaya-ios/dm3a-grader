// Who may spend AI money, and how much per day (server/lib/gradeAccess.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeRedis } from './helpers/fakeRedis.js';

const require = createRequire(import.meta.url);
const { createGradeAccess, limitsFromEnv } = require('../server/lib/gradeAccess.js');

function setup(limits = {}) {
  const redis = fakeRedis();
  let today = '2026-12-23';
  const access = createGradeAccess({
    redis: redis.client, dayKey: () => today,
    limits: { account: 3, legacy: 2, code: 2, freeIp: 50, freeAll: 50, ...limits },
  });
  return { access, data: redis.data, redis, nextDay: () => { today = '2026-12-24'; } };
}
const account = { session: { uid: 'u1' }, ip: '1.1.1.1' };

test('a signed-out request with nothing to vouch for it is refused', async () => {
  const { access, data } = setup();
  for (const extra of [{}, { codeContext: { code: 'DM3A-NOSUCH' } }]) {
    const r = await access.admit({ session: null, ip: '1.1.1.1', ...extra });
    assert.deepEqual([r.ok, r.status, r.code], [false, 401, 'SIGN_IN_REQUIRED']);
  }
  const stale = await access.admit({ session: null, ip: '1.1.1.1', freeTicket: 'x'.repeat(32) });
  assert.equal(stale.code, 'TICKET_EXPIRED');
  assert.equal(data.size, 0);
});

test('a signed-in account has its own daily limit, reset the next day', async () => {
  const { access, nextDay } = setup();
  for (let i = 0; i < 3; i++) assert.equal((await access.admit(account)).ok, true);
  const over = await access.admit(account);
  assert.deepEqual([over.status, over.code], [429, 'ACCOUNT_LIMIT']);
  assert.equal((await access.admit({ ...account, session: { uid: 'u2' } })).ok, true);
  nextDay();
  assert.equal((await access.admit(account)).ok, true);
});

test('shared-password sessions share one limit', async () => {
  const { access } = setup();
  const legacy = (ip) => access.admit({ session: { legacy: true }, ip });
  assert.equal((await legacy('1.1.1.1')).ok, true);
  assert.equal((await legacy('2.2.2.2')).ok, true);
  assert.equal((await legacy('3.3.3.3')).ok, false);
});

test('a class code is checked on the server, whatever the browser claims', async () => {
  const { access, data } = setup();
  data.set('accesscode:DM3A-ABC234', JSON.stringify({ course: 'MATH110-03' }));
  const use = () => access.admit({ session: null, ip: '1.1.1.1', codeContext: { code: ' dm3a-abc234 ', course: 'FAKE' } });
  const r = await use();
  assert.deepEqual([r.kind, r.id, r.course, r.count], ['code', 'DM3A-ABC234', 'MATH110-03', 1]);
  await use();
  assert.equal((await use()).code, 'CODE_LIMIT');
});

test('free tier: five per email, counted here, and a burst cannot exceed it', async () => {
  const { access } = setup();
  const { ticket, remaining } = await access.freeAllowance('s@school.edu', '1.1.1.1');
  assert.equal(remaining, 5);
  const burst = await Promise.all(Array.from({ length: 12 }, () => access.admit({ session: null, ip: '1.1.1.1', freeTicket: ticket })));
  assert.equal(burst.filter((r) => r.ok).length, 5);
  assert.equal((await access.freeRemaining('s@school.edu')).remaining, 0);
  assert.deepEqual(await access.freeAllowance('s@school.edu', '1.1.1.1'), { used: 5, remaining: 0, max: 5, allowed: false, code: 'FREE_USED' });
});

test('free tier: new email addresses do not get around the network and site-wide limits', async () => {
  for (const limits of [{ freeIp: 3 }, { freeAll: 3 }]) {
    const { access } = setup(limits);
    let served = 0;
    for (let i = 0; i < 8; i++) {
      const a = await access.freeAllowance(`s${i}@school.edu`, '1.1.1.1');
      if (a.allowed && (await access.admit({ session: null, ip: '1.1.1.1', freeTicket: a.ticket })).ok) served++;
    }
    assert.equal(served, 3);
    assert.equal((await access.freeAllowance('new@school.edu', '1.1.1.1')).code, 'FREE_BUSY');
    assert.equal((await access.freeRemaining('s7@school.edu')).remaining, 5);
  }
});

test('a failed grading call gives the try back', async () => {
  const { access } = setup();
  const { ticket } = await access.freeAllowance('s@school.edu', '1.1.1.1');
  const r = await access.admit({ session: null, ip: '1.1.1.1', freeTicket: ticket });
  await r.refund();
  assert.equal((await access.freeRemaining('s@school.edu')).remaining, 5);
});

test('the work check needs the same pass, costs no submission, and cannot be replayed forever', async () => {
  const { access } = setup();
  assert.equal((await access.admitCheck({ session: null, ip: '1.1.1.1' })).status, 401);
  const { ticket } = await access.freeAllowance('s@school.edu', '1.1.1.1');
  let ok = 0;
  for (let i = 0; i < 30; i++) if ((await access.admitCheck({ session: null, ip: '1.1.1.1', freeTicket: ticket })).ok) ok++;
  assert.equal(ok, 15);
  assert.equal((await access.freeRemaining('s@school.edu')).remaining, 5);
});

test('Redis down: instructors keep grading, signed-out requests are refused', async () => {
  const down = async () => { throw new Error('down'); };
  const access = createGradeAccess({ redis: { get: down, set: down, incr: down, decr: down, expire: down }, dayKey: () => 'd' });
  assert.equal((await access.admit(account)).ok, true);
  const out = await access.admit({ session: null, ip: '1.1.1.1', codeContext: { code: 'DM3A-ABC234' } });
  assert.deepEqual([out.status, out.code], [503, 'UNAVAILABLE']);
});

test('limits come from the environment, with safe defaults', () => {
  assert.deepEqual(limitsFromEnv({}), { account: 600, legacy: 200, code: 100, freeIp: 20, freeAll: 100 });
  assert.equal(limitsFromEnv({ FREE_SITE_DAILY_MAX: '0' }).freeAll, 0);
  assert.equal(limitsFromEnv({ GRADE_ACCOUNT_DAILY_MAX: 'oops' }).account, 600);
});
