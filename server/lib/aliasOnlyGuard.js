// lib/aliasOnlyGuard.js
// DM3A — may this course become alias-only?
//
// An alias-only course (src/blind/aliasOnly.js) holds aliases and nothing else. A
// course that already has names somewhere must never be flagged alias-only: its
// printed cards belong to a named roster, and a second, name-less alias list beside
// it would split the course's work across two alias sets. The browser checks this
// too, but only the server sees every store, so the rule lives here.
//
// Returns a refusal message, or null when the course may become alias-only.

const Roster = require('../models/Roster.js');
const RosterVault = require('../models/RosterVault.js');
const rosterCrypto = require('./rosterCrypto.js');

const ONLY_ALIAS = (s) => !!s && typeof s === 'object' && typeof s.alias === 'string'
  && s.alias.trim() !== '' && Object.keys(s).every((k) => k === 'alias');

async function aliasOnlyConflict({ ownerId, courseCode, course, body = {} }) {
  if ((course && course.vaulted) || body.vaulted === true) {
    return `${courseCode} is a secured course with a roster, so it can't become alias-only.`;
  }
  // The passphrase vault is keyed by course code. One this account owns, or an
  // ownerless one it could claim, is this course's roster.
  if (await RosterVault.exists({ courseId: courseCode, ownerId: { $in: [ownerId, null] } })) {
    return `${courseCode} has a passphrase-secured roster on the server, so it can't become alias-only.`;
  }
  if (course && course._id) {
    const doc = await Roster.findOne({ courseId: course._id, ownerId }).lean();
    if (doc) {
      let students;
      try {
        const opened = rosterCrypto.open(doc.sealed);
        students = Array.isArray(opened && opened.students) ? opened.students : [];
      } catch {
        return `${courseCode} has a stored roster that could not be read, so it can't become alias-only.`;
      }
      if (!students.every(ONLY_ALIAS)) {
        return `${courseCode} has a roster with student details on the server, so it can't become alias-only.`;
      }
    }
  }
  return null;
}

module.exports = { aliasOnlyConflict };
