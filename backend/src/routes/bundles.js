const express = require('express');
const router = express.Router();
const { findActiveBundles, MULTI_BUNDLE_DISCOUNT, TRIAL_DAYS } = require('../lib/bundles');

// Public bundle catalog (used by the register page and billing UI)
router.get('/', async (req, res) => {
  try {
    const bundles = await findActiveBundles();
    res.json({
      success: true,
      data: bundles.map(b => ({
        id: b.id,
        key: b.key,
        name: b.name,
        description: b.description,
        price: b.price,
        modules: b.modules,
        sortOrder: b.sortOrder
      })),
      discount: MULTI_BUNDLE_DISCOUNT,
      trialDays: TRIAL_DAYS
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
