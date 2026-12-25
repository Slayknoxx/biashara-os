const express = require('express');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const router = express.Router();

const tenantOf = (req) => req.tenantId || req.tenant?.id;
const COMPLETED = ['COMPLETED', 'completed'];

// ─── CUSTOMERS ────────────────────────────────────────────────────────────────
router.get('/customers', async (req, res) => {
  try {
    const customers = await prisma.customer.findMany({
      where: { tenantId: tenantOf(req), isActive: true },
      orderBy: { name: 'asc' },
      include: { _count: { select: { sales: true, creditSales: true } } }
    });
    res.json({ success: true, data: customers });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/customers', async (req, res) => {
  try {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    const phone = String(b.phone || '').trim();
    if (!name || !phone) return res.status(400).json({ success: false, error: 'Name and phone are required' });
    const creditLimit = b.creditLimit === undefined || b.creditLimit === null || b.creditLimit === '' ? 0 : Number(b.creditLimit);
    if (!Number.isFinite(creditLimit) || creditLimit < 0) {
      return res.status(400).json({ success: false, error: 'Credit limit must be a non-negative number' });
    }
    const customer = await prisma.customer.create({
      data: {
        tenantId: tenantOf(req),
        name,
        phone,
        email: b.email ? String(b.email).trim() : null,
        idNumber: b.idNumber ? String(b.idNumber).trim() : null,
        customerType: b.customerType || 'RETAIL',
        county: b.county || null,
        creditLimit
      }
    });
    res.status(201).json({ success: true, data: customer });
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'Phone already registered' });
    res.status(400).json({ success: false, error: err.message });
  }
});

router.patch('/customers/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.customer.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Customer not found' });
    const b = req.body || {};
    const data = {};
    if (b.name !== undefined) {
      const name = String(b.name || '').trim();
      if (!name) return res.status(400).json({ success: false, error: 'Name is required' });
      data.name = name;
    }
    if (b.phone !== undefined) {
      const phone = String(b.phone || '').trim();
      if (!phone) return res.status(400).json({ success: false, error: 'Phone is required' });
      data.phone = phone;
    }
    if (b.email !== undefined) data.email = b.email ? String(b.email).trim() : null;
    if (b.customerType !== undefined) data.customerType = b.customerType;
    if (b.county !== undefined) data.county = b.county || null;
    if (b.creditLimit !== undefined) {
      const creditLimit = Number(b.creditLimit);
      if (!Number.isFinite(creditLimit) || creditLimit < 0) {
        return res.status(400).json({ success: false, error: 'Credit limit must be a non-negative number' });
      }
      data.creditLimit = creditLimit;
    }
    if (b.isActive !== undefined) data.isActive = !!b.isActive;
    const customer = await prisma.customer.update({ where: { id: existing.id }, data });
    res.json({ success: true, data: customer });
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'Phone already registered' });
    res.status(400).json({ success: false, error: err.message });
  }
});

router.delete('/customers/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.customer.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Customer not found' });
    await prisma.customer.update({ where: { id: existing.id }, data: { isActive: false } });
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// ─── LEADS ────────────────────────────────────────────────────────────────────
router.get('/leads', async (req, res) => {
  try {
    const leads = await prisma.lead.findMany({
      where: { tenantId: tenantOf(req) },
      orderBy: { createdAt: 'desc' }
    });
    res.json({ success: true, data: leads });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/leads', async (req, res) => {
  try {
    const b = req.body || {};
    const title = String(b.title || '').trim();
    if (!title) return res.status(400).json({ success: false, error: 'Title is required' });
    const value = b.value === undefined || b.value === null || b.value === '' ? 0 : Number(b.value);
    if (!Number.isFinite(value) || value < 0) {
      return res.status(400).json({ success: false, error: 'Lead value must be a non-negative number' });
    }
    const lead = await prisma.lead.create({
      data: {
        tenantId: tenantOf(req),
        title,
        description: b.description || null,
        source: b.source || 'DIRECT',
        status: b.status || 'NEW',
        priority: b.priority || 'MEDIUM',
        value
      }
    });
    res.status(201).json({ success: true, data: lead });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.patch('/leads/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.lead.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Lead not found' });
    const b = req.body || {};
    const data = {};
    if (b.title !== undefined) {
      const title = String(b.title || '').trim();
      if (!title) return res.status(400).json({ success: false, error: 'Title is required' });
      data.title = title;
    }
    if (b.description !== undefined) data.description = b.description || null;
    if (b.source !== undefined) data.source = b.source;
    if (b.status !== undefined) data.status = b.status;
    if (b.priority !== undefined) data.priority = b.priority;
    if (b.value !== undefined) {
      const value = Number(b.value);
      if (!Number.isFinite(value) || value < 0) {
        return res.status(400).json({ success: false, error: 'Lead value must be a non-negative number' });
      }
      data.value = value;
    }
    const lead = await prisma.lead.update({ where: { id: existing.id }, data });
    res.json({ success: true, data: lead });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.delete('/leads/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.lead.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Lead not found' });
    await prisma.lead.delete({ where: { id: existing.id } });
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// ─── INVOICES ─────────────────────────────────────────────────────────────────
router.get('/invoices', async (req, res) => {
  try {
    const invoices = await prisma.invoice.findMany({
      where: { tenantId: tenantOf(req) },
      include: { customer: true },
      orderBy: { createdAt: 'desc' }
    });
    const now = new Date();
    const data = invoices.map(i => ({
      ...i,
      invoiceDate: i.invoiceDate || i.createdAt,
      amountPaid: i.amountPaid || 0,
      balance: i.balance !== undefined && i.balance !== null ? i.balance : Math.max(0, (i.total || 0) - (i.amountPaid || 0)),
      status: i.status === 'UNPAID' && i.dueDate && new Date(i.dueDate) < now ? 'OVERDUE' : i.status
    }));
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/invoices', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const b = req.body || {};
    const INVOICE_STATUSES = ['DRAFT', 'UNPAID', 'PARTIAL', 'PAID', 'OVERDUE', 'CANCELLED'];
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length) return res.status(400).json({ success: false, error: 'At least one invoice item is required' });
    for (const item of items) {
      const amount = item.amount !== undefined
        ? Number(item.amount)
        : Number(item.qty || item.quantity || 1) * Number(item.unitPrice || item.price || 0);
      if (!Number.isFinite(amount) || amount < 0) {
        return res.status(400).json({ success: false, error: 'Invoice item has an invalid amount' });
      }
    }
    let customer = null;
    if (b.customerId) {
      customer = await prisma.customer.findFirst({ where: { id: b.customerId, tenantId } });
      if (!customer) return res.status(404).json({ success: false, error: 'Customer not found' });
    }
    const clientName = String(b.clientName || customer?.name || '').trim();
    if (!clientName) return res.status(400).json({ success: false, error: 'Customer or clientName is required' });

    const subtotal = Math.round(items.reduce((s, i) => {
      const amount = i.amount !== undefined ? Number(i.amount) : Number(i.qty || i.quantity || 1) * Number(i.unitPrice || i.price || 0);
      return s + amount;
    }, 0) * 100) / 100;
    const vat = b.vat !== undefined ? Number(b.vat) : Math.round(subtotal * 0.16 * 100) / 100;
    const total = Math.round((b.total !== undefined ? Number(b.total) : subtotal + vat) * 100) / 100;
    if (!Number.isFinite(vat) || vat < 0) return res.status(400).json({ success: false, error: 'VAT must be a non-negative number' });
    if (!Number.isFinite(total) || total < 0) return res.status(400).json({ success: false, error: 'Invoice total must be a non-negative number' });
    const amountPaid = b.amountPaid === undefined || b.amountPaid === null || b.amountPaid === '' ? 0 : Number(b.amountPaid);
    if (!Number.isFinite(amountPaid) || amountPaid < 0) {
      return res.status(400).json({ success: false, error: 'Amount paid must be a non-negative number' });
    }
    if (amountPaid > total + 0.001) {
      return res.status(400).json({ success: false, error: 'Amount paid cannot exceed invoice total' });
    }
    const balance = Math.max(0, Math.round((total - amountPaid) * 100) / 100);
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
    const status = b.status || (balance <= 0 ? 'PAID' : amountPaid > 0 ? 'PARTIAL' : 'UNPAID');
    if (!INVOICE_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, error: 'Invalid invoice status' });
    }

    const invoice = await prisma.invoice.create({
      data: {
        tenantId,
        invoiceNo,
        clientName,
        clientEmail: b.clientEmail || customer?.email || null,
        clientPhone: b.clientPhone || customer?.phone || null,
        customerId: customer?.id || null,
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
      },
      include: { customer: true }
    });
    res.status(201).json({ success: true, data: invoice });
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'Invoice number already exists' });
    res.status(400).json({ success: false, error: err.message });
  }
});

router.patch('/invoices/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.invoice.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Invoice not found' });
    const b = req.body || {};
    const INVOICE_STATUSES = ['DRAFT', 'UNPAID', 'PARTIAL', 'PAID', 'OVERDUE', 'CANCELLED'];
    const data = {};
    if (b.status !== undefined) {
      if (!INVOICE_STATUSES.includes(b.status)) {
        return res.status(400).json({ success: false, error: 'Invalid invoice status' });
      }
      data.status = b.status;
    }
    if (b.amountPaid !== undefined) {
      const amountPaid = Number(b.amountPaid);
      if (!Number.isFinite(amountPaid) || amountPaid < 0) {
        return res.status(400).json({ success: false, error: 'Amount paid must be a non-negative number' });
      }
      if (amountPaid > existing.total + 0.001) {
        return res.status(400).json({ success: false, error: 'Amount paid cannot exceed invoice total' });
      }
      data.amountPaid = Math.round(amountPaid * 100) / 100;
      data.balance = Math.max(0, Math.round((existing.total - amountPaid) * 100) / 100);
      if (b.status === undefined) data.status = data.balance <= 0 ? 'PAID' : data.amountPaid > 0 ? 'PARTIAL' : 'UNPAID';
    }
    if (b.dueDate !== undefined) {
      if (!b.dueDate) return res.status(400).json({ success: false, error: 'Due date is required' });
      const dueDate = new Date(b.dueDate);
      if (Number.isNaN(dueDate.getTime())) return res.status(400).json({ success: false, error: 'Invalid due date' });
      data.dueDate = dueDate;
    }
    if (b.notes !== undefined) data.notes = b.notes || null;
    const invoice = await prisma.invoice.update({ where: { id: existing.id }, data, include: { customer: true } });
    res.json({ success: true, data: invoice });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// ─── SALES ORDERS (mapped from completed sales) ──────────────────────────────
router.get('/orders', async (req, res) => {
  try {
    const sales = await prisma.sale.findMany({
      where: { tenantId: tenantOf(req) },
      include: { items: true, customer: { select: { id: true, name: true, phone: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200
    });
    const STATUS_MAP = { COMPLETED: 'DELIVERED', REFUNDED: 'CANCELLED', VOIDED: 'CANCELLED' };
    const data = sales.map(s => ({
      id: s.id,
      orderNo: s.receiptNo || s.id,
      customer: s.customer || (s.customerName ? { name: s.customerName, phone: s.customerPhone } : { name: 'Walk-in' }),
      items: s.items,
      total: s.total,
      paymentMethod: s.paymentMethod,
      paymentStatus: s.paymentMethod === 'CREDIT' ? 'PENDING' : 'PAID',
      status: STATUS_MAP[s.status] || s.status,
      orderDate: s.createdAt,
      createdAt: s.createdAt
    }));
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── SALES REPORT ─────────────────────────────────────────────────────────────
router.get('/reports/sales', async (req, res) => {
  try {
    const { days = 30 } = req.query;
    const tenantId = tenantOf(req);
    const parsedDays = Number(days);
    const safeDays = Number.isFinite(parsedDays) && parsedDays > 0 ? Math.min(365, Math.round(parsedDays)) : 30;
    const since = new Date(Date.now() - safeDays * 86400000);

    const [daily, byPaymentMethod, topProducts] = await Promise.all([
      prisma.$queryRaw`
        SELECT DATE("createdAt") as date,
               COUNT(*)::int as orders,
               COALESCE(SUM(total), 0)::float as revenue
        FROM "Sale"
        WHERE "tenantId" = ${tenantId}
          AND "createdAt" >= ${since}
          AND status = 'COMPLETED'
        GROUP BY DATE("createdAt")
        ORDER BY date
      `,
      prisma.sale.groupBy({
        by: ['paymentMethod'],
        where: { tenantId, createdAt: { gte: since }, status: { in: COMPLETED } },
        _sum: { total: true },
        _count: true
      }),
      prisma.saleItem.groupBy({
        by: ['productId'],
        where: { sale: { tenantId, createdAt: { gte: since }, status: { in: COMPLETED } } },
        _sum: { subtotal: true, qty: true },
        orderBy: { _sum: { subtotal: 'desc' } },
        take: 10
      })
    ]);

    const productIds = topProducts.map(p => p.productId);
    const productDetails = await prisma.product.findMany({
      where: { id: { in: productIds } },
      select: { id: true, name: true, sku: true }
    });
    const productMap = Object.fromEntries(productDetails.map(p => [p.id, p]));
    const topProductsMapped = topProducts.map(p => ({
      ...(productMap[p.productId] || { id: p.productId, name: 'Unknown product', sku: null }),
      revenue: Number(p._sum.subtotal || 0),
      qty_sold: Number(p._sum.qty || 0)
    }));

    res.json({ success: true, data: { daily, byPaymentMethod, topProducts: topProductsMapped } });
  } catch (err) {
    console.error('CRM reports error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
