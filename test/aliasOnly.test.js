// Alias-only courses: the pure client logic (src/blind/aliasOnly.js), the alias card
// PDF, and the server's alias-permanence rule for name-less entries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  ALIAS_ONLY_MAX, isAliasOnlyCourse, isAliasOnlyRoster, extraFieldsOf, makeAliasOnlyRoster,
  entryIdentity, typedPositions, typedRefusalMessage, aliasOnlyOfferState, assertMayBecomeAliasOnly,
} from '../src/blind/aliasOnly.js';
import { buildAliasCardPdf } from '../src/blind/aliasCardPdf.js';
import { ALIAS_ALPHABET, coursePrefix } from '../src/blind/alias.js';
import { KIND_SCAN, KIND_TEXT_PDF, KIND_DOCX, KIND_BB_TEXT, KIND_BB_STUB } from '../src/blind/textRedact.js';

const require = createRequire(import.meta.url);
const { checkAliasesPreserved } = require('../server/lib/aliasGuard.js');

const SHAPE = new RegExp(`^${coursePrefix('MATH 1010-50')}-[${ALIAS_ALPHABET}]{4}$`);

test('generating N cards gives N unique, course-prefixed aliases and nothing else', () => {
  const { students, added } = makeAliasOnlyRoster('MATH 1010-50', 30);
  assert.equal(students.length, 30);
  assert.deepEqual(added, students);
  assert.equal(new Set(students.map((s) => s.alias)).size, 30, 'all unique');
  for (const s of students) {
    assert.match(s.alias, SHAPE);
    assert.deepEqual(Object.keys(s), ['alias'], 'no name field ever enters the list');
  }
  assert.ok(isAliasOnlyRoster(students));
});

test('adding cards keeps every issued alias, in order, and never reuses one', () => {
  const first = makeAliasOnlyRoster('VAL200', 20).students;
  const { students, added } = makeAliasOnlyRoster('VAL200', 15, first);
  assert.equal(students.length, 35);
  assert.equal(added.length, 15);
  assert.deepEqual(students.slice(0, 20), first, 'issued aliases unchanged and first');
  assert.equal(new Set(students.map((s) => s.alias)).size, 35);
  // And the server's rule agrees the extension changes nothing already issued.
  assert.equal(checkAliasesPreserved(first, students).ok, true);
});

test('generation refuses bad counts, an over-limit course, and a list that holds names', () => {
  assert.throws(() => makeAliasOnlyRoster('X', 0), /how many/);
  assert.throws(() => makeAliasOnlyRoster('X', 2.5), /how many/);
  assert.throws(() => makeAliasOnlyRoster('X', ALIAS_ONLY_MAX + 1), /at most/);
  const named = [{ alias: 'X-AB23', studentName: 'Ada Testwell' }];
  assert.throws(() => makeAliasOnlyRoster('X', 3, named), /student details/);
});

test('alias-only detection: any field but alias disqualifies an entry', () => {
  assert.deepEqual(extraFieldsOf({ alias: 'A-1' }), []);
  assert.deepEqual(extraFieldsOf({ alias: 'A-1', studentEmail: 'x' }), ['studentEmail']);
  assert.equal(isAliasOnlyRoster([{ alias: 'A-1' }, { alias: 'A-2', bbUsername: 'u' }]), false);
  assert.equal(isAliasOnlyRoster([{ alias: '' }]), false);
  assert.equal(isAliasOnlyRoster([]), false);
  assert.equal(isAliasOnlyCourse({ aliasOnly: true }), true);
  assert.equal(isAliasOnlyCourse({ vaulted: true }), false);
  assert.equal(isAliasOnlyCourse(null), false);
});

test('report label: a name-less entry is the alias alone, never " (ALIAS)"', () => {
  for (const opts of [{}, { namesUnlocked: true }, { namesUnlocked: true, projectorMode: true }]) {
    const id = entryIdentity({ alias: 'VAL200-7F3K' }, opts);
    assert.equal(id.display, 'VAL200-7F3K');
    assert.equal(id.realName, 'VAL200-7F3K');
    assert.equal(id.safeLabel, 'VAL200-7F3K');
    assert.equal(id.resolved, true);
    assert.equal(id.named, false);
    assert.equal(id.lastName, '');
  }
});

test('report label: a secured course is unchanged (name when unlocked, alias on a projector)', () => {
  const m = { alias: 'M110-QT92', studentName: 'Chen, Li' };
  const open = entryIdentity(m, { namesUnlocked: true });
  assert.equal(open.display, 'Chen, Li (M110-QT92)');
  assert.equal(open.lastName, 'Chen');
  assert.equal(open.firstName, 'Li');
  assert.equal(open.named, true);
  assert.equal(entryIdentity(m, { namesUnlocked: true, projectorMode: true }).display, 'M110-QT92');
  assert.equal(entryIdentity(m, {}).display, 'M110-QT92');
  const split = entryIdentity({ alias: 'M110-AB23', firstName: 'Ada', lastName: 'Testwell' }, { namesUnlocked: true });
  assert.equal(split.realName, 'Ada Testwell');
});

test('typed work is found per file and per student; a Blackboard receipt is not typed', () => {
  assert.deepEqual(typedPositions([KIND_SCAN, KIND_TEXT_PDF, KIND_SCAN, KIND_DOCX]), [2, 4]);
  assert.deepEqual(typedPositions([[KIND_BB_STUB, KIND_SCAN], [KIND_BB_STUB, KIND_BB_TEXT], [KIND_SCAN]]), [2]);
  assert.deepEqual(typedPositions([[KIND_BB_STUB, KIND_SCAN]]), []);
  assert.deepEqual(typedPositions([]), []);
});

test('the refusal names the course and positions — never a file name', () => {
  const one = typedRefusalMessage('VAL200', [3], 'file');
  assert.match(one, /^VAL200 is an alias-only course, so it grades scanned or photographed work only\./);
  assert.match(one, /1 file is typed .*: file 3\./);
  assert.match(one, /nothing was graded/);
  const many = typedRefusalMessage('VAL200', [2, 5], 'student');
  assert.match(many, /2 students are typed .*: student 2, 5\./);
});

test('alias cards: N=20 gives 2 pages, each alias once, a blank name line, no name text', async () => {
  const { students } = makeAliasOnlyRoster('VAL200', 20);
  const bytes = await buildAliasCardPdf('VAL200', students, '2026-12-17T12:00:00Z');
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 2, '16 cards per page');
  const doc = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const words = [];
  for (let p = 1; p <= doc.numPages; p++) {
    for (const it of (await (await doc.getPage(p)).getTextContent()).items) if (it.str.trim()) words.push(it.str);
  }
  for (const s of students) assert.equal(words.filter((w) => w === s.alias).length, 1, `${s.alias} printed once`);
  assert.equal(words.filter((w) => w === 'Name:').length, 20, 'a blank name line on every card');
  assert.equal(words.includes('(unnamed)'), false);
  const allowed = new Set([...students.map((s) => s.alias), 'Name:', 'Write this DM3A ID — not your name — on all work.']);
  const other = words.filter((w) => !allowed.has(w) && !/^VAL200\s+·\s+gen /.test(w));
  assert.deepEqual(other, [], 'nothing else is printed on an alias-only card');
});

test('alias cards: a secured course still prints the student name', async () => {
  const bytes = await buildAliasCardPdf('M110', [{ alias: 'M110-AB23', firstName: 'Ada', lastName: 'Testwell' }], null);
  const doc = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const words = (await (await doc.getPage(1)).getTextContent()).items.map((i) => i.str);
  assert.ok(words.includes('Ada Testwell'));
  assert.equal(words.includes('Name:'), false);
});

test('server rule: an alias-only entry cannot be dropped, swapped, or lost in a reorder', () => {
  const before = [{ alias: 'V-AB23' }, { alias: 'V-CD45' }];
  assert.equal(checkAliasesPreserved(before, [{ alias: 'V-CD45' }, { alias: 'V-AB23' }]).ok, true, 'reorder is fine');
  const dropped = checkAliasesPreserved(before, [{ alias: 'V-CD45' }]);
  assert.equal(dropped.ok, false);
  assert.deepEqual(dropped.violations, [{ student: 'V-AB23', from: 'V-AB23', to: '(removed)' }]);
  assert.deepEqual(dropped.dropped, [], 'reported as a violation, not as a student who left');
  assert.equal(checkAliasesPreserved(before, [{ alias: 'v-ab23' }, { alias: 'V-CD45' }]).ok, true, 'case-insensitive');
  assert.equal(checkAliasesPreserved(before, [{ alias: 'V-ZZ99' }, { alias: 'V-CD45' }]).ok, false);
});

test('server rule: named rosters behave exactly as before', () => {
  const before = [{ alias: 'M-AB23', studentName: 'Ada Testwell' }, { alias: 'M-CD45', studentName: 'Bruno Sample' }];
  const left = checkAliasesPreserved(before, [before[0]]);
  assert.equal(left.ok, true, 'a named student leaving is still a drop, not a violation');
  assert.deepEqual(left.dropped, [{ student: 'Bruno Sample', alias: 'M-CD45' }]);
});

test('the alias-only offer appears only on a definite "no roster anywhere"', () => {
  const empty = { courseCode: 'NEW1', id: 'abc', roster: [] };
  assert.equal(aliasOnlyOfferState({ course: empty, vaultSeen: false, signedIn: true }), 'offer');
  assert.equal(aliasOnlyOfferState({ course: empty, vaultSeen: undefined, signedIn: true }), 'checking', 'lookup not back yet');
  assert.equal(aliasOnlyOfferState({ course: empty, vaultSeen: null, signedIn: true }), 'check-failed', 'lookup failed');
  assert.equal(aliasOnlyOfferState({ course: empty, vaultSeen: true, signedIn: true }), 'hidden', 'a vault exists');
  assert.equal(aliasOnlyOfferState({ course: { ...empty, vaulted: true }, vaultSeen: false, signedIn: true }), 'hidden');
  assert.equal(aliasOnlyOfferState({ course: { ...empty, aliasOnly: true }, vaultSeen: false, signedIn: true }), 'hidden');
  assert.equal(aliasOnlyOfferState({ course: { ...empty, roster: [{ studentName: 'A' }] }, vaultSeen: false, signedIn: true }), 'hidden');
  assert.equal(aliasOnlyOfferState({ course: empty, vaultSeen: false, signedIn: false }), 'sign-in');
  assert.equal(aliasOnlyOfferState({ course: { ...empty, id: '' }, vaultSeen: false, signedIn: true }), 'sign-in');
});

test('Generate refuses from its own fresh lookups', () => {
  const c = { courseCode: 'NEW1', roster: [] };
  assert.doesNotThrow(() => assertMayBecomeAliasOnly({ course: c, vault: null, rosterStudents: [] }));
  assert.doesNotThrow(() => assertMayBecomeAliasOnly({ course: c, vault: null, rosterStudents: [{ alias: 'NEW1-AB23' }] }));
  assert.throws(() => assertMayBecomeAliasOnly({ course: c, vault: { blob: {} }, rosterStudents: [] }), /passphrase-secured/);
  assert.throws(() => assertMayBecomeAliasOnly({ course: c, vault: null, rosterStudents: [{ alias: 'X-1', studentName: 'Ada' }] }), /student details/);
  assert.throws(() => assertMayBecomeAliasOnly({ course: { ...c, vaulted: true }, vault: null }), /secured course/);
  assert.throws(() => assertMayBecomeAliasOnly({ course: { ...c, roster: [{ studentName: 'A' }] }, vault: null }), /names on this device/);
});
