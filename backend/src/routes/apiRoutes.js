const express = require('express');
const router = express.Router();
const inv = require('../controllers/inventoryController');
const crm = require('../controllers/crmController');
const { denyCashier } = require('../middleware/auth');

router.post('/inventory', denyCashier, inv.addStock);
router.post('/crm', denyCashier, crm.createLead);
// M-Pesa callbacks are handled publicly under /api/mpesa/callback/* (routes/mpesa.js).

module.exports = router;
