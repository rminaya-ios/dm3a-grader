// Regression: a course WITH a roster (secured, names held) behaves exactly as it did
// before alias-only courses existed. Pins three things:
//   1. alias matching against a named roster
//   2. typed work is graded (redacted against the roster), never refused
//   3. report labels and file names carry the student's name exactly as before
//
// For (3) the pre-change code is copied verbatim from App.jsx at 31fc277 (it was inline
// there, with no test) and compared against the shared helper App.jsx now calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchAlias } from '../src/blind/alias.js';
import {
  isAliasOnlyCourse, entryIdentity, typedPositions,
} from '../src/blind/aliasOnly.js';
import {
  requireVault, redactRosterNames, KIND_TEXT_PDF, KIND_DOCX, KIND_BB_TEXT, KIND_SCAN,
} from '../src/blind/textRedact.js';

const COURSE = { courseCode: 'M110', vaulted: true };
const ROSTER = [
  { alias: 'M110-7F3K', studentName: 'Ada Testwell', firstName: 'Ada', lastName: 'Testwell', bbUsername: 'atestwell', studentId: '09000001' },
  { alias: 'M110-QT92', studentName: 'Chen, Li' },
  { alias: 'M110-4XBN', studentName: 'Bruno Q Sample' },
  { alias: 'M110-WZ3Q', firstName: 'Dana', lastName: 'Okafor' },
];

// ── Pre-change code, verbatim from App.jsx (31fc277), the matched-entry branch of
// reportIdentity and the resolved branch of buildReportFilename. ──────────────
function oldMatchedIdentity(m, namesUnlocked, projectorMode) {
  let lastName = m.lastName || "", firstName = m.firstName || "";
  if (!lastName && !firstName) {
    const full = String(m.studentName || "").trim();
    if (full.includes(",")) { const [l, f] = full.split(","); lastName = l.trim(); firstName = (f || "").trim(); }
    else { const p = full.split(/\s+/); lastName = p[p.length - 1] || ""; firstName = p.slice(0, -1).join(" "); }
  }
  const realName = m.studentName || `${firstName} ${lastName}`.trim();
  const display = (namesUnlocked && !projectorMode) ? `${realName} (${m.alias})` : m.alias; // #42
  return { resolved: true, realName, safeLabel: m.alias, alias: m.alias, lastName, firstName, display };
}
const san = (s) => String(s || "").replace(/\s+/g, "_").replace(/[^a-zA-Z0-9_-]/g, "") || "NA";
const oldFilename = (id, kind = "Report") => `${san(id.lastName)}_${san(id.firstName)}_${san(id.alias)}_${kind}.pdf`;
// The new buildReportFilename, as it reads now.
const newFilename = (id, kind = "Report") =>
  (id.resolved && id.named === false) ? `${san(id.alias)}_${kind}.pdf` : `${san(id.lastName)}_${san(id.firstName)}_${san(id.alias)}_${kind}.pdf`;
// Old and new Confirm Students option labels (not projector mode).
const oldOption = (r) => `${r.studentName} (${r.alias})`;
const newOption = (r) => (r.studentName ? `${r.studentName} (${r.alias})` : r.alias);

test('a roster course is not alias-only, so none of the new behaviour applies to it', () => {
  assert.equal(isAliasOnlyCourse(COURSE), false);
  assert.equal(isAliasOnlyCourse({ courseCode: 'OLD', vaulted: false }), false, 'legacy courses too');
});

test('alias matching on a roster course: exact, OCR-mangled, confusable, and unknown', () => {
  const aliases = ROSTER.map((r) => r.alias);
  assert.equal(matchAlias('M110-7F3K', aliases).exact, 'M110-7F3K');
  assert.equal(matchAlias('m110 - 7f3k', aliases).exact, 'M110-7F3K', 'OCR spacing and case');
  const fuzzy = matchAlias('M11O-QT9Z', aliases); // 2 read as Z on the suffix
  assert.equal(fuzzy.exact, null);
  assert.deepEqual(fuzzy.candidates, ['M110-QT92'], 'one candidate, for the instructor to verify');
  assert.deepEqual(matchAlias('M110-ZZZZ', aliases), { exact: null, candidates: [] });
});

test('typed work on a roster course is graded: never refused, names replaced by the alias', () => {
  // The alias-only pre-flight only runs for alias-only courses; for this course the
  // typed path is what it always was.
  assert.equal(isAliasOnlyCourse(COURSE), false);
  assert.ok(typedPositions([KIND_TEXT_PDF, KIND_DOCX, KIND_BB_TEXT]).length === 3, 'typed work is still recognised as typed');
  assert.equal(typedPositions([KIND_SCAN]).length, 0);

  const vault = requireVault(ROSTER, 'M110');
  assert.equal(vault, ROSTER, 'a loaded roster passes the typed-text gate');
  const essay = 'Name: Ada Testwell\nI worked with Bruno Q Sample on problem 2. Ada Testwell checked the slope.';
  const { text, replacements } = redactRosterNames(essay, vault, { ownAlias: 'M110-7F3K' });
  assert.ok(replacements >= 3);
  for (const name of ['Ada', 'Testwell', 'Bruno', 'Sample']) assert.equal(text.includes(name), false, `${name} removed`);
  assert.ok(text.includes('M110-7F3K'), 'the writer\'s own alias goes in');
  assert.throws(() => requireVault([], 'M110'), /Roster vault not loaded/, 'still fails closed with no roster loaded');
});

test('report labels on a roster course are byte-for-byte what they were', () => {
  for (const m of ROSTER) {
    for (const [namesUnlocked, projectorMode] of [[true, false], [true, true], [false, false], [false, true]]) {
      const now = entryIdentity(m, { namesUnlocked, projectorMode });
      const before = oldMatchedIdentity(m, namesUnlocked, projectorMode);
      for (const k of ['resolved', 'realName', 'safeLabel', 'alias', 'lastName', 'firstName', 'display']) {
        assert.equal(now[k], before[k], `${m.alias} ${k} (unlocked=${namesUnlocked}, projector=${projectorMode})`);
      }
      assert.equal(now.named, true);
      assert.equal(newFilename(now), oldFilename(before), 'report file name unchanged');
      assert.equal(newFilename(now, 'StudentReport'), oldFilename(before, 'StudentReport'));
    }
  }
  // Spot-check the actual strings, so a shared mistake in both copies can't hide.
  assert.equal(entryIdentity(ROSTER[0], { namesUnlocked: true }).display, 'Ada Testwell (M110-7F3K)');
  assert.equal(newFilename(entryIdentity(ROSTER[1], {})), 'Chen_Li_M110-QT92_Report.pdf');
  assert.equal(newFilename(entryIdentity(ROSTER[3], {})), 'Okafor_Dana_M110-WZ3Q_Report.pdf');
});

test('Confirm Students options on a roster course read as before', () => {
  for (const r of ROSTER.filter((x) => x.studentName)) assert.equal(newOption(r), oldOption(r));
});
