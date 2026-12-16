const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;
const COMPLETED = ['COMPLETED', 'completed'];

// ─── CHART OF ACCOUNTS ───────────────────────────────────────────────────────
router.get('/accounts', async (req, res) => {
  try {
    const accounts = await prisma.account.findMany({ where: { tenantId: tenantOf(req), isActive: true }, orderBy: { code: 'asc' } });
    res.json({ success: true, data: accounts });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/accounts', async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.code || !b.name || !b.type) return res.status(400).json({ success: false, error: 'code, name and type are required' });
    const a = await prisma.account.create({
      data: {
        tenantId: tenantOf(req),
        code: String(b.code),
        name: b.name,
        type: b.type,
        description: b.description || null,
        balance: Number(b.balance || 0),
        isActive: true
      }
    });
    res.json({ success: true, data: a });
  } catch (e) {
    if (e.code === 'P2002') return res.status(400).json({ success: false, error: 'Account code already exists' });
    res.status(400).json({ success: false, error: e.message });
  }
});

// ─── EXPENSES ─────────────────────────────────────────────────────────────────
router.get('/expenses', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { from, to, category, page = 1, limit = 50 } = req.query;
    const where = { tenantId };
    if (category) where.category = category;
    if (from || to) {
      where.createdAt = {};
      if (from) where.createdAt.gte = new Date(from);
      if (to) where.createdAt.lte = /^\d{4}-\d{2}-\d{2}$/.test(String(to)) ? new Date(`${to}T23:59:59.999`) : new Date(to);
    }
    const take = parseInt(limit) || 50;
    const currentPage = parseInt(page) || 1;
    const [expenses, total, summaryRaw] = await Promise.all([
      prisma.expense.findMany({ where, orderBy: { createdAt: 'desc' }, take, skip: (currentPage - 1) * take }),
      prisma.expense.count({ where }),
      prisma.expense.groupBy({
        by: ['category'],
        where: { tenantId },
        _sum: { amount: true },
        _count: { _all: true },
        orderBy: { _sum: { amount: 'desc' } }
      })
    ]);
    const summary = summaryRaw.map(s => ({
      category: s.category,
      _sum: { amount: s._sum?.amount || 0 },
      _count: s._count?._all ?? 0
    }));
    res.json({ success: true, data: expenses, total, summary });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/expenses', async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.category || !b.description || b.amount === undefined) {
      return res.status(400).json({ success: false, error: 'category, description and amount are required' });
    }
    const exp = await prisma.expense.create({
      data: {
        tenantId: tenantOf(req),
        category: b.category,
        description: b.description,
        amount: Number(b.amount),
        paymentMode: b.paymentMode || 'CASH',
        vendor: b.vendor || null,
        receiptUrl: b.receiptUrl || null,
        isRecurring: !!b.isRecurring,
        recurringDay: b.recurringDay !== undefined && b.recurringDay !== null && b.recurringDay !== '' ? Number(b.recurringDay) : null
      }
    });
    res.json({ success: true, data: exp });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

router.patch('/expenses/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.expense.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Expense not found' });
    const b = req.body || {};
    const data = {};
    if (b.category !== undefined) data.category = b.category;
    if (b.description !== undefined) data.description = b.description;
    if (b.amount !== undefined) data.amount = Number(b.amount);
    if (b.paymentMode !== undefined) data.paymentMode = b.paymentMode;
    if (b.vendor !== undefined) data.vendor = b.vendor || null;
    if (b.receiptUrl !== undefined) data.receiptUrl = b.receiptUrl || null;
    if (b.isRecurring !== undefined) data.isRecurring = !!b.isRecurring;
    if (b.recurringDay !== undefined) data.recurringDay = b.recurringDay === null || b.recurringDay === '' ? null : Number(b.recurringDay);
    const e = await prisma.expense.update({ where: { id: existing.id }, data });
    res.json({ success: true, data: e });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

router.delete('/expenses/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.expense.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Expense not found' });
    await prisma.expense.delete({ where: { id: existing.id } });
    res.json({ success: true });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

// ─── P&L REPORT ───────────────────────────────────────────────────────────────
router.get('/reports/pnl', async (req, res) => {
  try {
    const { month, year } = req.query;
    const m = parseInt(month) - 1, y = parseInt(year);
    const start = new Date(y, m, 1), end = new Date(y, m + 1, 0, 23, 59, 59);
    const tenantId = tenantOf(req);
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    const [sales, expensesRaw, payroll, rentPayments, feePayments] = await Promise.all([
      prisma.sale.aggregate({ where: { tenantId, createdAt: { gte: start, lte: end }, status: { in: COMPLETED } }, _sum: { total: true, vatAmount: true }, _count: true }),
      prisma.expense.groupBy({ by: ['category'], where: { tenantId, createdAt: { gte: start, lte: end } }, _sum: { amount: true }, _count: { _all: true } }),
      prisma.payroll.findFirst({ where: { tenantId, month: parseInt(month), year: parseInt(year) } }),
      prisma.rentPayment.aggregate({ where: { paidAt: { gte: start, lte: end }, lease: { unit: { property: { tenantId } } } }, _sum: { amount: true }, _count: true }).catch(() => ({ _sum: { amount: 0 }, _count: 0 })),
      prisma.feePayment.aggregate({ where: { paidAt: { gte: start, lte: end }, student: { tenantId } }, _sum: { amount: true }, _count: true }).catch(() => ({ _sum: { amount: 0 }, _count: 0 })),
    ]);

    const revenue = {
      retail: sales._sum.total || 0,
      vat: sales._sum.vatAmount || 0,
      rent: rentPayments._sum.amount || 0,
      fees: feePayments._sum.amount || 0,
    };
    revenue.total = revenue.retail + revenue.rent + revenue.fees;
    revenue.netRevenue = revenue.retail - revenue.vat + revenue.rent + revenue.fees;

    const expBreakdown = {};
    let totalOpex = 0;
    for (const e of expensesRaw) {
      const amount = e._sum.amount || 0;
      expBreakdown[e.category] = amount;
      totalOpex += amount;
    }
    const payrollCost = payroll?.totalNet || 0;
    const totalCosts = totalOpex + payrollCost;
    const grossProfit = revenue.netRevenue;
    const netProfit = grossProfit - totalCosts;

    res.json({
      success: true, data: {
        period: MONTHS[m] + ' ' + y,
        revenue, expenses: { breakdown: expBreakdown, operations: totalOpex, payroll: payrollCost, total: totalCosts },
        grossProfit, netProfit,
        grossMargin: revenue.netRevenue > 0 ? parseFloat((grossProfit / revenue.netRevenue * 100).toFixed(1)) : 0,
        netMargin: revenue.netRevenue > 0 ? parseFloat((netProfit / revenue.netRevenue * 100).toFixed(1)) : 0,
        transactions: { sales: sales._count || 0, rent: rentPayments._count || 0, fees: feePayments._count || 0 }
      }
    });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// ─── VAT RETURN (KRA) ─────────────────────────────────────────────────────────
router.get('/reports/vat', async (req, res) => {
  try {
    const { month, year } = req.query;
    const m = parseInt(month) - 1, y = parseInt(year);
    const start = new Date(y, m, 1), end = new Date(y, m + 1, 0, 23, 59, 59);
    const tenantId = tenantOf(req);
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    const saleWhere = { sale: { tenantId, createdAt: { gte: start, lte: end }, status: { in: COMPLETED } } };
    const [sales16, sales0, purchases] = await Promise.all([
      prisma.saleItem.aggregate({ where: { ...saleWhere, vatRate: { gt: 0 } }, _sum: { subtotal: true, qty: true } }),
      prisma.saleItem.aggregate({ where: { ...saleWhere, vatRate: 0 }, _sum: { subtotal: true } }),
      prisma.purchaseOrder.aggregate({ where: { tenantId, createdAt: { gte: start, lte: end }, status: { not: 'CANCELLED' } }, _sum: { taxAmount: true, subtotal: true } }).catch(() => ({ _sum: { taxAmount: 0, subtotal: 0 } }))
    ]);

    const taxableSales = sales16._sum.subtotal || 0;
    const outputVat = parseFloat((taxableSales * 16 / 116).toFixed(2));
    const exemptSales = sales0._sum.subtotal || 0;
    const inputVat = purchases._sum.taxAmount || 0;
    const vatPayable = Math.max(0, outputVat - inputVat);
    const vatRefund = inputVat > outputVat ? inputVat - outputVat : 0;

    res.json({
      success: true, data: {
        period: MONTHS[m] + ' ' + y,
        taxableSales, outputVat, exemptSales,
        purchases: { subtotal: purchases._sum.subtotal || 0, inputVat },
        vatPayable, vatRefund,
        filingDeadline: new Date(y, m + 2, 20).toISOString().split('T')[0],
        kraNote: 'File VAT return on iTax by 20th ' + MONTHS[(m + 1) % 12]
      }
    });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// ─── BALANCE SHEET (simplified) ───────────────────────────────────────────────
router.get('/reports/balance-sheet', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const accounts = await prisma.account.findMany({ where: { tenantId, isActive: true }, orderBy: { code: 'asc' } });

    const group = (type) => accounts.filter(a => a.type === type).reduce((s, a) => s + (a.balance || 0), 0);
    const assets = group('ASSET');
    const liabilities = group('LIABILITY');
    const equity = group('EQUITY');
    const revenue = group('REVENUE');
    const expenses_ = group('EXPENSE') + group('COST_OF_GOODS');

    res.json({
      success: true, data: {
        assets: { total: assets, accounts: accounts.filter(a => a.type === 'ASSET') },
        liabilities: { total: liabilities, accounts: accounts.filter(a => a.type === 'LIABILITY') },
        equity: { total: equity + revenue - expenses_, retainedEarnings: revenue - expenses_ },
        isBalanced: Math.abs(assets - (liabilities + equity + revenue - expenses_)) < 1
      }
    });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// ─── TAXES ────────────────────────────────────────────────────────────────────
router.get('/taxes', async (req, res) => {
  try {
    const taxes = await prisma.tax.findMany({ where: { tenantId: tenantOf(req), isActive: true } });
    res.json({ success: true, data: taxes });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/taxes', async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.name || b.rate === undefined) return res.status(400).json({ success: false, error: 'name and rate are required' });
    const tax = await prisma.tax.create({
      data: { tenantId: tenantOf(req), name: b.name, rate: Number(b.rate), type: b.type || null, isActive: true }
    });
    res.json({ success: true, data: tax });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

module.exports = router;
