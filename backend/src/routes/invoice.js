const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const { sendSMS, templates } = require('../integrations/africastalking/notifications');
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;
const INVOICE_STATUSES = ['DRAFT', 'UNPAID', 'PARTIAL', 'PAID', 'OVERDUE', 'CANCELLED'];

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
    for (const item of items) {
      const amount = item.amount !== undefined
        ? Number(item.amount)
        : Number(item.qty || item.quantity || 1) * Number(item.unitPrice || item.price || 0);
      if (!Number.isFinite(amount) || amount < 0) {
        return res.status(400).json({ success: false, error: 'Invoice item has an invalid amount' });
      }
    }
    const subtotal = Math.round(items.reduce((s, i) => {
      const amount = i.amount !== undefined ? Number(i.amount) : Number(i.qty || i.quantity || 1) * Number(i.unitPrice || i.price || 0);
      return s + amount;
    }, 0) * 100) / 100;
    const vat = b.vat !== undefined ? Number(b.vat) : Math.round(subtotal * 0.16 * 100) / 100;
    const total = Math.round((b.total !== undefined ? Number(b.total) : subtotal + vat) * 100) / 100;
    if (!Number.isFinite(vat) || vat < 0) return res.status(400).json({ success: false, error: 'VAT must be a non-negative number' });
    if (!Number.isFinite(total) || total < 0) return res.status(400).json({ success: false, error: 'Invoice total must be a non-negative number' });
    const invoiceNo = String(b.invoiceNo || '').trim() || 'INV-' + Date.now().toString().slice(-8);
    let dueDate = new Date(Date.now() + 30 * 86400000);
    if (b.dueDate) {
      dueDate = new Date(b.dueDate);
      if (Number.isNaN(dueDate.getTime())) return res.status(400).json({ success: false, error: 'Invalid due date' });
    }
    let invoiceDate = new Date();
    if (b.invoiceDate) {
      invoiceDate = new Date(b.invoiceDate);
      if (Number.isNaN(invoiceDate.getTime())) return res.status(400).json({ success: false, error: 'Invalid invoice date' });
    }
    const amountPaid = b.amountPaid === undefined || b.amountPaid === null || b.amountPaid === '' ? 0 : Number(b.amountPaid);
    if (!Number.isFinite(amountPaid) || amountPaid < 0) {
      return res.status(400).json({ success: false, error: 'Amount paid must be a non-negative number' });
    }
    if (amountPaid > total + 0.001) {
      return res.status(400).json({ success: false, error: 'Amount paid cannot exceed invoice total' });
    }
    const balance = Math.max(0, Math.round((total - amountPaid) * 100) / 100);
    const status = b.status || (balance <= 0 ? 'PAID' : amountPaid > 0 ? 'PARTIAL' : 'UNPAID');
    if (!INVOICE_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, error: 'Invalid invoice status' });
    }
    const invoice = await prisma.invoice.create({
      data: {
        tenantId,
        invoiceNo,
        clientName: String(b.clientName || '').trim() || 'Client',
        clientEmail: b.clientEmail || null,
        clientPhone: b.clientPhone || null,
        items,
        subtotal,
        vat,
        total,
        amountPaid,
        balance,
        dueDate,
        invoiceDate,
        notes: b.notes || null,
        status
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
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'Invoice number already exists' });
    res.status(500).json({ success: false, error: err.message });
  }
});

router.patch('/:id/mark-paid', async (req, res) => {
  try {
    const existing = await prisma.invoice.findFirst({ where: { id: req.params.id, tenantId: tenantOf(req) } });
    if (!existing) return res.status(404).json({ success: false, error: 'Invoice not found' });
    if (existing.status === 'CANCELLED') {
      return res.status(400).json({ success: false, error: 'Cancelled invoices cannot be marked paid' });
    }
    const invoice = await prisma.invoice.update({
      where: { id: existing.id },
      data: { status: 'PAID', amountPaid: existing.total, balance: 0 }
    });
    res.json({ success: true, data: invoice });
  } catch (err) { res.status(400).json({ success: false, error: err.message }); }
});

module.exports = router;
