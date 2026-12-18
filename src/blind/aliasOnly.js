// src/blind/aliasOnly.js
// DM3A Grader — alias-only courses (outside validators, no roster upload).
//
// An alias-only course never holds a student name anywhere: the instructor generates
// N alias cards, hands them out, and each student writes the alias on their work. The
// list stored on the server (roster v2, /api/my/roster) is { alias } entries and
// nothing else, so there is no name to leak and none to look up.
//
// Because there is no roster, typed work cannot be checked for names: the typed-text
// redactor works by searching for the roster's names, and an alias-only course has
// none. Decision (Dec 17): alias-only courses grade scans and photos only, where the
// handwriting name-zone pass covers the name, and REFUSE typed submissions outright.
//
// Pure functions only — App.jsx does the network and state work.

import { coursePrefix, generateAlias, normalizeAlias } from './alias.js';
import { isDigitalKind } from './textRedact.js';

export const ALIAS_ONLY_MAX = 300;   // per course, across every "generate" click

export const isAliasOnlyCourse = (c) => !!(c && c.aliasOnly);

// Every key on an entry other than these is treated as identity and refused.
const ALLOWED_KEYS = new Set(['alias']);

// The keys on an entry that are not allowed in an alias-only list (names, emails,
// usernames, ids — anything). Empty array = the entry is alias-only.
export function extraFieldsOf(entry) {
  if (!entry || typeof entry !== 'object') return [];
  return Object.keys(entry).filter((k) => !ALLOWED_KEYS.has(k));
}

export const isAliasOnlyEntry = (e) =>
  !!(e && typeof e.alias === 'string' && e.alias.trim()) && extraFieldsOf(e).length === 0;

export const isAliasOnlyRoster = (list) =>
  Array.isArray(list) && list.length > 0 && list.every(isAliasOnlyEntry);

// The existing list plus `count` NEW aliases. Existing entries are returned untouched
// and in order (an issued alias is permanent — it is on paper); new aliases never
// collide with an existing one. Throws rather than ever mixing names into the list.
export function makeAliasOnlyRoster(courseCode, count, existing = []) {
  const n = Number(count);
  if (!Number.isInteger(n) || n < 1) throw new Error('Enter how many alias cards to generate (1 or more).');
  const prior = Array.isArray(existing) ? existing : [];
  if (prior.some((e) => !isAliasOnlyEntry(e))) {
    throw new Error('This course already has a roster with student details, so it cannot be used as an alias-only course.');
  }
  if (prior.length + n > ALIAS_ONLY_MAX) {
    throw new Error(`An alias-only course can hold at most ${ALIAS_ONLY_MAX} cards (it has ${prior.length}).`);
  }
  const prefix = coursePrefix(courseCode);
  const used = new Set(prior.map((e) => normalizeAlias(e.alias)));
  const added = [];
  while (added.length < n) {
    const alias = generateAlias(prefix);
    const k = normalizeAlias(alias);
    if (used.has(k)) continue;
    used.add(k);
    added.push({ alias });
  }
  return { students: [...prior.map((e) => ({ alias: e.alias })), ...added], added };
}

// Report identity for a matched roster entry. A secured course's entry has a name;
// an alias-only entry does not, and must render as the alias alone — never
// " (ALIAS)" or "NA_NA_ALIAS" in a file name.
export function entryIdentity(entry, { namesUnlocked = false, projectorMode = false } = {}) {
  const alias = entry.alias;
  let lastName = entry.lastName || '', firstName = entry.firstName || '';
  const full = String(entry.studentName || '').trim();
  if (!lastName && !firstName && full) {
    if (full.includes(',')) { const [l, f] = full.split(','); lastName = l.trim(); firstName = (f || '').trim(); }
    else { const p = full.split(/\s+/); lastName = p[p.length - 1] || ''; firstName = p.slice(0, -1).join(' '); }
  }
  const realName = full || `${firstName} ${lastName}`.trim();
  if (!realName) {
    return { resolved: true, named: false, realName: alias, safeLabel: alias, alias, lastName: '', firstName: '', display: alias };
  }
  const display = (namesUnlocked && !projectorMode) ? `${realName} (${alias})` : alias;
  return { resolved: true, named: true, realName, safeLabel: alias, alias, lastName, firstName, display };
}

// 1-based positions of the typed entries in a list of submission kinds (or of lists
// of kinds, one list per student). A Blackboard metadata receipt is not typed work.
export function typedPositions(kinds) {
  const out = [];
  (kinds || []).forEach((k, i) => {
    const typed = Array.isArray(k) ? k.some(isDigitalKind) : isDigitalKind(k);
    if (typed) out.push(i + 1);
  });
  return out;
}

// The refusal shown when typed work is dropped into an alias-only course. `positions`
// are 1-based file/student numbers — never file names, which can carry a username.
export function typedRefusalMessage(courseCode, positions, noun = 'file') {
  const list = positions.join(', ');
  const many = positions.length !== 1;
  return (
    `${courseCode} is an alias-only course, so it grades scanned or photographed work only. ` +
    `${positions.length} ${noun}${many ? 's are' : ' is'} typed (a text PDF, Word file or Blackboard text entry): ${noun} ${list}. ` +
    `Typed work can't be checked for student names without a roster, so nothing was graded. ` +
    `Remove ${many ? 'those' : 'that'} ${noun}${many ? 's' : ''} and grade the rest, or ask the student${many ? 's' : ''} to write the alias on paper and submit a scan or photo.`
  );
}

// Whether Manage Courses may offer "make this alias-only" for a course, given what
// the page knows. `vaultSeen` is the passphrase-vault lookup for this course:
// undefined = not back yet, null = the lookup failed, true/false = the answer.
// The offer is shown ONLY on a definite "no vault" — never while unsure.
export function aliasOnlyOfferState({ course, vaultSeen, signedIn }) {
  if (!course || course.vaulted || course.aliasOnly || (course.roster || []).length) return 'hidden';
  if (vaultSeen === true) return 'hidden';
  if (!signedIn || !course.id) return 'sign-in';
  if (vaultSeen === undefined) return 'checking';
  if (vaultSeen === null) return 'check-failed';
  return 'offer';
}

// The check Generate runs itself, immediately before flagging a course, from fresh
// lookups (not the page's earlier ones). Throws the refusal; returns nothing.
export function assertMayBecomeAliasOnly({ course, vault, rosterStudents }) {
  const code = course && course.courseCode;
  if (course && course.vaulted) throw new Error(`${code} is a secured course with a roster, so it can't become alias-only.`);
  if ((course && course.roster || []).length) throw new Error(`${code} has student names on this device, so it can't become alias-only.`);
  if (vault) throw new Error(`${code} has a passphrase-secured roster on the server, so it can't become alias-only.`);
  if ((rosterStudents || []).some((s) => !isAliasOnlyEntry(s))) {
    throw new Error(`${code} has a roster with student details on the server, so it can't become alias-only.`);
  }
}
