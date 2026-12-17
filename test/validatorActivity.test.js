// lib/validatorActivity.js — how grading runs are grouped per instructor, how audits
// merge with recorded runs, and that the agreement rate is the same number the
// instructor's own accuracy dashboard shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serverRequire as require } from './helpers/realServer.js';
import { accuracyStats } from '../src/audit/auditLogic.js';

const { buildActivity, agreementRate, semesterStart, dayKey, safeAlias } = require('./lib/validatorActivity.js');

const ANA = { _id: 'u1', name: 'Dr. Ana Prof', email: 'ana@demo.edu', linkedEmails: ['ana@school.demo.edu'] };
const BEN = { _id: 'u2', name: 'Ben Prof', email: 'ben@demo.edu', linkedEmails: [] };
// 15:00 UTC = 10:00 Eastern on the same calendar day.
const AT = (d) => new Date(`${d}T15:00:00Z`);

const audit = (over = {}) => ({
  instructorId: 'u1', courseCode: 'MATH110-05', assignment: 'Quiz 3', date: AT('2026-12-04'),
  graded: 10, counts: { P4: 3, P3: 4, P2: 2, P1: 1 },
  p12Audited: 3, p12Errors: 0, p34Audited: 4, p34Errors: 1, identityErrors: 0,
  items: [
    { alias: 'M110-7F3K', graderLevel: 'P2', instructorLevel: 'P2', errorType: null },
    { alias: 'M110-QT92', graderLevel: 'P3', instructorLevel: 'P2', errorType: 'level' },
  ],
  ...over,
});
const rec = (over = {}) => ({
  userId: null, professorEmail: 'ana@demo.edu', courseCode: 'MATH110-05', assignmentName: 'Quiz 3',
  day: '2026-12-04', P4: 3, P3: 4, P2: 2, P1: 1, ...over,
});

test('agreement: the same number accuracyStats gives the instructor', () => {
  for (const b of [audit(), audit({ p12Errors: 2, p34Errors: 0 }), audit({ p12Audited: 1, p12Errors: 1, p34Audited: 0, p34Errors: 0 })]) {
    assert.equal(agreementRate(b), accuracyStats([b]).accuracy);
  }
  assert.equal(agreementRate(audit({ p12Audited: 0, p34Audited: 0, p12Errors: 0, p34Errors: 0 })), null, 'nothing audited ⇒ no rate');
  // 7 audited, 1 disagreement.
  assert.ok(Math.abs(agreementRate(audit()) - 6 / 7) < 1e-12);
});

test('runs: an audited run wins over the recorded copy of the same run', () => {
  const { instructors } = buildActivity({ users: [ANA], audits: [audit()], recorded: [rec()] });
  assert.equal(instructors.length, 1);
  const [run] = instructors[0].runs;
  assert.equal(instructors[0].runs.length, 1);
  assert.equal(run.source, 'audit');
  assert.equal(run.papers, 10);
  assert.deepEqual(run.counts, { P4: 3, P3: 4, P2: 2, P1: 1 });
  assert.ok(Math.abs(run.agreement - 6 / 7) < 1e-12);
  assert.equal(run.date, '2026-12-04');
});

test('runs: a recorded run with no audit shows counts and no agreement', () => {
  const { instructors } = buildActivity({ users: [ANA], recorded: [rec({ assignmentName: 'HW 7', P4: 1, P3: 0, P2: 0, P1: 1 })] });
  const [run] = instructors[0].runs;
  assert.equal(run.source, 'recorded');
  assert.equal(run.papers, 2);
  assert.equal(run.agreement, null);
  assert.deepEqual(run.items, []);
});

test('runs: same day, different assignment ⇒ two runs; same run recorded twice ⇒ summed', () => {
  const { instructors } = buildActivity({
    users: [ANA],
    recorded: [rec(), rec({ assignmentName: 'HW 7' }), rec({ assignmentName: '  quiz   3 ', P4: 1, P3: 0, P2: 0, P1: 0 })],
  });
  const runs = instructors[0].runs;
  assert.equal(runs.length, 2);
  assert.equal(runs.find((r) => r.assignment.toLowerCase() === 'quiz 3').papers, 11);
});

test('instructors: kept apart, and a linked school email maps to the same account', () => {
  const { instructors } = buildActivity({
    users: [ANA, BEN],
    audits: [audit({ instructorId: 'u2', assignment: 'Exam 1' })],
    recorded: [rec({ professorEmail: 'ANA@school.demo.edu' }), rec({ userId: 'u2', assignment: 'x', assignmentName: 'HW 1' })],
  });
  const ana = instructors.find((i) => i.email === 'ana@demo.edu');
  const ben = instructors.find((i) => i.email === 'ben@demo.edu');
  assert.equal(ana.runs.length, 1);
  assert.equal(ana.name, 'Dr. Ana Prof');
  assert.deepEqual(ben.runs.map((r) => r.assignment).sort(), ['Exam 1', 'HW 1']);
});

test('instructors: an email with no account is listed as unlinked, not merged into someone', () => {
  const { instructors } = buildActivity({ users: [ANA], recorded: [rec({ professorEmail: 'stranger@demo.edu' })] });
  assert.equal(instructors.length, 1);
  assert.equal(instructors[0].linked, false);
  assert.equal(instructors[0].email, 'stranger@demo.edu');
});

test('aliases: only alias-shaped values come out of an audit item', () => {
  assert.equal(safeAlias('m110-7f3k', 0), 'M110-7F3K');
  assert.equal(safeAlias('SUB-4', 3), 'SUB-4');
  for (const bad of ['Ada Testwell', 'ada@demo.edu', 'atestwell', '', null]) assert.equal(safeAlias(bad, 2), 'SUB-3');
  const { instructors } = buildActivity({ users: [ANA], audits: [audit({ items: [{ alias: 'Ada Testwell', graderLevel: 'P1', instructorLevel: 'P1' }] })] });
  assert.deepEqual(instructors[0].runs[0].items, [{ alias: 'SUB-1', graderLevel: 'P1', instructorLevel: 'P1', errorType: null }]);
});

test('dates: a late-evening Eastern run stays on its Eastern day', () => {
  // 03:30 UTC on Dec 5 is 22:30 Eastern on Dec 4.
  assert.equal(dayKey(new Date('2026-12-05T03:30:00Z')), '2026-12-04');
  const { instructors } = buildActivity({ users: [ANA], audits: [audit({ date: new Date('2026-12-05T03:30:00Z') })] });
  assert.equal(instructors[0].runs[0].date, '2026-12-04');
});

test('runs: newest first', () => {
  const { instructors } = buildActivity({ users: [ANA], recorded: [rec({ day: '2026-11-01' }), rec({ day: '2026-12-10' }), rec({ day: '2026-11-20' })] });
  assert.deepEqual(instructors[0].runs.map((r) => r.date), ['2026-12-10', '2026-11-20', '2026-11-01']);
});

test('semester: Jan 1 / Jun 1 / Aug 1, on the Eastern calendar', () => {
  assert.equal(semesterStart(new Date('2026-12-17T12:00:00Z')), '2026-08-01');
  assert.equal(semesterStart(new Date('2027-02-10T12:00:00Z')), '2027-01-01');
  assert.equal(semesterStart(new Date('2027-07-04T12:00:00Z')), '2027-06-01');
  // 02:00 UTC Jan 1 is still Dec 31 in New York ⇒ the fall term.
  assert.equal(semesterStart(new Date('2027-01-01T02:00:00Z')), '2026-08-01');
});

test('usage: papers, calls and cost per instructor; not-signed-in kept separate', () => {
  const { instructors, notSignedIn } = buildActivity({
    users: [ANA, BEN],
    recorded: [rec()],
    usage: [
      { ownerId: 'u1', papers: 40, calls: 12, costUSD: 3.5 },
      { ownerId: 'u2', papers: 9, calls: 9, costUSD: 1.25 },
      { ownerId: null, papers: 5, calls: 5, costUSD: 0.5 },
    ],
  });
  const ana = instructors.find((i) => i.email === 'ana@demo.edu');
  const ben = instructors.find((i) => i.email === 'ben@demo.edu');
  assert.deepEqual(ana.semester, { papers: 40, calls: 12, costUSD: 3.5 });
  assert.deepEqual(ben.semester, { papers: 9, calls: 9, costUSD: 1.25 });
  assert.equal(ben.runs.length, 0, 'an instructor with usage but no listed runs still appears');
  assert.deepEqual(notSignedIn, { papers: 5, calls: 5, costUSD: 0.5 });
  assert.equal(instructors[0].email, 'ana@demo.edu', 'most papers first');
});

test('usage: an owner id with no account is shown as such, never as an email', () => {
  const { instructors } = buildActivity({ users: [ANA], usage: [{ ownerId: 'gone', papers: 3, calls: 1, costUSD: 0.1 }] });
  const ghost = instructors.find((i) => i.semester.papers === 3);
  assert.equal(ghost.name, 'Account not found');
  assert.equal(ghost.email, '');
  assert.equal(ghost.linked, false);
});
