const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const { sendSMS, templates } = require('../integrations/africastalking/notifications');
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;

router.get('/', async (req, res) => {
  try {
    const invoices = await prisma.invoice.findMany({ where: { tenantId: tenantOf(req) }, orderBy: { createdAt: 'desc' } });
    res.json({ success: true, data: invoices });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.post('/', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const b = req.body || {};
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length) return res.status(400).json({ success: false, error: 'At least one item is required' });
    const subtotal = Math.round(items.reduce((s, i) => {
      const amount = i.amount !== undefined ? Number(i.amount) : Number(i.qty || i.quantity || 1) * Number(i.unitPrice || i.price || 0);
      return s + (Number(amount) || 0);
    }, 0) * 100) / 100;
    const vat = b.vat !== undefined ? Number(b.vat) : Math.round(subtotal * 0.16 * 100) / 100;
    const total = Math.round((b.total !== undefined ? Number(b.total) : subtotal + vat) * 100) / 100;
    const invoiceNo = b.invoiceNo || 'INV-' + Date.now().toString().slice(-8);
    const dueDate = b.dueDate ? new Date(b.dueDate) : new Date(Date.now() + 30 * 86400000);
    const amountPaid = Number(b.amountPaid || 0);
    const balance = Math.max(0, Math.round((total - amountPaid) * 100) / 100);
    const invoice = await prisma.invoice.create({
      data: {
        tenantId,
        invoiceNo,
        clientName: b.clientName || 'Client',
        clientEmail: b.clientEmail || null,
        clientPhone: b.clientPhone || null,
        items,
        subtotal,
        vat,
        total,
        amountPaid,
        balance,
        dueDate,
        invoiceDate: b.invoiceDate ? new Date(b.invoiceDate) : new Date(),
        notes: b.notes || null,
        status: b.status || (balance <= 0 ? 'PAID' : amountPaid > 0 ? 'PARTIAL' : 'UNPAID')
      }
    });
    if (b.clientPhone) {
      await sendSMS({
        tenantId,
        to: b.clientPhone,
        message: templates.invoiceDue(b.clientName || 'Client', invoiceNo, total, dueDate.toLocaleDateString('en-KE')),
        module: 'invoice'
      }).catch(() => {});
    }
    res.json({ success: true, data: invoice });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.patch('/:id/mark-paid', async (req, res) => {
  try {
    const existing = await prisma.invoice.findFirst({ where: { id: req.params.id, tenantId: tenantOf(req) } });
    if (!existing) return res.status(404).json({ success: false, error: 'Invoice not found' });
    const invoice = await prisma.invoice.update({
      where: { id: existing.id },
      data: { status: 'PAID', amountPaid: existing.total, balance: 0 }
    });
    res.json({ success: true, data: invoice });
  } catch (err) { res.status(400).json({ success: false, error: err.message }); }
});

module.exports = router;
