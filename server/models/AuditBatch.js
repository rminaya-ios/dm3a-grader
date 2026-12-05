// models/AuditBatch.js
// DM3A Grader — one grading audit: after a run, the instructor checks every P1/P2
// paper and a seeded sample of P3/P4 papers, and this records what they found.
// Feeds the per-course accuracy record (src/audit/auditLogic.js).
//
// FERPA: aliases and counts ONLY. There is no field that could hold a student's name,
// email or Blackboard username — `strict: 'throw'` refuses any field not listed here,
// and lib/auditRules.js only lets a course alias (PREFIX-XXXX) or a position label
// (SUB-n) into `alias`. test/auditApi.test.js checks no roster name ever lands here.

const mongoose = require('mongoose');

const LEVELS = ['P1', 'P2', 'P3', 'P4'];
const ERROR_TYPES = ['level', 'wrong_student', 'inconsistent'];

const itemSchema = new mongoose.Schema(
  {
    alias: { type: String, required: true },
    graderLevel: { type: String, enum: LEVELS, required: true },
    instructorLevel: { type: String, enum: LEVELS, required: true },
    errorType: { type: String, enum: [...ERROR_TYPES, null], default: null },
    aliasConfirmed: { type: Boolean, default: false },
  },
  { _id: false, strict: 'throw' }
);

const countsSchema = new mongoose.Schema(
  {
    P4: { type: Number, default: 0, min: 0 },
    P3: { type: Number, default: 0, min: 0 },
    P2: { type: Number, default: 0, min: 0 },
    P1: { type: Number, default: 0, min: 0 },
  },
  { _id: false, strict: 'throw' }
);

const auditBatchSchema = new mongoose.Schema(
  {
    // Owning account (models/User.js) — the instructor.
    instructorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    courseCode: { type: String, required: true },
    assignment: { type: String, default: '' },
    date: { type: Date, required: true },
    graded: { type: Number, default: 0, min: 0 },
    counts: { type: countsSchema, default: () => ({}) },
    p12Audited: { type: Number, default: 0, min: 0 },
    p12Errors: { type: Number, default: 0, min: 0 },
    p34Audited: { type: Number, default: 0, min: 0 },
    p34Errors: { type: Number, default: 0, min: 0 },
    identityErrors: { type: Number, default: 0, min: 0 },
    tightened: { type: Boolean, default: false },
    // The crypto.getRandomValues seed the P3/P4 sample was drawn with.
    seed: { type: String, required: true },
    items: { type: [itemSchema], default: [] },
  },
  { collection: 'auditBatches', timestamps: true, strict: 'throw' }
);

// One record per drawn batch; re-saving a batch (the instructor changed a verdict)
// replaces it.
auditBatchSchema.index({ instructorId: 1, seed: 1 }, { unique: true });
auditBatchSchema.index({ instructorId: 1, courseCode: 1, date: 1 });

module.exports = mongoose.model('AuditBatch', auditBatchSchema);
module.exports.LEVELS = LEVELS;
module.exports.ERROR_TYPES = ERROR_TYPES;
