const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;
const cleanText = (v) => (typeof v === 'string' ? v.trim() : v);
const EXPENSE_CATEGORIES = ['Rent','Salaries','Utilities','Transport','Stock Purchase','Marketing','Equipment','Repairs','Insurance','Taxes','Entertainment','Miscellaneous'];

function parsePeriod(month, year) {
  const m = parseInt(month, 10);
  const y = parseInt(year, 10);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y) || y < 2000 || y > 2100) return null;
  const start = new Date(y, m - 1, 1);
  const end = new Date(y, m, 0, 23, 59, 59, 999);
  return { m, y, start, end };
}

router.get('/categories', (req, res) => res.json({ success: true, data: EXPENSE_CATEGORIES }));

router.get('/', async (req, res) => {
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
    const now = new Date();
    const [expenses, total, summary] = await Promise.all([
      prisma.expense.findMany({ where, orderBy: { createdAt: 'desc' }, take, skip: (currentPage - 1) * take }),
      prisma.expense.count({ where }),
      prisma.expense.groupBy({
        by: ['category'],
        where: { tenantId, createdAt: { gte: new Date(now.getFullYear(), now.getMonth(), 1) } },
        _sum: { amount: true },
        orderBy: { _sum: { amount: 'desc' } }
      })
    ]);
    res.json({ success: true, data: expenses, total, categorySummary: summary });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to load expenses' });
  }
});

router.post('/', async (req, res) => {
  try {
    const b = req.body || {};
    const category = cleanText(b.category || '');
    const description = cleanText(b.description || '');
    const amount = Number(b.amount);
    if (!category || !description || b.amount === undefined) {
      return res.status(400).json({ success: false, error: 'category, description and amount are required' });
    }
    if (!Number.isFinite(amount) || amount < 0) {
      return res.status(400).json({ success: false, error: 'Amount must be a non-negative number' });
    }
    const recurringDay = b.recurringDay !== undefined && b.recurringDay !== null && b.recurringDay !== '' ? Number(b.recurringDay) : null;
    if (recurringDay !== null && (!Number.isInteger(recurringDay) || recurringDay < 1 || recurringDay > 31)) {
      return res.status(400).json({ success: false, error: 'Recurring day must be between 1 and 31' });
    }
    const exp = await prisma.expense.create({
      data: {
        tenantId: tenantOf(req),
        category,
        description,
        amount,
        paymentMode: cleanText(b.paymentMode || '') || 'CASH',
        vendor: cleanText(b.vendor || '') || null,
        receiptUrl: cleanText(b.receiptUrl || '') || null,
        isRecurring: !!b.isRecurring,
        recurringDay
      }
    });
    res.json({ success: true, data: exp });
  } catch (err) { res.status(400).json({ success: false, error: err.message }); }
});

router.delete('/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.expense.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Expense not found' });
    await prisma.expense.delete({ where: { id: existing.id } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to delete expense' });
  }
});

// Monthly P&L
router.get('/reports/pnl', async (req, res) => {
  try {
    const { month, year } = req.query;
    const period = parsePeriod(month, year);
    if (!period) return res.status(400).json({ success: false, error: 'Valid month (1-12) and year are required' });
    const { m, y, start, end } = period;
    const tenantId = tenantOf(req);

    const [salesRevenue, rentRevenue, totalExpenses, payrollCost, creditCollected] = await Promise.all([
      prisma.sale.aggregate({ where: { tenantId, status: 'COMPLETED', createdAt: { gte: start, lte: end } }, _sum: { total: true } }),
      prisma.rentPayment.aggregate({ where: { lease: { unit: { property: { tenantId } } }, paidAt: { gte: start, lte: end } }, _sum: { amount: true } }),
      prisma.expense.aggregate({ where: { tenantId, createdAt: { gte: start, lte: end } }, _sum: { amount: true } }),
      prisma.payroll.findFirst({ where: { tenantId, month: m, year: y } }),
      prisma.creditPayment.aggregate({ where: { creditSale: { tenantId }, paidAt: { gte: start, lte: end } }, _sum: { amount: true } })
    ]);

    const totalRevenue = (salesRevenue._sum.total || 0) + (rentRevenue._sum.amount || 0);
    const totalCosts = (totalExpenses._sum.amount || 0) + (payrollCost?.totalNet || 0);
    const grossProfit = totalRevenue - (payrollCost?.totalNet || 0);
    const netProfit = totalRevenue - totalCosts;

    res.json({ success: true, data: {
      revenue: { sales: salesRevenue._sum.total || 0, rent: rentRevenue._sum.amount || 0, fees: 0, credit: creditCollected._sum.amount || 0, total: totalRevenue },
      costs: { expenses: totalExpenses._sum.amount || 0, payroll: payrollCost?.totalNet || 0, total: totalCosts },
      grossProfit, netProfit,
      profitMargin: totalRevenue > 0 ? parseFloat(((netProfit / totalRevenue) * 100).toFixed(1)) : 0
    }});
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// VAT Return summary
router.get('/reports/vat', async (req, res) => {
  try {
    const { month, year } = req.query;
    const period = parsePeriod(month, year);
    if (!period) return res.status(400).json({ success: false, error: 'Valid month (1-12) and year are required' });
    const { m, y, start, end } = period;
    const tenantId = tenantOf(req);
    const sales = await prisma.sale.aggregate({
      where: { tenantId, status: 'COMPLETED', createdAt: { gte: start, lte: end } },
      _sum: { vatAmount: true, subtotal: true, total: true }
    });
    const outputVat = sales._sum.vatAmount || 0;
    res.json({ success: true, data: { period: `${m}/${y}`, taxableSales: sales._sum.subtotal || 0, outputVat, vatPayable: outputVat, note: 'Input VAT requires purchase invoice records' } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
