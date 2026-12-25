const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const { stkPush } = require('../integrations/mpesa/mpesa');
const { sendSMS } = require('../integrations/africastalking/notifications');
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;
const cleanText = (v) => (typeof v === 'string' ? v.trim() : v);
const toFinite = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// POS cashiers may only list customers for attaching to a sale.
router.use((req, res, next) => {
  if (req.user?.role !== 'CASHIER') return next();
  if (req.method === 'GET' && req.path === '/') return next();
  return res.status(403).json({ success: false, error: 'POS users can only access Point of Sale' });
});

// GET all customers
router.get('/', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { search } = req.query;
    const where = { tenantId, isActive: true };
    if (search) where.name = { contains: String(search), mode: 'insensitive' };
    const customers = await prisma.customer.findMany({ where, orderBy: { name: 'asc' },
      include: { _count: { select: { creditSales: true } } } });
    res.json({ success: true, data: customers });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to load customers' });
  }
});

// POST create customer
router.post('/', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const b = req.body || {};
    const name = cleanText(b.name || '');
    const phone = cleanText(b.phone || '');
    if (!name) return res.status(400).json({ success: false, error: 'Customer name is required' });
    if (!phone) return res.status(400).json({ success: false, error: 'Phone number is required' });
    const creditLimit = toFinite(b.creditLimit ?? 0);
    if (creditLimit === null || creditLimit < 0) {
      return res.status(400).json({ success: false, error: 'Credit limit must be a non-negative number' });
    }
    const data = {
      tenantId,
      name,
      phone,
      email: cleanText(b.email || '') || null,
      idNumber: cleanText(b.idNumber || '') || null,
      customerType: cleanText(b.customerType || '') || 'RETAIL',
      county: cleanText(b.county || '') || null,
      creditLimit
    };
    const c = await prisma.customer.create({ data });
    res.json({ success: true, data: c });
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'Phone already registered' });
    res.status(400).json({ success: false, error: err.message });
  }
});

// GET customer statement
router.get('/:id/statement', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const customer = await prisma.customer.findFirst({
      where: { id: req.params.id, tenantId },
      include: {
        creditSales: {
          include: { payments: true },
          orderBy: { createdAt: 'desc' }
        }
      }
    });
    if (!customer) return res.status(404).json({ success: false, error: 'Customer not found' });
    const totalOwed = customer.creditSales.filter(c => c.status !== 'PAID').reduce((s, c) => s + c.balance, 0);
    res.json({ success: true, data: { customer, totalOwed } });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to load customer statement' });
  }
});

// ── CREDIT SALES (Mkopo) ──────────────────────────────────────────────────────

// GET all credit sales
router.get('/credit/all', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { status } = req.query;
    const where = { tenantId };
    if (status) where.status = status;
    const credits = await prisma.creditSale.findMany({
      where, include: { customer: true, payments: true },
      orderBy: { createdAt: 'desc' }
    });
    const totalOutstanding = credits.filter(c => c.status !== 'PAID').reduce((s, c) => s + c.balance, 0);
    res.json({ success: true, data: credits, totalOutstanding });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to load credit sales' });
  }
});

// POST create credit sale
router.post('/credit', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const b = req.body || {};
    const { customerId, dueDate, notes, saleId } = b;
    const amount = toFinite(b.amount);
    if (!customerId) return res.status(400).json({ success: false, error: 'Customer is required' });
    if (amount === null || amount <= 0) {
      return res.status(400).json({ success: false, error: 'Amount must be greater than 0' });
    }
    let parsedDueDate = null;
    if (dueDate) {
      parsedDueDate = new Date(dueDate);
      if (Number.isNaN(parsedDueDate.getTime())) {
        return res.status(400).json({ success: false, error: 'Invalid due date' });
      }
    }
    const customer = await prisma.customer.findFirst({ where: { id: customerId, tenantId } });
    if (!customer) return res.status(404).json({ success: false, error: 'Customer not found' });
    if (customer.creditLimit > 0 && customer.creditBalance + amount > customer.creditLimit) {
      return res.status(400).json({ success: false, error: `Credit limit exceeded. Available: KES ${Math.max(0, customer.creditLimit - customer.creditBalance).toLocaleString()}` });
    }
    const credit = await prisma.$transaction(async (tx) => {
      const c = await tx.creditSale.create({
        data: { tenantId, customerId, saleId: saleId || null, amount, balance: amount, dueDate: parsedDueDate, notes: cleanText(notes) || null }
      });
      await tx.customer.update({ where: { id: customerId }, data: { creditBalance: { increment: amount } } });
      return c;
    });
    // SMS notification
    await sendSMS({ tenantId, to: customer.phone,
      message: `Dear ${customer.name}, mkopo wa KES ${amount.toLocaleString()} umerekodiwa. Lipa kabla ya ${parsedDueDate ? parsedDueDate.toLocaleDateString('en-KE') : 'haraka iwezekanavyo'}. BiasharaOS`,
      module: 'credit' }).catch(() => {});
    res.json({ success: true, data: credit });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// POST record credit payment
router.post('/credit/:id/pay', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const b = req.body || {};
    const paid = toFinite(b.amount);
    const mpesaRef = cleanText(b.mpesaRef || '') || null;
    if (paid === null || paid <= 0) {
      return res.status(400).json({ success: false, error: 'Payment amount must be greater than 0' });
    }
    const credit = await prisma.creditSale.findFirst({ where: { id: req.params.id, tenantId }, include: { customer: true } });
    if (!credit) return res.status(404).json({ success: false, error: 'Credit sale not found' });
    if (credit.status === 'WRITTEN_OFF') {
      return res.status(400).json({ success: false, error: 'This credit sale was written off' });
    }
    if (credit.status === 'PAID' || credit.balance <= 0) {
      return res.status(400).json({ success: false, error: 'Credit sale is already fully paid' });
    }

    const result = await prisma.$transaction(async (tx) => {
      const fresh = await tx.creditSale.findFirst({ where: { id: credit.id, tenantId }, include: { customer: true } });
      if (!fresh) {
        const err = new Error('Credit sale not found');
        err.status = 404;
        throw err;
      }
      if (fresh.status === 'PAID' || fresh.balance <= 0) {
        const err = new Error('Credit sale is already fully paid');
        err.status = 400;
        throw err;
      }
      if (paid > fresh.balance + 0.001) {
        const err = new Error(`Payment exceeds outstanding balance of KES ${fresh.balance.toLocaleString()}`);
        err.status = 400;
        throw err;
      }
      const newBalance = Math.max(0, Math.round((fresh.balance - paid) * 100) / 100);
      const newAmountPaid = Math.round((fresh.amountPaid + paid) * 100) / 100;
      const status = newBalance === 0 ? 'PAID' : newAmountPaid > 0 ? 'PARTIAL' : 'PENDING';
      const updatedCredit = await tx.creditSale.update({
        where: { id: fresh.id },
        data: { amountPaid: newAmountPaid, balance: newBalance, status }
      });
      await tx.creditPayment.create({ data: { creditSaleId: fresh.id, amount: paid, mpesaRef } });
      await tx.customer.update({
        where: { id: fresh.customerId },
        data: { creditBalance: Math.max(0, Math.round(((fresh.customer?.creditBalance || 0) - paid) * 100) / 100) }
      });
      return { updatedCredit, balance: newBalance, customer: fresh.customer };
    });

    if (result.customer?.phone) {
      await sendSMS({ tenantId, to: result.customer.phone,
        message: `Dear ${result.customer.name}, malipo ya KES ${paid.toLocaleString()} yamepokelewa. Mkopo uliobaki: KES ${result.balance.toLocaleString()}. Asante! BiasharaOS`,
        module: 'credit' }).catch(() => {});
    }
    res.json({ success: true, data: result.updatedCredit });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// POST STK push for credit payment
router.post('/credit/:id/stk', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    if (!req.tenant?.mpesaShortcode || !req.tenant?.mpesaPasskey) {
      return res.status(400).json({ success: false, error: 'M-Pesa not configured' });
    }
    const credit = await prisma.creditSale.findFirst({ where: { id: req.params.id, tenantId }, include: { customer: true } });
    if (!credit) return res.status(404).json({ success: false, error: 'Credit sale not found' });
    if (credit.status === 'WRITTEN_OFF') {
      return res.status(400).json({ success: false, error: 'This credit sale was written off' });
    }
    if (credit.status === 'PAID' || credit.balance <= 0) {
      return res.status(400).json({ success: false, error: 'Credit sale is already fully paid' });
    }
    if (!credit.customer?.phone) {
      return res.status(400).json({ success: false, error: 'Customer has no phone number' });
    }
    const result = await stkPush({
      phone: credit.customer.phone,
      amount: credit.balance,
      accountRef: 'MKOPO-' + String(credit.customer.name || '').slice(0, 8).toUpperCase().replace(/ /g, ''),
      description: 'Credit Payment',
      shortcode: req.tenant.mpesaShortcode,
      passkey: req.tenant.mpesaPasskey
    });
    res.json({ success: result.success, data: result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message || 'Failed to initiate M-Pesa payment' });
  }
});

// GET credit summary
router.get('/credit/summary', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const now = new Date();
    const [total, overdue, thisMonth] = await Promise.all([
      prisma.creditSale.aggregate({ where: { tenantId, status: { in: ['PENDING','PARTIAL','OVERDUE'] } }, _sum: { balance: true }, _count: true }),
      prisma.creditSale.aggregate({ where: { tenantId, status: { in: ['PENDING','PARTIAL'] }, dueDate: { lt: now } }, _sum: { balance: true }, _count: true }),
      prisma.creditPayment.aggregate({ where: { creditSale: { tenantId }, paidAt: { gte: new Date(now.getFullYear(), now.getMonth(), 1) } }, _sum: { amount: true } })
    ]);
    res.json({ success: true, data: { totalOutstanding: total._sum.balance || 0, totalDebtors: total._count, overdueAmount: overdue._sum.balance || 0, overdueCount: overdue._count, collectedThisMonth: thisMonth._sum.amount || 0 } });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to load credit summary' });
  }
});


router.get('/reports/sales', async (req, res) => {
  try {
    const { days = 30 } = req.query;
    const tenantId = tenantOf(req);
    const parsedDays = Number(days);
    const safeDays = Number.isFinite(parsedDays) && parsedDays > 0 ? Math.min(365, Math.round(parsedDays)) : 30;
    const since = new Date(Date.now() - safeDays * 86400000);

    const [daily, topProducts, byPaymentMethod] = await Promise.all([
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
      prisma.$queryRaw`
        SELECT p.name, p.sku,
               COALESCE(SUM(si.qty), 0)::int as qty_sold,
               COALESCE(SUM(si.subtotal), 0)::float as revenue
        FROM "SaleItem" si
        JOIN "Product" p ON p.id = si."productId"
        JOIN "Sale" s ON s.id = si."saleId"
        WHERE s."tenantId" = ${tenantId}
          AND s."createdAt" >= ${since}
          AND s.status = 'COMPLETED'
        GROUP BY p.id, p.name, p.sku
        ORDER BY revenue DESC
        LIMIT 10
      `,
      prisma.sale.groupBy({
        by: ['paymentMethod'],
        where: { tenantId, createdAt: { gte: since }, status: 'COMPLETED' },
        _sum: { total: true },
        _count: true
      })
    ]);

    res.json({ success: true, data: { daily, topProducts, byPaymentMethod } });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

module.exports = router;
