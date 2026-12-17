// Unit tests for the digital-submission redaction path (src/blind/textRedact.js).
// Node's built-in runner: `npm test`. No browser, no network — the module is pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KIND_SCAN, KIND_TEXT_PDF, KIND_DOCX, KIND_BB_TEXT, KIND_BB_STUB, KIND_UNKNOWN,
  isDigitalKind, classifyByName, pdfKindFromProfile, pageImageCoverage, PAGE_COVER_FRACTION,
  stripDocxXmlToText, htmlToText, parseBBSubmissionTxt,
  findRosterNameHits, redactRosterNames, redactionPathFor, parseBBFilename, identityLineValue,
  matchRosterByBBId,
  requireVault, requireExtractedText, assertNoRosterNames,
} from '../src/blind/textRedact.js';

// The MATH1010 roster this bug was reproduced against, shaped as the vault stores it.
const ROSTER = [
  { alias: 'MATH10-7F3K', studentName: 'Jane Doe', firstName: 'Jane', lastName: 'Doe', bbUsername: 'jdoe' },
  { alias: 'MATH10-QT92', studentName: 'Marcus Whitfield', firstName: 'Marcus', lastName: 'Whitfield', bbUsername: 'mwhitfield' },
  { alias: 'MATH10-4XBN', studentName: 'Chen, Li', firstName: 'Li', lastName: 'Chen', bbUsername: 'lchen' },
];

// ── TYPE 1: scan (unchanged path) ──────────────────────────────────────────
test('scan: images and image-only PDFs stay on the name-zone path', () => {
  assert.equal(classifyByName('quiz.jpg', 'image/jpeg'), KIND_SCAN);
  assert.equal(classifyByName('quiz.PNG', ''), KIND_SCAN);
  assert.equal(classifyByName('photo.heic', 'image/heic'), KIND_SCAN);
  // A PDF cannot be classified by name alone — it needs a content probe.
  assert.equal(classifyByName('scan.pdf', 'application/pdf'), null);
  // No text layer ⇒ scan.
  assert.equal(pdfKindFromProfile({ chars: 0, hasImages: true }), KIND_SCAN);
  assert.equal(isDigitalKind(KIND_SCAN), false, 'a scan must never be treated as digital');
});

test('scan: an OCR-layered photo is still a scan (the name is in the pixels)', () => {
  // Phone scanner apps add a text layer to a photographed page. Plenty of text AND a
  // page image ⇒ must stay on the image path, or the handwritten name leaks.
  assert.equal(pdfKindFromProfile({ chars: 5000, hasImages: true }), KIND_SCAN);
});

// ── TYPE 2: text-layer PDF ─────────────────────────────────────────────────
test('text PDF: a text layer with no page image is digital', () => {
  assert.equal(pdfKindFromProfile({ chars: 900, hasImages: false }), KIND_TEXT_PDF);
  assert.equal(isDigitalKind(KIND_TEXT_PDF), true);
});

test('text PDF: a short typed answer still counts as typed', () => {
  // "x = 3 or x = -5" is a complete open-response answer. Classifying it as a scan is
  // what sent typed submissions into the failing name-zone check.
  assert.equal(pdfKindFromProfile({ chars: 45, hasImages: false }), KIND_TEXT_PDF);
  // Below the floor there is nothing to grade as text — fall back to the scan path.
  assert.equal(pdfKindFromProfile({ chars: 5, hasImages: false }), KIND_SCAN);
});

test('text PDF: a typed paper with small figures is digital, not a scan', () => {
  // A final-project white paper: lots of text, a few charts, no page-covering image.
  assert.equal(pdfKindFromProfile({ chars: 19000, hasImages: true, scanPages: 0 }), KIND_TEXT_PDF);
  // One page-covering image anywhere ⇒ the strict scan path.
  assert.equal(pdfKindFromProfile({ chars: 19000, hasImages: true, scanPages: 1 }), KIND_SCAN);
  // Coverage not measured (old probe / probe failure) ⇒ strict, as before.
  assert.equal(pdfKindFromProfile({ chars: 19000, hasImages: true }), KIND_SCAN);
  // Figures but almost no text ⇒ nothing to grade as text ⇒ scan.
  assert.equal(pdfKindFromProfile({ chars: 10, hasImages: true, scanPages: 0 }), KIND_SCAN);
});

test('pageImageCoverage: full-page scan vs. a chart vs. a scan cut into strips', () => {
  const OPS = { save: 10, restore: 11, transform: 12, paintFormXObjectBegin: 74, paintFormXObjectEnd: 75,
    paintImageXObject: 85, paintJpegXObject: 82, paintInlineImageXObject: 86, paintImageMaskXObject: 83 };
  const letter = 612 * 792;
  // Phone scan: one image drawn over the whole page.
  const scan = pageImageCoverage([OPS.save, OPS.transform, OPS.paintImageXObject, OPS.restore],
    [[], [612, 0, 0, 792, 0, 0], ['img'], []], OPS, letter);
  assert.ok(scan.coverage >= PAGE_COVER_FRACTION);
  // A 300×200 chart: well under the threshold.
  const chart = pageImageCoverage([OPS.save, OPS.transform, OPS.paintImageXObject, OPS.restore],
    [[], [300, 0, 0, 200, 150, 300], ['img'], []], OPS, letter);
  assert.equal(chart.images, 1);
  assert.ok(chart.coverage < PAGE_COVER_FRACTION);
  // Four horizontal strips, each a quarter page, inside a scaled form: still a scan.
  const fn = [OPS.paintFormXObjectBegin], args = [[[2, 0, 0, 2, 0, 0], [0, 0, 306, 396]]];
  for (let k = 0; k < 4; k++) { fn.push(OPS.save, OPS.transform, OPS.paintImageXObject, OPS.restore); args.push([], [306, 0, 0, 99, 0, 99 * k], ['s'], []); }
  fn.push(OPS.paintFormXObjectEnd); args.push([]);
  assert.ok(pageImageCoverage(fn, args, OPS, letter).coverage >= PAGE_COVER_FRACTION);
  // Text-only page.
  assert.deepEqual(pageImageCoverage([OPS.save, OPS.restore], [[], []], OPS, letter), { images: 0, coverage: 0, rects: [] });
  // The chart's box is where it was drawn.
  assert.deepEqual(chart.rects.map(({ x0, y0, x1, y1 }) => [x0, y0, x1, y1]), [[150, 300, 450, 500]]);
});

// ── TYPE 3: .docx ──────────────────────────────────────────────────────────
test('docx: classified by name and MIME', () => {
  assert.equal(classifyByName('answers.docx', ''), KIND_DOCX);
  assert.equal(classifyByName('x', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), KIND_DOCX);
  assert.equal(isDigitalKind(KIND_DOCX), true);
});

test('docx: word/document.xml becomes readable text with paragraphs kept', () => {
  const xml = `<?xml version="1.0"?><w:document><w:body>
    <w:p><w:r><w:t>Name: Jane Doe</w:t></w:r></w:p>
    <w:p><w:r><w:t>1. The vertex is at </w:t></w:r><w:r><w:t>(2, &#8722;3)</w:t></w:r></w:p>
    <w:p><w:r><w:t>2. x &lt; 5 and x &gt; &#45;1</w:t></w:r></w:p>
  </w:body></w:document>`;
  const text = stripDocxXmlToText(xml);
  assert.match(text, /^Name: Jane Doe$/m, 'the header line survives extraction so redaction can strip it');
  assert.match(text, /1\. The vertex is at \(2, −3\)/, 'runs inside a paragraph join without a newline');
  assert.match(text, /2\. x < 5 and x > -1/, 'XML entities are decoded');
  assert.equal(text.includes('<w:'), false, 'no markup survives');
});

// ── TYPE 4: unparseable filename / unknown type ────────────────────────────
test('unparseable: an unsupported type is flagged, never silently graded', () => {
  assert.equal(classifyByName('submission.pages', 'application/x-iwork-pages-sffpages'), KIND_UNKNOWN);
  assert.equal(classifyByName('notes.rtf', 'application/rtf'), KIND_UNKNOWN);
  assert.equal(classifyByName('', ''), KIND_UNKNOWN);
  assert.equal(isDigitalKind(KIND_UNKNOWN), false);
});

// ── Blackboard editor text (the .txt every submission carries) ─────────────
const BB_TXT = `Name: Doe, Jane (jdoe)
Assignment: Quadratic Functions
Date Submitted: Friday, September 26, 2026 2:31:05 PM EDT
Current Grade: Needs Grading

Submission Field:
<p>Jane Doe &mdash; Prep Task</p><p>To find the vertex I completed the square:</p><p>y = (x - 2)^2 - 3, so the vertex is (2, -3).</p>

Comments:
None

Files:
	Original filename: none
`;

test('bb-text: the editor submission is pulled out and the headers are not', () => {
  assert.equal(classifyByName('Quadratic Functions_jdoe_attempt_2026-09-26-14-31-05.txt', 'text/plain'), KIND_BB_TEXT);
  const parsed = parseBBSubmissionTxt(BB_TXT);
  assert.equal(parsed.hasSubmission, true);
  assert.match(parsed.submissionText, /completed the square/);
  assert.equal(parsed.submissionText.includes('Needs Grading'), false, 'metadata headers are excluded');
  assert.equal(parsed.submissionText.includes('Comments'), false, 'the next section is excluded');
  assert.equal(parsed.submissionText.includes('<p>'), false, 'rich text is flattened');
  assert.equal(parsed.nameHeader, 'Doe, Jane (jdoe)', 'the header is reported so the caller can see it existed');
});

test('bb-text: a metadata-only .txt is a stub, not a submission', () => {
  const stub = `Name: Doe, Jane (jdoe)\nAssignment: Quadratic Functions\n\nFiles:\n\tOriginal filename: work.pdf\n`;
  assert.equal(parseBBSubmissionTxt(stub).hasSubmission, false, 'attachment-only submissions keep the existing stub handling');
  assert.equal(parseBBSubmissionTxt('').hasSubmission, false);
});

// ── Name redaction ─────────────────────────────────────────────────────────
test('redaction: full names, reversed names and bare surnames all become the alias', () => {
  const src = [
    'Name: Jane Doe',
    'Submitted by Jane Doe for MATH1010.',
    'Doe, Jane — Prep Task',
    'Jane R. Doe checked her work.',
    'Whitfield helped me set up the equation.',
    'The vertex of y = (x-2)^2 - 3 is (2, -3).',
  ].join('\n');
  const { text, replacements } = redactRosterNames(src, ROSTER, { ownAlias: 'MATH10-7F3K' });
  assert.equal(/\bJane\b/.test(text), false, 'no given name survives');
  assert.equal(/\bDoe\b/.test(text), false, 'no family name survives');
  assert.equal(/\bWhitfield\b/.test(text), false, "a classmate's name is removed too");
  assert.match(text, /^Name: MATH10-7F3K$/m, 'the header value is replaced with the alias');
  assert.match(text, /MATH10-QT92/, "a classmate is replaced with THEIR OWN alias, not this student's");
  assert.match(text, /\(x-2\)\^2 - 3 is \(2, -3\)/, 'the mathematics is untouched');
  assert.ok(replacements >= 5, `expected several replacements, got ${replacements}`);
});

test('redaction: "First Last" is replaced as one unit, not twice', () => {
  const { text } = redactRosterNames('Jane Doe', ROSTER, { ownAlias: 'A' });
  assert.equal(text, 'MATH10-7F3K');
});

test('redaction: case-insensitive for ordinary names, case-sensitive for very short ones', () => {
  const lower = redactRosterNames('submitted by jane doe', ROSTER, { ownAlias: 'A' });
  assert.equal(/jane|doe/i.test(lower.text), false, 'a lowercase name is still caught');
  // "Li" (2 chars) is matched case-sensitively on purpose: matching it case-insensitively
  // would rewrite every English "li"-like word and destroy the work being graded.
  const kept = redactRosterNames('The coefficients split nicely.', ROSTER, { ownAlias: 'A' });
  assert.equal(kept.text, 'The coefficients split nicely.', 'ordinary prose is not mangled by a 2-letter surname');
  const caught = redactRosterNames('Li solved it first.', ROSTER, { ownAlias: 'A' });
  assert.match(caught.text, /MATH10-4XBN solved it first\./);
});

test('redaction: a "Name:" header with an unexpected value is still blanked', () => {
  // A nickname or a typo is not on the roster but still identifies the student.
  const { text } = redactRosterNames('Student Name: Janey D.\n\nWork below.', ROSTER, { ownAlias: 'MATH10-7F3K' });
  assert.match(text, /Student Name: MATH10-7F3K/);
  assert.equal(text.includes('Janey'), false);
});

test('redaction: an empty "Name:" label line is left alone', () => {
  const { text, replacements } = redactRosterNames('Name:\nWork below.', ROSTER, { ownAlias: 'A' });
  assert.equal(text, 'Name:\nWork below.');
  assert.equal(replacements, 0);
});

test('redaction: nothing to do on clean text', () => {
  const src = 'Completing the square gives y = (x - 4)^2 + 1.';
  const { text, replacements } = redactRosterNames(src, ROSTER, { ownAlias: 'A' });
  assert.equal(text, src);
  assert.equal(replacements, 0);
});

// ── The pre-send assertion (requirement: the model only ever sees redacted text) ──
test('assertion: a surviving roster name blocks the payload', () => {
  assert.throws(
    () => assertNoRosterNames(['Submitted by Jane Doe'], ROSTER, 'Student_jdoe'),
    (e) => e.isRedaction === true && /still present in the grading payload/.test(e.message)
      && !/Jane|Doe/.test(e.message), // the name must not appear in the error or the logs
  );
});

test('assertion: passes on exactly what the redactor produces', () => {
  const { text } = redactRosterNames(parseBBSubmissionTxt(BB_TXT).submissionText, ROSTER, { ownAlias: 'MATH10-7F3K' });
  assert.equal(assertNoRosterNames([text], ROSTER, 'Student_jdoe'), true);
});

test('assertion: checks every text block, including instructor-typed fields', () => {
  assert.throws(() => assertNoRosterNames(['clean', 'remind Whitfield to show work'], ROSTER), (e) => e.isRedaction === true);
  assert.equal(assertNoRosterNames(['clean', 'also clean'], ROSTER), true);
});

// ── Fail-closed gates ──────────────────────────────────────────────────────
test('fail closed: no vault loaded for the course', () => {
  assert.throws(() => requireVault([], 'MATH1010'),
    (e) => e.isRedaction === true && /Roster vault not loaded for MATH1010/.test(e.message));
  assert.throws(() => requireVault(undefined, 'MATH1010'), (e) => e.isRedaction === true);
  assert.deepEqual(requireVault(ROSTER, 'MATH1010'), ROSTER);
});

test('fail closed: extraction returned nothing', () => {
  assert.throws(() => requireExtractedText('   ', 'submission 3'),
    (e) => e.isRedaction === true && /No text layer found in submission 3 — treat as scan\?/.test(e.message));
  assert.equal(requireExtractedText('some work', 'submission 3'), 'some work');
});

// ── Supporting helpers ─────────────────────────────────────────────────────
test('html flattening keeps list items and drops scripts', () => {
  assert.equal(htmlToText('<ul><li>first</li><li>second</li></ul>'), '• first\n• second');
  assert.equal(htmlToText('<p>keep</p><script>bad()</script>'), 'keep');
});

test('hit finder reports positions in order', () => {
  const hits = findRosterNameHits('Doe and Whitfield', ROSTER);
  assert.ok(hits.length >= 2);
  assert.ok(hits[0].index < hits[1].index);
  assert.equal(hits[0].alias, 'MATH10-7F3K');
});

// ── The routing decision, one assertion per submission kind ────────────────
// This is the guarantee requirement 2 rests on: typed submissions must not reach the
// image name-zone check, and scans must never leave it.
test('routing: each kind takes the right redaction path', () => {
  assert.equal(redactionPathFor(KIND_SCAN), 'name-zone', 'scans keep the existing image check');
  assert.equal(redactionPathFor(KIND_TEXT_PDF), 'text');
  assert.equal(redactionPathFor(KIND_DOCX), 'text');
  assert.equal(redactionPathFor(KIND_BB_TEXT), 'text');
  assert.equal(redactionPathFor(KIND_BB_STUB), 'none', 'a metadata receipt is not graded');
  assert.equal(redactionPathFor(KIND_UNKNOWN), 'none');
  assert.equal(redactionPathFor(undefined), 'name-zone', 'an unresolved kind falls back to the stricter path');
});

// ── Blackboard filename identity (requirement 4) ───────────────────────────
test('filename: an attachment yields the username and the original name', () => {
  const p = parseBBFilename('Quadratic Functions_jdoe_attempt_2026-09-26-14-31-05_quadratics.pdf');
  assert.equal(p.studentId, 'jdoe');
  assert.equal(p.timestamp, '2026-09-26-14-31-05');
  assert.equal(p.originalName, 'quadratics.pdf');
});

test('filename: the editor .txt parses even with no original filename', () => {
  // Blackboard omits the trailing name on the .txt, so a pattern that required it returned
  // null and every editor-typed submission was filed under UNRECOGNIZED.
  const p = parseBBFilename('Quadratic Functions_jdoe_attempt_2026-09-26-14-31-05.txt');
  assert.notEqual(p, null, 'must not be unparseable');
  assert.equal(p.studentId, 'jdoe', 'identity still comes from the filename');
  assert.equal(p.originalName, 'jdoe_2026-09-26-14-31-05.txt', 'synthetic key: it cannot collide with an attachment');
});

// ── Blackboard Ultra: underscores inside the assignment title ──────────────
// Both filenames are real, from CT State Capital (Ultra bulk download). The title carries
// a date — "… - 9_17_26" — so the underscores sit on the LEFT of the username. Taking more
// than one token yielded "17_26_03051898", nothing joined to the roster, and Confirm
// Students showed 0 of 10 mapped.
const ULTRA_DOCX = 'Prep Task - Quadratic Functions - 9_17_26_03051898_attempt_2026-09-16-19-41-23_QUADRATIC PREP TASK.docx';
const ULTRA_TXT = 'Prep Task - Quadratic Functions - 9_17_26_03051898_attempt_2026-09-16-19-41-23.txt';

test('filename (Ultra): a title with underscores yields the single username token', () => {
  const p = parseBBFilename(ULTRA_DOCX);
  assert.equal(p.studentId, '03051898', 'exactly the token before _attempt_, never more');
  assert.equal(p.timestamp, '2026-09-16-19-41-23');
  assert.equal(p.originalName, 'QUADRATIC PREP TASK.docx');
});

test('filename (Ultra): the same submission\'s .txt parses to the same student', () => {
  const p = parseBBFilename(ULTRA_TXT);
  assert.equal(p.studentId, '03051898', 'the .txt must group with its attachment');
  assert.equal(p.timestamp, '2026-09-16-19-41-23');
  assert.equal(p.originalName, '03051898_2026-09-16-19-41-23.txt');
  assert.equal(parseBBFilename(ULTRA_DOCX).studentId, p.studentId, 'both files land in one group');
});

test('filename (Ultra): the .txt and the attachment de-duplicate separately', () => {
  // groupBBFiles drops a second file with the same originalName. The synthetic key must
  // not collide with the attachment's real name, or one of the two would be discarded.
  assert.notEqual(parseBBFilename(ULTRA_TXT).originalName, parseBBFilename(ULTRA_DOCX).originalName);
});

test('filename: an Original-style name (no underscores in the title) still parses', () => {
  const p = parseBBFilename('Quadratic Functions_jdoe_attempt_2026-09-26-14-31-05_work.pdf');
  assert.equal(p.studentId, 'jdoe');
  assert.equal(p.originalName, 'work.pdf');
});

test('filename: a title containing "_attempt_" does not fool the split', () => {
  // The LAST occurrence is the delimiter, because Blackboard's own structure follows it.
  const p = parseBBFilename('Retake_attempt_2_final_03051898_attempt_2026-09-16-19-41-23_work.pdf');
  assert.equal(p.studentId, '03051898');
  assert.equal(p.originalName, 'work.pdf');
});

test('filename: a multi-token fragment can never be returned as the username', () => {
  for (const n of [ULTRA_DOCX, ULTRA_TXT, 'a_b_c_d_e_f_zz9_attempt_2026-09-16-19-41-23.txt']) {
    const p = parseBBFilename(n);
    assert.notEqual(p, null);
    assert.equal(p.studentId.includes('_'), false, `username must be one token, got "${p.studentId}"`);
  }
});

// ── Roster matching: Username, then Student ID, then zero-stripped ─────────
// CT State Ultra roster CSV: Last Name, First Name, Username, Student ID, Last Access, …
const CT_ROSTER = [
  { alias: 'MATH10-AA11', studentName: 'Jane Doe', firstName: 'Jane', lastName: 'Doe', bbUsername: 'jdoe', studentId: '03051898' },
  { alias: 'MATH10-BB22', studentName: 'Marcus Whitfield', firstName: 'Marcus', lastName: 'Whitfield', bbUsername: 'mwhitfield', studentId: '03060042' },
];

test('roster match: the Username column wins first', () => {
  assert.equal(matchRosterByBBId('jdoe', CT_ROSTER).alias, 'MATH10-AA11');
  assert.equal(matchRosterByBBId('  JDOE  ', CT_ROSTER).alias, 'MATH10-AA11', 'case and whitespace insensitive');
});

test('roster match: falls through to Student ID — the CT State Ultra case', () => {
  // The filename carries the numeric Student ID, not the username.
  assert.equal(matchRosterByBBId(parseBBFilename(ULTRA_DOCX).studentId, CT_ROSTER).alias, 'MATH10-AA11');
});

test('roster match: leading zeros stripped on either side', () => {
  // A roster CSV opened in Excel loses them.
  assert.equal(matchRosterByBBId('3051898', CT_ROSTER).alias, 'MATH10-AA11', 'zeros missing from the filename side');
  const excelRoster = [{ alias: 'X', bbUsername: '', studentId: '3051898' }];
  assert.equal(matchRosterByBBId('03051898', excelRoster).alias, 'X', 'zeros missing from the roster side');
});

test('roster match: no match returns null rather than a wrong student', () => {
  assert.equal(matchRosterByBBId('99999999', CT_ROSTER), null);
  assert.equal(matchRosterByBBId('', CT_ROSTER), null);
  assert.equal(matchRosterByBBId('0', CT_ROSTER), null, 'an all-zeros id must not match everything');
  assert.equal(matchRosterByBBId('jdoe', []), null);
  assert.equal(matchRosterByBBId('jdoe', undefined), null);
});

test('roster match: a blank roster column never matches a blank parse', () => {
  const sparse = [{ alias: 'Y', bbUsername: '', studentId: '' }];
  assert.equal(matchRosterByBBId('03051898', sparse), null, 'empty columns must not swallow every submission');
});

test('filename: a numeric student id also parses', () => {
  assert.equal(parseBBFilename('Task_01560658_attempt_2026-09-26-14-31-05_work.pdf').studentId, '01560658');
});

test('filename: unparseable names go to manual assignment', () => {
  // These become the UNRECOGNIZED group, which the Confirm Students step assigns by hand
  // under the existing duplicate-alias guard.
  assert.equal(parseBBFilename('holiday-photo.jpg'), null);
  assert.equal(parseBBFilename('Quadratic Functions_jdoe_2026-09-26_work.pdf'), null, 'no _attempt_ marker');
  assert.equal(parseBBFilename('_attempt_2026-09-26-14-31-05_work.pdf'), null, 'no username');
  assert.equal(parseBBFilename(''), null);
  assert.equal(parseBBFilename(undefined), null);
});

test('identity: a username maps to exactly one alias, or to none', () => {
  // The join the grading path makes before stamping an alias into the text.
  const aliasFor = (u) => (ROSTER.find((r) => r.bbUsername === String(u).toLowerCase()) || {}).alias || '';
  assert.equal(aliasFor('jdoe'), 'MATH10-7F3K');
  assert.equal(aliasFor('JDOE'), 'MATH10-7F3K', 'case-insensitive');
  assert.equal(aliasFor('nobody'), '', 'a student not in the vault falls to manual assignment');
});

// ── End to end on the reproduction case ───────────────────────────────────
test('end to end: the MATH1010 typed submission reaches grading redacted and verified', () => {
  const kind = classifyByName('Quadratic Functions_jdoe_attempt_2026-09-26-14-31-05.txt', 'text/plain');
  assert.equal(redactionPathFor(kind), 'text', 'no image name-zone check for this file');
  const { studentId } = parseBBFilename('Quadratic Functions_jdoe_attempt_2026-09-26-14-31-05.txt');
  const own = ROSTER.find((r) => r.bbUsername === studentId).alias;
  const extracted = parseBBSubmissionTxt(BB_TXT).submissionText;
  const { text, replacements } = redactRosterNames(requireExtractedText(extracted, 'f'), requireVault(ROSTER, 'MATH1010'), { ownAlias: own });
  assert.ok(replacements > 0);
  assert.match(text, /MATH10-7F3K/, "the student's own alias replaces their name");
  assert.match(text, /completed the square/, 'the work itself is intact and gradable');
  assert.equal(assertNoRosterNames([text], ROSTER, 'Student_jdoe'), true, 'payload passes the pre-send gate');
});

// ── The identity line shown to the model (requirement 3) ───────────────────
test('identity line: the alias replaces the Blackboard username', () => {
  assert.equal(identityLineValue('MATH10-7F3K'), 'MATH10-7F3K');
  assert.equal(identityLineValue('  MATH10-7F3K  '), 'MATH10-7F3K');
});

test('identity line: a missing alias degrades to anonymous, never to the username', () => {
  // The failure mode that matters: no alias must NOT mean "fall back to jdoe".
  for (const empty of ['', '   ', null, undefined]) {
    const v = identityLineValue(empty);
    assert.equal(v, 'UNASSIGNED');
    assert.equal(/jdoe|doe|jane/i.test(v), false);
  }
});

test('identity line: end to end, a BB filename yields an alias and not a username', () => {
  const { studentId } = parseBBFilename('Quadratic Functions_jdoe_attempt_2026-09-26-14-31-05.txt');
  assert.equal(studentId, 'jdoe', 'the username is still the join key, in the browser');
  const alias = (ROSTER.find((r) => r.bbUsername === studentId) || {}).alias;
  const shown = identityLineValue(alias);
  assert.equal(shown, 'MATH10-7F3K');
  assert.equal(shown.includes(studentId), false, 'the username does not reach the prompt');
});

// ── Identifiers: username and Student ID are not names, but still identify ──
// These reached the grading model in the prompt ("Use \"Student_jdoe\" as the
// studentName in your response") until the gate was widened to cover them.
import { findRosterIdHits, assertNoRosterIdentifiers } from '../src/blind/textRedact.js';

const ID_ROSTER = [
  { alias: 'MATH10-AA11', studentName: 'Jane Doe', firstName: 'Jane', lastName: 'Doe', bbUsername: 'jdoe', studentId: '03051898' },
  { alias: 'MATH10-BB22', studentName: 'Marcus Whitfield', firstName: 'Marcus', lastName: 'Whitfield', bbUsername: 'mwhitfield', studentId: '03060042' },
];

test('identifiers: the old prompt line would now be blocked', () => {
  assert.throws(
    // The context label is the alias, never the username-bearing internal label: this
    // message is shown to the instructor, so a leak here defeats the gate itself.
    () => assertNoRosterIdentifiers(['6. Use "Student_jdoe" as the studentName in your response.'], ID_ROSTER, 'MATH10-AA11'),
    (e) => e.isRedaction === true && /roster identifier/.test(e.message) && /Username/.test(e.message)
      && !/jdoe/.test(e.message), // the value itself must never reach the message or the logs
  );
});

test('identifiers: the replacement prompt line passes', () => {
  // The alias is what the model is told to use now.
  assert.equal(assertNoRosterIdentifiers(['6. Use "MATH10-AA11" as the studentName in your response.'], ID_ROSTER), true);
  assert.equal(assertNoRosterIdentifiers(['6. Use "Submission 3" as the studentName in your response.'], ID_ROSTER), true);
});

test('identifiers: a Student ID in the payload is blocked', () => {
  assert.throws(() => assertNoRosterIdentifiers(['Student ID: 03051898'], ID_ROSTER),
    (e) => e.isRedaction === true && /Student ID/.test(e.message));
});

test('identifiers: word boundaries — a longer token is not a match', () => {
  assert.equal(findRosterIdHits('jdoerson submitted', ID_ROSTER).length, 0, 'jdoe inside jdoerson is not the username');
  assert.equal(findRosterIdHits('030518987', ID_ROSTER).length, 0, 'an ID inside a longer number is not that ID');
  assert.equal(findRosterIdHits('user jdoe here', ID_ROSTER).length, 1);
  assert.equal(findRosterIdHits('(03051898)', ID_ROSTER).length, 1, 'punctuation still delimits');
});

test('identifiers: short values are not searched for, so mathematics survives', () => {
  // A 4-digit Student ID would match a year in a word problem; a 2-letter username
  // would match prose. Both are below the floor and deliberately not searched.
  const shortIds = [{ alias: 'X', bbUsername: 'jo', studentId: '2026' }];
  assert.equal(findRosterIdHits('In 2026 Jo sold 40 tickets.', shortIds).length, 0);
  assert.equal(assertNoRosterIdentifiers(['In 2026 Jo sold 40 tickets.'], shortIds), true);
  // A real-length identifier is still caught.
  assert.equal(findRosterIdHits('In 2026, 03051898 sold tickets.', ID_ROSTER).length, 1);
});

test('identifiers: the gate still enforces names as well', () => {
  assert.throws(() => assertNoRosterIdentifiers(['Submitted by Jane Doe'], ID_ROSTER),
    (e) => e.isRedaction === true && /roster name/.test(e.message));
});

test('identifiers: clean payload passes, empty roster is a no-op', () => {
  assert.equal(assertNoRosterIdentifiers(['The vertex is (2, -3).', 'MATH10-AA11'], ID_ROSTER), true);
  assert.equal(assertNoRosterIdentifiers(['anything at all'], []), true);
  assert.equal(findRosterIdHits('', ID_ROSTER).length, 0);
  assert.equal(findRosterIdHits('text', [{ alias: 'X' }]).length, 0, 'an entry with no ids contributes nothing');
});
