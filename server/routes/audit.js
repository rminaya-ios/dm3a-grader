// routes/audit.js
// DM3A Grader — the signed-in instructor's grading audits. Mounted at /api/my/audit.
//
//   GET  /?courseCode=   the caller's audit batches (one course, or all), oldest first
//   PUT  /               save one batch; re-saving the same seed replaces it
//
// Always scoped to the caller (lib/owner.js). piiGuard refuses any name-like field
// and lib/auditRules.js rebuilds the record from a whitelist, so a student name has no
// path into the auditBatches collection.

const express = require('express');
const AuditBatch = require('../models/AuditBatch.js');
const { requireAuth } = require('../lib/auth.js');
const { ownerFilter } = require('../lib/owner.js');
const { piiGuard } = require('../middleware/piiGuard.js');
const { validateAuditBatch } = require('../lib/auditRules.js');

const router = express.Router();
router.use(requireAuth);

const PUBLIC = '-_id -__v -instructorId -createdAt -updatedAt';

router.get('/', async (req, res) => {
  try {
    const filter = ownerFilter(req, 'instructorId');
    const code = String(req.query.courseCode || '').trim().toUpperCase();
    if (code) filter.courseCode = code;
    const batches = await AuditBatch.find(filter).sort({ date: 1 }).select(PUBLIC).lean();
    return res.json({ batches });
  } catch (err) {
    console.error('[audit] list error:', err.message);
    return res.status(500).json({ error: 'Could not load the audit record.' });
  }
});

router.put('/', piiGuard, async (req, res) => {
  try {
    const check = validateAuditBatch(req.body);
    if (!check.ok) return res.status(400).json({ error: check.error });
    const owner = ownerFilter(req, 'instructorId');
    const doc = await AuditBatch.findOneAndUpdate(
      { ...owner, seed: check.value.seed },
      { $set: { ...check.value, ...owner } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
    ).select(PUBLIC).lean();
    return res.json({ batch: doc });
  } catch (err) {
    console.error('[audit] save error:', err.message);
    return res.status(500).json({ error: 'Could not save the audit.' });
  }
});

module.exports = router;
