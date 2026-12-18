// src/setupLayout.js
// DM3A Grader — which setup layout an account sees, and what a course card offers.
//
// Two layouts (approved Dec 17):
//   classic — the setup screen exactly as it was. Every account that existed before
//             the Guided layout stays here, including the Mac Mini's, whose driver
//             (dm3a-attendance/scripts/lib/graderDriver.mjs) reads this screen.
//   guided  — for new instructors: Course first, then Subject, Assignment, uploads,
//             with optional fields under "More options"; Manage Courses on its own
//             page, each course showing its status and two main actions.
//
// Pure functions only — App.jsx renders from these, and test/setupLayout.test.js pins them.

import { isAliasOnlyCourse, aliasOnlyOfferState } from './blind/aliasOnly.js';

// No account (or an account record with no layout) is Classic: nobody is moved.
export const layoutOf = (user) => (user && user.layout === 'guided' ? 'guided' : 'classic');

// Section order on the setup screen. Classic is today's order, unchanged.
export const CLASSIC_SECTIONS = [
  'subject', 'assignmentName', 'rubricNotes', 'dimensions', 'problems',
  'course', 'professorEmail', 'sessionDetails', 'manageCourses', 'uploads', 'grade',
];
export const GUIDED_SECTIONS = ['course', 'subject', 'assignmentName', 'uploads', 'moreOptions', 'grade'];
export const GUIDED_MORE_OPTIONS = ['rubricNotes', 'dimensions', 'problems', 'professorEmail', 'sessionDetails'];

// The course's state and what its Guided card leads with. `ctx`:
//   unlocked    — this browser holds the course's roster/alias list
//   cardCount   — number of aliases, when an alias-only list is loaded
//   vaultSeen   — passphrase-vault lookup (undefined pending, null failed, bool)
//   signedIn    — an account session exists
export function courseCardModel(course, ctx = {}) {
  const { unlocked = false, cardCount = 0, vaultSeen, signedIn = false } = ctx;
  const names = (course.roster || []).length;
  let kind, label, primary;
  if (course.vaulted || vaultSeen === true) {
    kind = unlocked ? 'secured-unlocked' : 'secured-locked';
    label = unlocked ? '🔒 Secured · unlocked' : '🔒 Secured · locked';
    primary = unlocked ? ['view-aliases', 'print-cards'] : ['unlock', 'print-cards'];
  } else if (isAliasOnlyCourse(course)) {
    kind = 'alias-only';
    label = unlocked ? `Alias-only · ${cardCount} card${cardCount === 1 ? '' : 's'}` : 'Alias-only';
    primary = ['print-cards', 'add-cards'];
  } else if (names > 0) {
    kind = 'names';
    label = `${names} student${names === 1 ? '' : 's'} · not secured`;
    primary = ['secure', 'edit'];
  } else {
    kind = 'empty';
    label = 'Empty — no roster yet';
    primary = ['import-csv', 'make-alias-only'];
  }
  // Alias-only and empty courses never show the passphrase, Secure roster or the
  // admin-key (Student Access Code) items — not even under Advanced.
  const quiet = kind === 'alias-only' || kind === 'empty';
  return {
    kind,
    label,
    primary,
    offer: kind === 'empty' ? aliasOnlyOfferState({ course, vaultSeen, signedIn }) : 'hidden',
    showPassphrase: !quiet,
    showSecure: !quiet,
    showAccessCode: !quiet,
    // Purge and Delete live only in the danger area, never among the actions.
    danger: course.vaulted || vaultSeen === true ? ['purge-vault', 'delete-course'] : ['delete-course'],
  };
}

// The Guided danger area asks for the course code to be typed back.
export const confirmsDanger = (course, typed) =>
  String(typed || '').trim().toUpperCase() === String(course.courseCode || '').trim().toUpperCase();
