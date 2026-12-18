// Setup layouts (src/setupLayout.js): who sees which, the section order, and what
// each course card offers. Server half: the account preference and the once-only
// Course Coverage mark (real server, in-memory database).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  layoutOf, CLASSIC_SECTIONS, GUIDED_SECTIONS, GUIDED_MORE_OPTIONS, courseCardModel, confirmsDanger,
} from '../src/setupLayout.js';
import { startRealServer, serverRequire as require, sessionCookie } from './helpers/realServer.js';

const User = require('./models/User.js');

// ── Pure layout rules ────────────────────────────────────────────────────────
test('existing accounts, legacy sessions and unknown values are Classic; only "guided" is Guided', () => {
  assert.equal(layoutOf(null), 'classic');
  assert.equal(layoutOf({ email: 'old@inst.edu' }), 'classic', 'an account from before the field existed');
  assert.equal(layoutOf({ layout: 'classic' }), 'classic');
  assert.equal(layoutOf({ layout: 'something-else' }), 'classic');
  assert.equal(layoutOf({ layout: 'guided' }), 'guided');
});

test('Classic keeps today\'s order; Guided leads with Course, then Subject, Assignment, uploads', () => {
  assert.deepEqual(CLASSIC_SECTIONS, [
    'subject', 'assignmentName', 'rubricNotes', 'dimensions', 'problems',
    'course', 'professorEmail', 'sessionDetails', 'manageCourses', 'uploads', 'grade',
  ]);
  assert.deepEqual(GUIDED_SECTIONS, ['course', 'subject', 'assignmentName', 'uploads', 'moreOptions', 'grade']);
  // Nothing is lost: every Classic field is either on the Guided screen, under More
  // options, or (Manage Courses) its own page.
  const guidedCovers = new Set([...GUIDED_SECTIONS, ...GUIDED_MORE_OPTIONS, 'manageCourses']);
  for (const s of CLASSIC_SECTIONS) assert.ok(guidedCovers.has(s), `${s} is reachable in Guided`);
  for (const s of GUIDED_MORE_OPTIONS) assert.ok(!GUIDED_SECTIONS.includes(s), `${s} is collapsed, not on the main form`);
});

const card = (course, ctx) => courseCardModel({ courseCode: 'C1', roster: [], ...course }, ctx);

test('each course status leads with its two main actions', () => {
  assert.deepEqual(card({ vaulted: true }, { unlocked: false }).primary, ['unlock', 'print-cards']);
  assert.deepEqual(card({ vaulted: true }, { unlocked: true }).primary, ['view-aliases', 'print-cards']);
  assert.deepEqual(card({ aliasOnly: true }, { unlocked: true, cardCount: 25 }).primary, ['print-cards', 'add-cards']);
  assert.equal(card({ aliasOnly: true }, { unlocked: true, cardCount: 25 }).label, 'Alias-only · 25 cards');
  assert.deepEqual(card({}, { vaultSeen: false, signedIn: true }).primary, ['import-csv', 'make-alias-only']);
  assert.deepEqual(card({ roster: [{ studentName: 'A' }, { studentName: 'B' }] }).primary, ['secure', 'edit']);
  assert.equal(card({ roster: [{ studentName: 'A' }] }).label, '1 student · not secured');
  for (const c of [card({ vaulted: true }), card({ aliasOnly: true }), card({}), card({ roster: [{}] })]) {
    assert.equal(c.primary.length, 2);
  }
});

test('a vault found on the server makes an un-flagged course read as secured', () => {
  const m = card({}, { vaultSeen: true });
  assert.equal(m.kind, 'secured-locked');
  assert.equal(m.offer, 'hidden', 'never offered alias-only');
});

test('alias-only and empty courses never show passphrase, Secure roster or admin-key items', () => {
  for (const m of [card({ aliasOnly: true }), card({}, { vaultSeen: false })]) {
    assert.equal(m.showPassphrase, false);
    assert.equal(m.showSecure, false);
    assert.equal(m.showAccessCode, false);
    assert.ok(!m.primary.includes('secure'));
  }
  for (const m of [card({ vaulted: true }), card({ roster: [{ studentName: 'A' }] })]) {
    assert.equal(m.showAccessCode, true, 'other courses keep them (under Advanced)');
  }
});

test('Purge and Delete appear only in the danger area', () => {
  const kinds = [card({ vaulted: true }, { unlocked: true }), card({ aliasOnly: true }), card({}), card({ roster: [{}] })];
  for (const m of kinds) {
    assert.ok(!m.primary.includes('purge-vault') && !m.primary.includes('delete-course'));
    assert.ok(m.danger.includes('delete-course'));
  }
  assert.deepEqual(card({ vaulted: true }).danger, ['purge-vault', 'delete-course']);
  assert.deepEqual(card({ aliasOnly: true }).danger, ['delete-course'], 'nothing to purge on an alias-only course');
});

test('the empty-course alias-only offer follows the vault lookup', () => {
  assert.equal(card({ id: 'x' }, { vaultSeen: false, signedIn: true }).offer, 'offer');
  assert.equal(card({ id: 'x' }, { vaultSeen: undefined, signedIn: true }).offer, 'checking');
  assert.equal(card({ id: 'x' }, { vaultSeen: null, signedIn: true }).offer, 'check-failed');
  assert.equal(card({ id: 'x' }, { vaultSeen: false, signedIn: false }).offer, 'sign-in');
});

test('danger actions need the course code typed back', () => {
  const c = { courseCode: 'MATH110-05' };
  assert.equal(confirmsDanger(c, 'MATH110-05'), true);
  assert.equal(confirmsDanger(c, ' math110-05 '), true);
  assert.equal(confirmsDanger(c, 'MATH110'), false);
  assert.equal(confirmsDanger(c, ''), false);
  assert.equal(confirmsDanger(c, null), false);
});

// ── Server: the preference and the once-only guide mark ───────────────────────
let srv, BASE;
const call = async (method, url, { cookie, body } = {}) => {
  const res = await fetch(BASE + url, {
    method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
};

before(async () => { srv = await startRealServer(); BASE = srv.base; });
after(async () => { await srv?.stop(); });

test('an account created before Guided reads as Classic; a new sign-up starts Guided', async () => {
  // Simulate a pre-existing document with no layout field at all.
  const old = await User.create({ email: 'existing@inst.edu', passwordHash: 'x' });
  await User.collection.updateOne({ _id: old._id }, { $unset: { layout: '', coverageGuideSeenAt: '' } });
  const me = await call('GET', '/api/auth/me', { cookie: sessionCookie(old) });
  assert.equal(me.data.user.layout, 'classic');
  assert.equal(me.data.user.coverageGuideSeenAt, null);

  const reg = await call('POST', '/api/auth/register', { body: { email: 'newcolleague@inst.edu', password: 'a-long-enough-password-1', name: 'New Colleague' } });
  assert.ok(reg.status === 200 || reg.status === 201, JSON.stringify(reg.data));
  const created = await User.findOne({ email: 'newcolleague@inst.edu' }).lean();
  assert.equal(created.layout, 'guided');
});

test('the layout switch saves either way, and rejects anything else', async () => {
  const u = await User.create({ email: 'switcher@inst.edu', passwordHash: 'x' });
  const cookie = sessionCookie(u);
  assert.equal((await call('PUT', '/api/auth/me/prefs', { cookie, body: { layout: 'guided' } })).data.user.layout, 'guided');
  assert.equal((await call('PUT', '/api/auth/me/prefs', { cookie, body: { layout: 'classic' } })).data.user.layout, 'classic');
  assert.equal((await call('PUT', '/api/auth/me/prefs', { cookie, body: { layout: 'fancy' } })).status, 400);
  assert.equal((await User.findById(u._id).lean()).layout, 'classic');
});

test('Course Coverage is marked seen once, and never cleared', async () => {
  const u = await User.create({ email: 'guide@inst.edu', passwordHash: 'x' });
  const cookie = sessionCookie(u);
  const first = await call('PUT', '/api/auth/me/prefs', { cookie, body: { coverageGuideSeen: true } });
  const seenAt = first.data.user.coverageGuideSeenAt;
  assert.ok(seenAt);
  await new Promise((r) => setTimeout(r, 20));
  const again = await call('PUT', '/api/auth/me/prefs', { cookie, body: { coverageGuideSeen: true } });
  assert.equal(again.data.user.coverageGuideSeenAt, seenAt, 'the first dismissal is kept');
  await call('PUT', '/api/auth/me/prefs', { cookie, body: { coverageGuideSeen: false } });
  assert.equal(String((await User.findById(u._id).lean()).coverageGuideSeenAt.toISOString()), seenAt);
});

test('preferences need an account session; one account cannot touch another', async () => {
  assert.equal((await call('PUT', '/api/auth/me/prefs', { body: { layout: 'guided' } })).status, 401);
  const a = await User.create({ email: 'a@inst.edu', passwordHash: 'x' });
  const b = await User.create({ email: 'b@inst.edu', passwordHash: 'x' });
  // The route takes no user id at all — only the session decides whose record changes.
  await call('PUT', '/api/auth/me/prefs', { cookie: sessionCookie(a), body: { layout: 'guided', userId: String(b._id), email: 'b@inst.edu' } });
  assert.equal((await User.findById(a._id).lean()).layout, 'guided');
  assert.equal((await User.findById(b._id).lean()).layout, 'classic');
});
