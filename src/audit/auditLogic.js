// src/audit/auditLogic.js
// DM3A Grader — the grading audit: which papers the instructor checks after a run,
// when the check widens, and what the running record says about accuracy.
//
// Pure, no React. Used by AuditPanel / AccuracyDashboard, unit-tested in
// test/auditLogic.test.js.
//
// FERPA: the only thing this module ever writes into a stored audit record is a
// course alias (or a neutral "SUB-n" position label), a level and an error type.
// buildAuditDoc is a whitelist — it never reads studentName, renamedName or a roster
// row — and test/auditLogic.test.js checks that no roster name survives it.

import { effectiveOverall, effectiveDimensions, deriveOverall } from "../levels.js";

export const LEVELS = ["P1", "P2", "P3", "P4"];
const SCORE = { P1: 1, P2: 2, P3: 3, P4: 4 };
export const isLevel = (v) => Object.prototype.hasOwnProperty.call(SCORE, v);
export const isLowBand = (lvl) => lvl === "P1" || lvl === "P2";
export const isHighBand = (lvl) => lvl === "P3" || lvl === "P4";

// Error types the instructor can pick when they disagree.
export const ERROR_TYPES = {
  level: "Level",
  wrong_student: "Wrong student",
  inconsistent: "Overall doesn't match dimensions",
};

// How many clean batches in a row end tightened sampling.
export const CLEAN_BATCHES_TO_RELAX = 3;

// ── Seed + reproducible shuffle ───────────────────────────────────────────────
// The seed comes from crypto.getRandomValues and is stored with the batch, so the
// sample can be re-drawn exactly from the record.
export function newSeed() {
  const words = new Uint32Array(2);
  globalThis.crypto.getRandomValues(words);
  return [...words].map((w) => w.toString(16).padStart(8, "0")).join("");
}

// mulberry32 over the seed's two 32-bit words, folded together.
function rngFromSeed(seed) {
  const hex = String(seed || "").padStart(16, "0").slice(-16);
  let a = (parseInt(hex.slice(0, 8), 16) ^ Math.imul(parseInt(hex.slice(8), 16), 0x9e3779b1)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle(list, seed) {
  const out = [...list];
  const rnd = rngFromSeed(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Half of the P3/P4 papers, at least 3, all of them when there are fewer than 3.
export function highBandSampleSize(n) {
  return Math.min(n, Math.max(3, Math.ceil(n / 2)));
}

// ── Internal inconsistency ────────────────────────────────────────────────────
// The overall level sits below every dimension or above every dimension.
export function isInconsistent(overall, dimensionLevels) {
  if (!isLevel(overall)) return false;
  const scores = (dimensionLevels || []).filter(isLevel).map((l) => SCORE[l]);
  if (!scores.length) return false;
  const o = SCORE[overall];
  return o < Math.min(...scores) || o > Math.max(...scores);
}

// The grading state of each paper at the moment the audit starts. Frozen, so the
// record shows what the grader said even after the instructor overrides it. Holds no
// names: the alias is the confirmed course alias on a secured course, else nothing.
export function snapshotPapers(results, overrides, studentMapping, vaulted) {
  return (results || []).map((s, i) => {
    const ov = (overrides && overrides[s.studentName]) || {};
    const level = effectiveOverall(s, ov);
    if (!isLevel(level)) return null; // ungraded rows (ERROR/HEIC/DOCX) are not audited
    const dims = effectiveDimensions(s, ov);
    return {
      paperIndex: i,
      alias: vaulted ? (studentMapping[i] || "") : "",
      level,
      dimensionLevels: Object.values(dims),
      suggestedLevel: deriveOverall(dims),
      priorOverall: ov.overall || null,
    };
  }).filter(Boolean);
}

// ── The queue ─────────────────────────────────────────────────────────────────
// papers: [{ paperIndex, alias, level, dimensionLevels, suggestedLevel }]
//   level           — the overall level as shown (graded rows only)
//   suggestedLevel  — the level the dimensions imply, used for the auto-flag
// Returns { items, tightened, highBandTotal }. Every P1/P2 paper is in; the P3/P4
// papers are all in when `tightened`, otherwise a seeded random sample.
export function buildQueue(papers, { seed, tightened = false } = {}) {
  const graded = (papers || []).filter((p) => isLevel(p.level));
  const low = graded.filter((p) => isLowBand(p.level));
  const high = graded.filter((p) => isHighBand(p.level));
  const chosenHigh = tightened ? high : seededShuffle(high, seed).slice(0, highBandSampleSize(high.length));
  const chosen = new Set(chosenHigh.map((p) => p.paperIndex));
  const items = [...low, ...high.filter((p) => chosen.has(p.paperIndex))].map(makeItem);
  return { items, tightened: !!tightened, highBandTotal: high.length };
}

function makeItem(p) {
  const item = {
    paperIndex: p.paperIndex,
    alias: p.alias,
    graderLevel: p.level,
    aliasConfirmed: false,
    verdict: null, // "agree" | "disagree"
    instructorLevel: null,
    errorType: null,
    autoFlagged: false,
    reviewed: false,
  };
  // AUTO-FLAG: the overall is outside the span of its own dimensions — recorded as an
  // internal-inconsistency error before the instructor sees the paper. The suggested
  // correction is what the dimensions imply; the instructor can still change it.
  if (isInconsistent(p.level, p.dimensionLevels)) {
    item.autoFlagged = true;
    item.verdict = "disagree";
    item.errorType = "inconsistent";
    item.instructorLevel = isLevel(p.suggestedLevel) ? p.suggestedLevel : p.level;
  }
  return item;
}

// ── Tightening ────────────────────────────────────────────────────────────────
// Any sampled P3/P4 paper marked Disagree pulls the rest of the P3/P4 papers into the
// queue. Returns the queue unchanged when there is nothing to add.
export function applyTightening(queue, papers) {
  if (!queue || queue.tightened) return queue;
  const highMiss = queue.items.some((it) => isHighBand(it.graderLevel) && it.verdict === "disagree");
  if (!highMiss) return queue;
  const have = new Set(queue.items.map((it) => it.paperIndex));
  const extra = (papers || [])
    .filter((p) => isHighBand(p.level) && !have.has(p.paperIndex))
    .map(makeItem);
  return { ...queue, items: [...queue.items, ...extra], tightened: true };
}

// From an instructor+course's saved batches (any order), should the NEXT batch start
// tightened? A batch with a P3/P4 error tightens; once tightened, 3 clean batches in a
// row (no errors of any kind) relax it. A batch with only P1/P2 errors restarts the count.
export function tighteningState(batches) {
  const sorted = [...(batches || [])].sort((a, b) => new Date(a.date) - new Date(b.date));
  let tight = false;
  let cleanStreak = 0;
  for (const b of sorted) {
    const errors = (b.p12Errors || 0) + (b.p34Errors || 0);
    if ((b.p34Errors || 0) > 0) { tight = true; cleanStreak = 0; continue; }
    if (!tight) continue;
    if (errors === 0) {
      cleanStreak++;
      if (cleanStreak >= CLEAN_BATCHES_TO_RELAX) { tight = false; cleanStreak = 0; }
    } else {
      cleanStreak = 0;
    }
  }
  return { tightenNext: tight, cleanStreak };
}

// ── Progress + counts ─────────────────────────────────────────────────────────
// Agree is complete. Disagree needs an error type and a level — and a "Level" error
// needs a level that actually differs from the grader's.
// An auto-flagged paper arrives already marked as an error, but still needs the
// instructor to look at it and confirm the corrected level.
export const itemDone = (it) =>
  (!it.autoFlagged || !!it.reviewed) && (it.verdict === "agree" ||
  (it.verdict === "disagree" && !!it.errorType && isLevel(it.instructorLevel) &&
    !(it.errorType === "level" && it.instructorLevel === it.graderLevel)));

export function papersLeft(queue) {
  return queue ? queue.items.filter((it) => !itemDone(it)).length : 0;
}

// An item counts as an error when the instructor disagreed. Each error is counted once,
// in the band of the grader's level; identityErrors is the wrong-student subset.
export function batchCounts(queue, papers) {
  const counts = { P4: 0, P3: 0, P2: 0, P1: 0 };
  for (const p of papers || []) if (isLevel(p.level)) counts[p.level]++;
  const out = { counts, graded: Object.values(counts).reduce((a, b) => a + b, 0),
    p12Audited: 0, p12Errors: 0, p34Audited: 0, p34Errors: 0, identityErrors: 0 };
  for (const it of (queue && queue.items) || []) {
    if (!itemDone(it)) continue;
    const err = it.verdict === "disagree";
    if (isLowBand(it.graderLevel)) { out.p12Audited++; if (err) out.p12Errors++; }
    else { out.p34Audited++; if (err) out.p34Errors++; }
    if (err && it.errorType === "wrong_student") out.identityErrors++;
  }
  return out;
}

// ── The stored record ─────────────────────────────────────────────────────────
// A safe alias for the record: a course alias as issued (PREFIX-XXXX), else the paper's
// position. Anything else — a name, an email, a Blackboard username — becomes SUB-n.
export const ALIAS_RE = /^[A-Z0-9]{1,8}-[A-Z0-9]{4,6}$/;
export function safeAlias(candidate, paperIndex) {
  const a = String(candidate || "").trim().toUpperCase();
  return ALIAS_RE.test(a) ? a : `SUB-${paperIndex + 1}`;
}

// The auditBatches document. Whitelist only: every field is built here from counts,
// levels and safe aliases — never copied from a result row.
export function buildAuditDoc({ courseCode, assignment, date, seed, queue, papers }) {
  const c = batchCounts(queue, papers);
  return {
    courseCode: String(courseCode || "").trim().toUpperCase(),
    assignment: String(assignment || "").trim().slice(0, 120),
    date: new Date(date || Date.now()).toISOString(),
    graded: c.graded,
    counts: c.counts,
    p12Audited: c.p12Audited,
    p12Errors: c.p12Errors,
    p34Audited: c.p34Audited,
    p34Errors: c.p34Errors,
    identityErrors: c.identityErrors,
    tightened: !!(queue && queue.tightened),
    seed: String(seed || ""),
    items: ((queue && queue.items) || []).filter(itemDone).map((it) => ({
      alias: safeAlias(it.alias, it.paperIndex),
      graderLevel: it.graderLevel,
      instructorLevel: it.verdict === "disagree" ? it.instructorLevel : it.graderLevel,
      errorType: it.verdict === "disagree" ? it.errorType : null,
      aliasConfirmed: !!it.aliasConfirmed,
    })),
  };
}

// ── Accuracy ──────────────────────────────────────────────────────────────────
// One-sided Clopper-Pearson upper bound on the error rate with x errors in n papers:
// the p at which P(X <= x | n, p) = 1 - conf. Found by bisection on the binomial CDF
// (equivalent to the Beta(x+1, n-x) quantile at conf), in log space so large n is safe.
function logChoose(n, k) {
  let s = 0;
  for (let i = 1; i <= k; i++) s += Math.log(n - k + i) - Math.log(i);
  return s;
}
export function binomCdf(x, n, p) {
  if (p <= 0) return 1;
  if (p >= 1) return x >= n ? 1 : 0;
  let total = 0;
  for (let k = 0; k <= x; k++) total += Math.exp(logChoose(n, k) + k * Math.log(p) + (n - k) * Math.log1p(-p));
  return Math.min(1, total);
}
export function clopperPearsonUpper(x, n, conf = 0.95) {
  if (!(n > 0)) return 1;
  if (x >= n) return 1;
  const alpha = 1 - conf;
  if (x === 0) return 1 - Math.pow(alpha, 1 / n); // closed form
  let lo = 0, hi = 1;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (binomCdf(x, n, mid) > alpha) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

export const VERIFY_THRESHOLD = 0.05;

// The smallest n at which x errors still earn the badge.
export function papersNeeded(x, threshold = VERIFY_THRESHOLD) {
  let n = x + 1;
  while (clopperPearsonUpper(x, n) > threshold) n++;
  return n;
}

export function accuracyStats(batches) {
  let p12A = 0, p12E = 0, p34A = 0, p34E = 0, idE = 0;
  for (const b of batches || []) {
    p12A += b.p12Audited || 0; p12E += b.p12Errors || 0;
    p34A += b.p34Audited || 0; p34E += b.p34Errors || 0;
    idE += b.identityErrors || 0;
  }
  const audited = p12A + p34A;
  const errors = p12E + p34E;
  const rate = (e, n) => (n > 0 ? 1 - e / n : null);
  const upper = audited > 0 ? clopperPearsonUpper(errors, audited) : null;
  return {
    batches: (batches || []).length,
    audited, errors, identityErrors: idE,
    accuracy: rate(errors, audited),
    p12Accuracy: rate(p12E, p12A), p12Audited: p12A,
    p34Accuracy: rate(p34E, p34A), p34Audited: p34A,
    upperBound: upper,
    verified: upper != null && upper <= VERIFY_THRESHOLD,
    // Papers still needed at the current error count, if not yet verified.
    papersToVerify: upper != null && upper > VERIFY_THRESHOLD ? Math.max(0, papersNeeded(errors) - audited) : 0,
  };
}

// ── CSV ───────────────────────────────────────────────────────────────────────
export const CSV_COLUMNS = ["Date", "Course", "Assignment", "Papers graded", "P4", "P3", "P2", "P1",
  "P1/P2 audited", "P1/P2 errors", "P3/P4 audited", "P3/P4 errors", "Tightened", "Notes"];

const csvCell = (v) => {
  const s = String(v == null ? "" : v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// Notes are generated, never typed, so a name has no way in.
export function batchNotes(b) {
  const notes = [];
  if (b.identityErrors) notes.push(`${b.identityErrors} wrong-student`);
  const inconsistent = (b.items || []).filter((it) => it.errorType === "inconsistent").length;
  if (inconsistent) notes.push(`${inconsistent} overall/dimension mismatch`);
  return notes.join("; ");
}

export function auditCsv(batches) {
  const rows = [...(batches || [])]
    .sort((a, b) => new Date(a.date) - new Date(b.date))
    .map((b) => [
      String(b.date || "").slice(0, 10), b.courseCode, b.assignment, b.graded,
      b.counts?.P4 ?? 0, b.counts?.P3 ?? 0, b.counts?.P2 ?? 0, b.counts?.P1 ?? 0,
      b.p12Audited, b.p12Errors, b.p34Audited, b.p34Errors, b.tightened ? "Yes" : "No", batchNotes(b),
    ]);
  return [CSV_COLUMNS, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
