const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;
const COMPLETED = ['COMPLETED', 'completed'];
const cleanText = (v) => (typeof v === 'string' ? v.trim() : v);

function parsePeriod(month, year) {
  const m = parseInt(month, 10);
  const y = parseInt(year, 10);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y) || y < 2000 || y > 2100) return null;
  return { m, y, start: new Date(y, m - 1, 1), end: new Date(y, m, 0, 23, 59, 59, 999) };
}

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
    if (!cleanText(b.code) || !cleanText(b.name) || !cleanText(b.type)) return res.status(400).json({ success: false, error: 'code, name and type are required' });
    const balance = b.balance === undefined || b.balance === null || b.balance === '' ? 0 : Number(b.balance);
    if (!Number.isFinite(balance)) {
      return res.status(400).json({ success: false, error: 'Balance must be a valid number' });
    }
    const a = await prisma.account.create({
      data: {
        tenantId: tenantOf(req),
        code: cleanText(String(b.code)),
        name: cleanText(b.name),
        type: cleanText(b.type),
        description: cleanText(b.description || '') || null,
        balance,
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
      if (from) {
        const fromDate = new Date(from);
        if (Number.isNaN(fromDate.getTime())) return res.status(400).json({ success: false, error: 'Invalid from date' });
        where.createdAt.gte = fromDate;
      }
      if (to) {
        const toDate = /^\d{4}-\d{2}-\d{2}$/.test(String(to)) ? new Date(`${to}T23:59:59.999`) : new Date(to);
        if (Number.isNaN(toDate.getTime())) return res.status(400).json({ success: false, error: 'Invalid to date' });
        where.createdAt.lte = toDate;
      }
    }
    const take = Math.min(500, Math.max(1, parseInt(limit) || 50));
    const currentPage = Math.max(1, parseInt(page) || 1);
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
    if (!cleanText(b.category) || !cleanText(b.description) || b.amount === undefined || b.amount === null || b.amount === '') {
      return res.status(400).json({ success: false, error: 'category, description and amount are required' });
    }
    const amount = Number(b.amount);
    if (!Number.isFinite(amount) || amount < 0) {
      return res.status(400).json({ success: false, error: 'Amount must be a non-negative number' });
    }
    let recurringDay = null;
    if (b.recurringDay !== undefined && b.recurringDay !== null && b.recurringDay !== '') {
      recurringDay = Number(b.recurringDay);
      if (!Number.isInteger(recurringDay) || recurringDay < 1 || recurringDay > 31) {
        return res.status(400).json({ success: false, error: 'Recurring day must be between 1 and 31' });
      }
    }
    const exp = await prisma.expense.create({
      data: {
        tenantId: tenantOf(req),
        category: cleanText(b.category),
        description: cleanText(b.description),
        amount,
        paymentMode: cleanText(b.paymentMode || '') || 'CASH',
        vendor: cleanText(b.vendor || '') || null,
        receiptUrl: cleanText(b.receiptUrl || '') || null,
        isRecurring: !!b.isRecurring,
        recurringDay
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
    if (b.category !== undefined) {
      if (!cleanText(b.category)) return res.status(400).json({ success: false, error: 'Category is required' });
      data.category = cleanText(b.category);
    }
    if (b.description !== undefined) {
      if (!cleanText(b.description)) return res.status(400).json({ success: false, error: 'Description is required' });
      data.description = cleanText(b.description);
    }
    if (b.amount !== undefined) {
      const amount = Number(b.amount);
      if (!Number.isFinite(amount) || amount < 0) {
        return res.status(400).json({ success: false, error: 'Amount must be a non-negative number' });
      }
      data.amount = amount;
    }
    if (b.paymentMode !== undefined) data.paymentMode = cleanText(b.paymentMode) || 'CASH';
    if (b.vendor !== undefined) data.vendor = cleanText(b.vendor || '') || null;
    if (b.receiptUrl !== undefined) data.receiptUrl = cleanText(b.receiptUrl || '') || null;
    if (b.isRecurring !== undefined) data.isRecurring = !!b.isRecurring;
    if (b.recurringDay !== undefined) {
      if (b.recurringDay === null || b.recurringDay === '') {
        data.recurringDay = null;
      } else {
        const day = Number(b.recurringDay);
        if (!Number.isInteger(day) || day < 1 || day > 31) {
          return res.status(400).json({ success: false, error: 'Recurring day must be between 1 and 31' });
        }
        data.recurringDay = day;
      }
    }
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
    const period = parsePeriod(month, year);
    if (!period) return res.status(400).json({ success: false, error: 'Valid month (1-12) and year are required' });
    const { m, y, start, end } = period;
    const tenantId = tenantOf(req);
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    const [sales, expensesRaw, payroll, rentPayments] = await Promise.all([
      prisma.sale.aggregate({ where: { tenantId, createdAt: { gte: start, lte: end }, status: { in: COMPLETED } }, _sum: { total: true, vatAmount: true }, _count: true }),
      prisma.expense.groupBy({ by: ['category'], where: { tenantId, createdAt: { gte: start, lte: end } }, _sum: { amount: true }, _count: { _all: true } }),
      prisma.payroll.findFirst({ where: { tenantId, month: m, year: y } }),
      prisma.rentPayment.aggregate({ where: { paidAt: { gte: start, lte: end }, lease: { unit: { property: { tenantId } } } }, _sum: { amount: true }, _count: true }).catch(() => ({ _sum: { amount: 0 }, _count: 0 })),
    ]);

    const revenue = {
      retail: sales._sum.total || 0,
      vat: sales._sum.vatAmount || 0,
      rent: rentPayments._sum.amount || 0,
      fees: 0,
    };
    revenue.total = revenue.retail + revenue.rent;
    revenue.netRevenue = revenue.retail - revenue.vat + revenue.rent;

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
        period: MONTHS[m - 1] + ' ' + y,
        revenue, expenses: { breakdown: expBreakdown, operations: totalOpex, payroll: payrollCost, total: totalCosts },
        grossProfit, netProfit,
        grossMargin: revenue.netRevenue > 0 ? parseFloat((grossProfit / revenue.netRevenue * 100).toFixed(1)) : 0,
        netMargin: revenue.netRevenue > 0 ? parseFloat((netProfit / revenue.netRevenue * 100).toFixed(1)) : 0,
        transactions: { sales: sales._count || 0, rent: rentPayments._count || 0, fees: 0 }
      }
    });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// ─── VAT RETURN (KRA) ─────────────────────────────────────────────────────────
router.get('/reports/vat', async (req, res) => {
  try {
    const { month, year } = req.query;
    const period = parsePeriod(month, year);
    if (!period) return res.status(400).json({ success: false, error: 'Valid month (1-12) and year are required' });
    const { m, y, start, end } = period;
    const tenantId = tenantOf(req);
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    const saleWhere = { sale: { tenantId, createdAt: { gte: start, lte: end }, status: { in: COMPLETED } } };
    const [vatGroups, purchases] = await Promise.all([
      prisma.saleItem.groupBy({
        by: ['vatRate'],
        where: saleWhere,
        _sum: { subtotal: true, qty: true }
      }),
      prisma.purchaseOrder.aggregate({ where: { tenantId, createdAt: { gte: start, lte: end }, status: { not: 'CANCELLED' } }, _sum: { taxAmount: true, subtotal: true } }).catch(() => ({ _sum: { taxAmount: 0, subtotal: 0 } }))
    ]);

    let taxableSalesRaw = 0;
    let exemptSales = 0;
    let outputVatRaw = 0;
    for (const g of vatGroups) {
      const subtotal = g._sum.subtotal || 0;
      const rate = Number(g.vatRate) || 0;
      if (rate > 0) {
        taxableSalesRaw += subtotal;
        outputVatRaw += subtotal * rate / (100 + rate);
      } else {
        exemptSales += subtotal;
      }
    }
    const taxableSales = parseFloat(taxableSalesRaw.toFixed(2));
    const outputVat = parseFloat(outputVatRaw.toFixed(2));
    const inputVat = purchases._sum.taxAmount || 0;
    const vatPayable = Math.max(0, parseFloat((outputVat - inputVat).toFixed(2)));
    const vatRefund = inputVat > outputVat ? parseFloat((inputVat - outputVat).toFixed(2)) : 0;

    res.json({
      success: true, data: {
        period: MONTHS[m - 1] + ' ' + y,
        taxableSales, outputVat, exemptSales,
        purchases: { subtotal: purchases._sum.subtotal || 0, inputVat },
        vatPayable, vatRefund,
        filingDeadline: new Date(y, m, 20).toISOString().split('T')[0],
        kraNote: 'File VAT return on iTax by 20th ' + MONTHS[m % 12]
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
    if (!cleanText(b.name) || b.rate === undefined || b.rate === null || b.rate === '') return res.status(400).json({ success: false, error: 'name and rate are required' });
    const rate = Number(b.rate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      return res.status(400).json({ success: false, error: 'Tax rate must be between 0 and 100' });
    }
    const tax = await prisma.tax.create({
      data: { tenantId: tenantOf(req), name: cleanText(b.name), rate, type: cleanText(b.type || '') || null, isActive: true }
    });
    res.json({ success: true, data: tax });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

module.exports = router;
