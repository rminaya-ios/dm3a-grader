// src/blind/textRedact.js
// DM3A Grader — Blind Grading Mode, redaction for DIGITAL (typed) submissions.
//
// The name-zone path in redact.js exists because a scanned page carries the student's
// handwritten name inside the pixels: the only way to find it is OCR, and the only way
// to remove it is to paint over it. A TYPED submission is the opposite case. There is
// no name box and no handwriting — the name, when it is there at all, is a string. So
// OCRing a rendering of that string is both unnecessary and unreliable: BB Batch Mode
// with typed submissions failed every run on the image check (2026-09-26, MATH1010
// "Quadratic Functions") for pages that never had a name zone to verify.
//
// For digital submissions we therefore redact the TEXT: pull the characters out of the
// source (PDF text layer, word/document.xml, Blackboard's editor text), replace every
// roster name with that student's DM3A alias, and send the text. Everything here is
// pure — no DOM, no network, no pdfjs — so it is unit-testable and so the browser
// adapters that feed it stay thin.
//
// STILL FAIL-CLOSED, on the conditions that actually apply to text:
//   • no vault loaded for the course  → we have no names to remove and no alias to
//     substitute, so we cannot claim the text is clean;
//   • extraction returned nothing     → we are not looking at the submission at all;
//   • a roster name survives redaction → assertNoRosterNames throws before the payload
//     is built (the grading model must never receive an un-aliased name).

// ── Submission kinds ────────────────────────────────────────────────────────
// 'scan' is the existing image path and keeps the existing behaviour exactly.
export const KIND_SCAN = 'scan';
export const KIND_TEXT_PDF = 'text-pdf';
export const KIND_DOCX = 'docx';
export const KIND_BB_TEXT = 'bb-text';
export const KIND_BB_STUB = 'bb-stub';   // the .txt when it holds only metadata headers
export const KIND_UNKNOWN = 'unknown';

const DIGITAL_KINDS = new Set([KIND_TEXT_PDF, KIND_DOCX, KIND_BB_TEXT]);
export const isDigitalKind = (kind) => DIGITAL_KINDS.has(kind);

// What the Review Student Groups list shows per file.
export const KIND_LABELS = {
  [KIND_SCAN]: { label: 'Scan', detail: 'image pages — name-zone check runs' },
  [KIND_TEXT_PDF]: { label: 'Typed PDF', detail: 'text layer — names removed by text' },
  [KIND_DOCX]: { label: 'Typed .docx', detail: 'Word text — names removed by text' },
  [KIND_BB_TEXT]: { label: 'Typed in Blackboard', detail: 'editor text — names removed by text' },
  [KIND_BB_STUB]: { label: 'Receipt only', detail: "Blackboard's metadata file — nothing to grade" },
  [KIND_UNKNOWN]: { label: 'Unrecognized', detail: 'cannot be graded — assign or remove' },
};

// The one decision this whole module exists to make. Pixels can hide a handwritten name
// and must be OCR'd and painted over; text cannot, and is redacted by replacement.
// Getting this wrong in either direction is a privacy bug, so it is a named function
// with a test per submission kind rather than an inline condition.
export function redactionPathFor(kind) {
  if (isDigitalKind(kind)) return 'text';
  if (kind === KIND_UNKNOWN || kind === KIND_BB_STUB) return 'none';
  return 'name-zone';
}

// ── Blackboard filename identity ───────────────────────────────────────────
// Bulk-download names are "<assignment title>_<username>_attempt_<timestamp>[_<original
// filename>]", and the assignment title is the instructor's free text. A Blackboard Ultra
// title with a date in it — "Prep Task - Quadratic Functions - 9_17_26" — puts underscores
// on the LEFT of the username, which one regex cannot split: matching the username as
// [A-Za-z0-9_]+ swallowed the tail of the title and gave "17_26_03051898" instead of
// "03051898", so nothing joined to the roster and Confirm Students showed 0 of 10 mapped.
//
// So: split on the "_attempt_" delimiter and take exactly ONE token from the end of the
// left side. A username never contains an underscore; a title always may.
const ATTEMPT_MARKER = '_attempt_';
const TIMESTAMP_LEN = 19; // YYYY-MM-DD-HH-MM-SS
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}$/;

// Returns { studentId, timestamp, originalName }, or null when the name is not a
// Blackboard export — which routes the file to manual assignment.
export function parseBBFilename(filename) {
  const name = String(filename || '');
  // A title could itself contain "_attempt_", so the LAST occurrence is the delimiter:
  // everything after it is Blackboard's own fixed structure.
  const at = name.lastIndexOf(ATTEMPT_MARKER);
  if (at <= 0) return null;

  // Exactly one token, never more: the final "_"-delimited piece of the left side.
  const left = name.slice(0, at);
  const studentId = left.slice(left.lastIndexOf('_') + 1);
  if (!studentId || !/^[A-Za-z0-9.-]+$/.test(studentId)) return null;

  const right = name.slice(at + ATTEMPT_MARKER.length);
  const timestamp = right.slice(0, TIMESTAMP_LEN);
  if (!TIMESTAMP_RE.test(timestamp)) return null;

  // After the timestamp: "_<original filename>" for an attachment, or just the extension
  // (or nothing) for Blackboard's per-submission .txt.
  const tail = right.slice(TIMESTAMP_LEN);
  const originalName = tail.startsWith('_')
    ? tail.slice(1)
    // No original filename — a per-submission synthetic key, so the .txt cannot collide
    // with an attachment when Blackboard's duplicate exports are de-duplicated.
    : `${studentId}_${timestamp}${tail}`;
  if (!originalName) return null;

  return { studentId, timestamp, originalName };
}

// ── Roster matching for a parsed Blackboard identity ───────────────────────
// Which column a bulk-download filename carries varies by institution: CT State Ultra
// puts the numeric Student ID there ("03051898") while other exports put the username.
// So try Username first, then Student ID. Both sides are compared with whitespace and
// case removed, then again with leading zeros stripped — a roster CSV opened in Excel
// loses them ("03051898" becomes "3051898").
const idKey = (v) => String(v == null ? '' : v).replace(/\s+/g, '').toLowerCase();
const noZeros = (v) => idKey(v).replace(/^0+/, '');

export function matchRosterByBBId(parsedId, roster) {
  const want = idKey(parsedId);
  if (!want) return null;
  const list = Array.isArray(roster) ? roster : [];
  const wantNoZeros = noZeros(parsedId);
  // Ordered most specific first: an exact Username match is the strongest claim and a
  // zero-stripped match the weakest, so the loose ones are only reached when nothing
  // exact fits.
  const attempts = [
    (r) => idKey(r.bbUsername) === want,
    (r) => idKey(r.studentId) === want,
    (r) => !!wantNoZeros && noZeros(r.bbUsername) === wantNoZeros,
    (r) => !!wantNoZeros && noZeros(r.studentId) === wantNoZeros,
  ];
  for (const test of attempts) {
    const hit = list.find((r) => r && test(r));
    if (hit) return hit;
  }
  return null;
}

// A PDF needs this much extractable text before we will treat it as typed rather than
// scanned. Deliberately low: a correct open-response answer can be one short line
// ("x = 3 or x = -5"), and misclassifying that as a scan is what broke the run.
export const DIGITAL_TEXT_MIN_CHARS = 40;

// Classify by filename/MIME alone. A PDF is UNDECIDED here — only its contents say
// whether it is typed or scanned (see pdfKindFromProfile).
export function classifyByName(name, mime = '') {
  const n = String(name || '').toLowerCase();
  const m = String(mime || '').toLowerCase();
  if (n.endsWith('.docx') || m === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return KIND_DOCX;
  if (n.endsWith('.txt') || m === 'text/plain') return KIND_BB_TEXT;
  if (n.endsWith('.pdf') || m === 'application/pdf') return null; // needs a content probe
  if (m.startsWith('image/') || /\.(jpe?g|png|gif|webp|heic|heif|bmp|tiff?)$/i.test(n)) return KIND_SCAN;
  return KIND_UNKNOWN;
}

// Decide a PDF's kind from a text-layer probe.
//
// Text alone is NOT enough to skip the name-zone check: phone scanner apps add an OCR
// text layer to a photographed page, so such a file has both readable text AND a
// handwritten name in the pixels. Treating it as typed would skip the image check and
// leak the name. So a PDF counts as typed only when it has text AND no page-covering
// image; anything ambiguous falls back to 'scan', which is the stricter path.
//
// A typed paper with charts or screenshots (a final-project white paper) has images
// too, but none of them covers the page. Those papers used to fall to the scan path,
// where they were cut to 8 page images and run through the handwriting name-zone
// check, which blacked out ordinary headings. So: when the probe measured coverage
// (`scanPages` present), a PDF with text and NO page-covering image is typed, and
// its figures are left out (they are never sent, so they cannot leak). A profile
// without `scanPages` (old probe, or a probe failure) keeps the strict rule.
export const PAGE_COVER_FRACTION = 0.6;
export function pdfKindFromProfile(profile) {
  const chars = (profile && profile.chars) || 0;
  const hasImages = !!(profile && profile.hasImages);
  const measured = profile && Number.isInteger(profile.scanPages);
  if (hasImages && (!measured || profile.scanPages > 0)) return KIND_SCAN;
  return chars >= DIGITAL_TEXT_MIN_CHARS ? KIND_TEXT_PDF : KIND_SCAN;
}

// How much of one PDF page its images cover, from a pdf.js operator list. Images are
// drawn as the unit square under the current transform, so each one covers
// |a·d − b·c| of user space. Coverage is summed per page (a scanner that slices a
// photo into strips still adds up to the whole page) and capped at 1.
// `OPS` is pdfjsLib.OPS; `pageArea` is the page's width × height in user units.
export function pageImageCoverage(fnArray, argsArray, OPS, pageArea) {
  const IMAGE = new Set([OPS.paintImageXObject, OPS.paintJpegXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject]);
  const mul = (m, n) => [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  let covered = 0, images = 0;
  const rects = []; // each image's box in PDF user space, for cropping it out of a render
  for (let i = 0; i < (fnArray || []).length; i++) {
    const fn = fnArray[i], args = (argsArray && argsArray[i]) || [];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = mul(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (Array.isArray(args[0]) && args[0].length === 6) ctm = mul(ctm, args[0]); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (IMAGE.has(fn)) {
      images++;
      const a = Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]);
      covered += a;
      const xs = [ctm[4], ctm[0] + ctm[4], ctm[2] + ctm[4], ctm[0] + ctm[2] + ctm[4]];
      const ys = [ctm[5], ctm[1] + ctm[5], ctm[3] + ctm[5], ctm[1] + ctm[3] + ctm[5]];
      rects.push({ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), area: a });
    }
  }
  const area = Number(pageArea) > 0 ? Number(pageArea) : 1;
  return { images, coverage: Math.min(1, covered / area), rects };
}

// ── Text extraction: the pure halves ───────────────────────────────────────
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, e) => (ENTITIES[e.toLowerCase()] !== undefined ? ENTITIES[e.toLowerCase()] : m));
}

const tidy = (s) => String(s || '')
  .replace(/\r\n?/g, '\n')
  .replace(/[ \t]+\n/g, '\n')
  .replace(/\n{3,}/g, '\n\n')
  .replace(/[ \t]{2,}/g, ' ')
  .trim();

// word/document.xml → plain text. Paragraph and break elements become newlines before
// tags are stripped, so sentences don't run together into one unreadable line.
export function stripDocxXmlToText(xml) {
  const withBreaks = String(xml || '')
    .replace(/<w:tab\b[^>]*\/?>/gi, '\t')
    .replace(/<w:br\b[^>]*\/?>/gi, '\n')
    .replace(/<\/w:p>/gi, '\n')
    .replace(/<\/w:tr>/gi, '\n')
    .replace(/<\/w:tc>/gi, '\t');
  return tidy(decodeEntities(withBreaks.replace(/<[^>]*>/g, '')));
}

// Blackboard's editor text arrives as rich text.
export function htmlToText(html) {
  const withBreaks = String(html || '')
    .replace(/<\s*(script|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*br\b[^>]*\/?>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<\s*li\b[^>]*>/gi, '• ');
  return tidy(decodeEntities(withBreaks.replace(/<[^>]*>/g, '')));
}

// Blackboard writes one .txt per submission holding the metadata headers AND, when the
// student typed into the editor rather than attaching a file, the submission itself.
// Returns the submission text only — the headers (which carry "Name: Doe, Jane (jdoe)")
// are never part of what gets graded.
const BB_SECTIONS = ['Submission Field', 'Comments', 'Files', 'Current Grade', 'Date Submitted', 'Assignment', 'Name'];
export function parseBBSubmissionTxt(raw) {
  const text = String(raw || '').replace(/\r\n?/g, '\n');
  const nameHeader = (text.match(/^[ \t]*Name[ \t]*:[ \t]*(.+)$/im) || [])[1] || '';
  const start = text.search(/^[ \t]*Submission Field[ \t]*:[ \t]*$/im);
  if (start < 0) return { nameHeader, submissionText: '', hasSubmission: false };
  const afterLabel = text.indexOf('\n', start);
  if (afterLabel < 0) return { nameHeader, submissionText: '', hasSubmission: false };
  const rest = text.slice(afterLabel + 1);
  // Stop at the next top-level section header so "Comments:" / "Files:" never leak in.
  const others = BB_SECTIONS.filter((s) => s !== 'Submission Field');
  const stop = rest.search(new RegExp(`^[ \\t]*(?:${others.join('|')})[ \\t]*:`, 'im'));
  const body = htmlToText(stop < 0 ? rest : rest.slice(0, stop));
  return { nameHeader, submissionText: body, hasSubmission: body.length > 0 };
}

// ── The identity the model is shown (requirement 3) ────────────────────────
// An alias where the Blackboard username used to be. A username like "jdoe" is
// directory information that identifies a student, and nothing in grading needs it —
// the model is told separately what to use as the studentName. When the vault has no
// alias for this submission (an unparseable filename, or a student not on the roster)
// the value degrades to a neutral placeholder rather than falling back to the username:
// a missing alias must mean anonymous, not exposed.
export function identityLineValue(alias) {
  return String(alias || '').trim() || 'UNASSIGNED';
}

// ── Roster name matching ───────────────────────────────────────────────────
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A standalone given/family name shorter than this is matched case-SENSITIVELY. A
// two-letter surname like "An" or "Li" matched case-insensitively would rewrite the
// English word "an" throughout the submission and destroy the work being graded. Full
// names and "Name:" headers are always matched regardless of length, so the common
// leak is covered; a lone lowercase "li" in prose is the acknowledged residual gap.
const SHORT_NAME_MAX = 3;

const parts = (entry) => {
  const first = String((entry && entry.firstName) || '').trim();
  const last = String((entry && entry.lastName) || '').trim();
  if (first || last) return { first, last };
  // BB CSV import fills firstName/lastName, but a legacy roster line is "Full Name".
  const whole = String((entry && entry.studentName) || '').trim().replace(/\s+/g, ' ');
  if (!whole) return { first: '', last: '' };
  if (whole.includes(',')) {
    const [l, f] = whole.split(',');
    return { first: String(f || '').trim(), last: String(l || '').trim() };
  }
  const bits = whole.split(' ');
  return bits.length === 1 ? { first: bits[0], last: '' } : { first: bits[0], last: bits[bits.length - 1] };
};

// Every way one roster entry's name can appear, longest first so "Jane Doe" is replaced
// as a unit instead of becoming "ALIAS ALIAS".
function entryPatterns(entry) {
  const { first, last } = parts(entry);
  const out = [];
  if (first && last) {
    const f = escapeRe(first), l = escapeRe(last);
    // "First Last", "First M. Last", "Last, First", "Last,First"
    out.push(new RegExp(`\\b${f}(?:\\s+[A-Z]\\.?)?\\s+${l}\\b`, 'gi'));
    out.push(new RegExp(`\\b${l}\\s*,\\s*${f}\\b`, 'gi'));
  }
  for (const solo of [last, first]) {
    if (!solo) continue;
    const flags = solo.length <= SHORT_NAME_MAX ? 'g' : 'gi';
    out.push(new RegExp(`\\b${escapeRe(solo)}\\b`, flags));
  }
  return out;
}

// One shared matcher for the redactor and the assertion, so a name the redactor would
// replace can never be a name the assertion flags (and vice versa).
export function findRosterNameHits(text, roster) {
  const hay = String(text || '');
  const hits = [];
  if (!hay) return hits;
  for (const entry of roster || []) {
    for (const re of entryPatterns(entry)) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(hay)) !== null) {
        hits.push({ index: m.index, length: m[0].length, alias: (entry && entry.alias) || '' });
        if (m[0].length === 0) re.lastIndex++;
      }
    }
  }
  return hits.sort((a, b) => a.index - b.index || b.length - a.length);
}

const NAME_LABEL_LINE = /^([ \t]*(?:student[ \t]+)?(?:name|nombre)s?[ \t]*:[ \t]*)(.*)$/gim;

// Replace every roster name in `text` with that student's alias, and blank the value of
// any "Name: …" header line. Returns the redacted text and a count — never the names,
// which must not reach a log.
export function redactRosterNames(text, roster, { ownAlias = '' } = {}) {
  let out = String(text || '');
  let replacements = 0;

  // 1. "Name: …" / "Student Name: …" / "Nombre: …" header lines. Done first and by
  //    position, not by roster match: a misspelled or nickname value still identifies
  //    the student, and a roster lookup would miss it.
  out = out.replace(NAME_LABEL_LINE, (whole, label, value) => {
    if (!String(value).trim()) return whole;
    replacements++;
    return `${label}${ownAlias || '[REDACTED]'}`;
  });

  // 2. Roster names anywhere in the body. Matches are collected across the whole roster
  //    and applied right-to-left so earlier offsets stay valid; each name becomes ITS
  //    OWN student's alias, so a classmate mentioned by name is not relabelled as this
  //    student.
  const hits = findRosterNameHits(out, roster);
  const kept = [];
  let cursor = -1;
  for (const h of hits) {
    if (h.index < cursor) continue; // already inside a longer match
    kept.push(h);
    cursor = h.index + h.length;
  }
  for (let i = kept.length - 1; i >= 0; i--) {
    const h = kept[i];
    out = out.slice(0, h.index) + (h.alias || ownAlias || '[REDACTED]') + out.slice(h.index + h.length);
    replacements++;
  }
  return { text: out, replacements };
}

// ── Fail-closed gates ──────────────────────────────────────────────────────
// Tagged isRedaction so the existing grading-path aborts pick these up unchanged.
export function redactionError(message) {
  const err = new Error(message);
  err.isRedaction = true;
  return err;
}

// The vault holds the names to remove and the alias to put in their place. Without it
// there is nothing to redact against, so a digital submission cannot be cleared.
export function requireVault(roster, courseCode) {
  if (!Array.isArray(roster) || roster.length === 0) {
    throw redactionError(`Roster vault not loaded for ${courseCode || 'this course'} — unlock the course to redact typed submissions.`);
  }
  return roster;
}

export function requireExtractedText(text, fileLabel) {
  if (!String(text || '').trim()) {
    throw redactionError(`No text layer found in ${fileLabel} — treat as scan? Remove the file or re-upload it as a scan/image.`);
  }
  return text;
}

// ── Identifiers that are not names ─────────────────────────────────────────
// A Blackboard username ("jdoe") and an institutional Student ID ("03051898") single
// out a student just as surely as a name does, and neither is caught by the name
// matcher. They were reaching the model in the grading prompt. Checked here alongside
// the names so one gate covers every way a submission can be traced to a person.
//
// LENGTH FLOORS. A short identifier collides with ordinary mathematics: a Student ID of
// "2026" would match a year in a word problem, and a two-letter username would match
// prose. So an identifier must be at least MIN_ID_LEN characters, and an all-digit one
// at least MIN_NUMERIC_ID_LEN, before it is searched for. Real Blackboard usernames and
// institutional IDs clear both; the floors only exclude values too short to be
// distinguishable from the work being graded, which is the safer failure for grading
// and the acknowledged residual gap for privacy.
const MIN_ID_LEN = 4;
const MIN_NUMERIC_ID_LEN = 6;

const usableId = (v) => {
  const t = String(v == null ? '' : v).trim();
  if (t.length < MIN_ID_LEN) return '';
  if (/^\d+$/.test(t) && t.length < MIN_NUMERIC_ID_LEN) return '';
  return t;
};

// Every roster identifier found in `text`, with the field it came from.
export function findRosterIdHits(text, roster) {
  const hay = String(text || '');
  const hits = [];
  if (!hay) return hits;
  for (const entry of roster || []) {
    for (const [field, raw] of [['Username', entry && entry.bbUsername], ['Student ID', entry && entry.studentId]]) {
      const id = usableId(raw);
      if (!id) continue;
      // Word boundaries so "jdoe" does not match inside "jdoer", and an ID does not
      // match inside a longer number.
      const re = new RegExp(`(^|[^A-Za-z0-9])${escapeRe(id)}([^A-Za-z0-9]|$)`, 'gi');
      let m;
      while ((m = re.exec(hay)) !== null) {
        hits.push({ index: m.index, field, alias: (entry && entry.alias) || '' });
        re.lastIndex = m.index + 1; // overlapping separators must not hide a second hit
      }
    }
  }
  return hits.sort((a, b) => a.index - b.index);
}

// The gate the grading paths call: no roster NAME and no roster IDENTIFIER may be in
// the payload. Throws the same fail-closed, isRedaction-tagged error as the name check,
// and like it never puts the offending value into the message or the logs.
export function assertNoRosterIdentifiers(textBlocks, roster, ctx = '') {
  const blocks = Array.isArray(textBlocks) ? textBlocks : [textBlocks];
  assertNoRosterNames(blocks, roster, ctx);
  for (let i = 0; i < blocks.length; i++) {
    const hits = findRosterIdHits(blocks[i], roster);
    if (hits.length > 0) {
      const fields = [...new Set(hits.map((h) => h.field))].join(' and ');
      throw redactionError(
        `Blocked before sending: ${hits.length} roster identifier${hits.length === 1 ? '' : 's'} (${fields}) still present in the grading payload` +
        `${ctx ? ` for ${ctx}` : ''} (text block ${i + 1}). Grading was stopped to protect privacy.`
      );
    }
  }
  return true;
}

// REQUIREMENT: the grading model must only ever receive redacted text. Called on the
// assembled payload, immediately before the request — the last gate, after which
// nothing else touches the text.
export function assertNoRosterNames(textBlocks, roster, ctx = '') {
  const blocks = Array.isArray(textBlocks) ? textBlocks : [textBlocks];
  for (let i = 0; i < blocks.length; i++) {
    const hits = findRosterNameHits(blocks[i], roster);
    if (hits.length > 0) {
      // The name itself is deliberately absent from the message and the logs.
      throw redactionError(
        `Blocked before sending: ${hits.length} roster name${hits.length === 1 ? '' : 's'} still present in the grading payload` +
        `${ctx ? ` for ${ctx}` : ''} (text block ${i + 1}). Grading was stopped to protect privacy.`
      );
    }
  }
  return true;
}
