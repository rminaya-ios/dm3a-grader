// lib/auditRules.js
// DM3A Grader — validation for a stored grading audit (models/AuditBatch.js).
//
// A whitelist: the returned value is rebuilt field by field, so nothing the client
// sends beyond these fields can reach the database. The one free-text field is the
// assignment title, which the client has already passed through redactRosterNames;
// here it is length-capped and refused if it carries an email address.

const LEVELS = ['P1', 'P2', 'P3', 'P4'];
const ERROR_TYPES = ['level', 'wrong_student', 'inconsistent'];
// A course alias as issued (src/blind/alias.js: PREFIX-XXXX), or a position label.
const ALIAS_RE = /^([A-Z0-9]{1,8}-[A-Z0-9]{4,6}|SUB-\d{1,4})$/;
const SEED_RE = /^[0-9a-f]{16}$/;
const COURSE_RE = /^[A-Z0-9][A-Z0-9 _.-]{0,39}$/;
const MAX_ITEMS = 500;

const count = (v) => Number.isInteger(v) && v >= 0 && v <= 10000;

function validateAuditBatch(body) {
  const b = body || {};
  const fail = (error) => ({ ok: false, error });

  const courseCode = String(b.courseCode || '').trim().toUpperCase();
  if (!COURSE_RE.test(courseCode)) return fail('courseCode is missing or malformed.');
  const assignment = String(b.assignment == null ? '' : b.assignment).trim();
  if (assignment.length > 120) return fail('assignment is too long.');
  if (/@/.test(assignment)) return fail('assignment may not contain an email address.');
  const date = new Date(b.date);
  if (Number.isNaN(date.getTime())) return fail('date is invalid.');
  if (!SEED_RE.test(String(b.seed || ''))) return fail('seed is invalid.');

  const c = b.counts || {};
  const counts = {};
  for (const l of ['P4', 'P3', 'P2', 'P1']) {
    if (!count(c[l])) return fail(`counts.${l} is invalid.`);
    counts[l] = c[l];
  }
  const nums = {};
  for (const k of ['graded', 'p12Audited', 'p12Errors', 'p34Audited', 'p34Errors', 'identityErrors']) {
    if (!count(b[k])) return fail(`${k} is invalid.`);
    nums[k] = b[k];
  }
  if (nums.p12Errors > nums.p12Audited || nums.p34Errors > nums.p34Audited) return fail('more errors than papers audited.');

  if (!Array.isArray(b.items) || b.items.length > MAX_ITEMS) return fail('items is invalid.');
  const items = [];
  for (const it of b.items) {
    const alias = String((it && it.alias) || '').trim().toUpperCase();
    if (!ALIAS_RE.test(alias)) return fail('An item alias is not a course alias.');
    if (!LEVELS.includes(it.graderLevel) || !LEVELS.includes(it.instructorLevel)) return fail('An item level is invalid.');
    const errorType = it.errorType == null ? null : it.errorType;
    if (errorType !== null && !ERROR_TYPES.includes(errorType)) return fail('An item errorType is invalid.');
    items.push({ alias, graderLevel: it.graderLevel, instructorLevel: it.instructorLevel, errorType, aliasConfirmed: it.aliasConfirmed === true });
  }
  if (items.length !== nums.p12Audited + nums.p34Audited) return fail('items do not match the audited counts.');

  return {
    ok: true,
    value: { courseCode, assignment, date, counts, ...nums, tightened: b.tightened === true, seed: b.seed, items },
  };
}

module.exports = { validateAuditBatch, ALIAS_RE };
