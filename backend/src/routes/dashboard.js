const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;
const COMPLETED = ['COMPLETED', 'completed'];

router.get('/', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastMonthDate = lastMonthStart;
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;

    const [
      sales, lastSales, rent, fees, lastRent, lastFees, sms, payroll,
      receivables, overdueReceivables, customersCount, newLeads, products
    ] = await Promise.all([
      prisma.sale.aggregate({ where: { tenantId, createdAt: { gte: monthStart }, status: { in: COMPLETED } }, _sum: { total: true }, _count: true }),
      prisma.sale.aggregate({ where: { tenantId, createdAt: { gte: lastMonthStart, lt: monthStart }, status: { in: COMPLETED } }, _sum: { total: true }, _count: true }),
      prisma.rentPayment.aggregate({ where: { lease: { unit: { property: { tenantId } } }, year: currentYear, month: currentMonth }, _sum: { amount: true }, _count: true }),
      prisma.feePayment.aggregate({ where: { student: { tenantId }, paidAt: { gte: monthStart } }, _sum: { amount: true }, _count: true }),
      prisma.rentPayment.aggregate({ where: { lease: { unit: { property: { tenantId } } }, year: lastMonthDate.getFullYear(), month: lastMonthDate.getMonth() + 1 }, _sum: { amount: true }, _count: true }).catch(() => ({ _sum: { amount: 0 }, _count: 0 })),
      prisma.feePayment.aggregate({ where: { student: { tenantId }, paidAt: { gte: lastMonthStart, lt: monthStart } }, _sum: { amount: true }, _count: true }).catch(() => ({ _sum: { amount: 0 }, _count: 0 })),
      prisma.smsLog.count({ where: { tenantId, createdAt: { gte: monthStart } } }),
      prisma.payroll.findFirst({ where: { tenantId, month: currentMonth, year: currentYear } }),
      prisma.creditSale.aggregate({ where: { tenantId, status: { in: ['PENDING', 'PARTIAL', 'OVERDUE'] } }, _sum: { balance: true }, _count: true }).catch(() => ({ _sum: { balance: 0 }, _count: 0 })),
      prisma.creditSale.aggregate({ where: { tenantId, status: { in: ['PENDING', 'PARTIAL', 'OVERDUE'] }, dueDate: { lt: now } }, _sum: { balance: true }, _count: true }).catch(() => ({ _sum: { balance: 0 }, _count: 0 })),
      prisma.customer.count({ where: { tenantId, isActive: true } }),
      prisma.lead.count({ where: { tenantId, createdAt: { gte: monthStart } } }),
      prisma.product.findMany({ where: { tenantId, isActive: true }, select: { id: true, name: true, sku: true, stock: true, lowStockAt: true, unit: true, buyingPrice: true } })
    ]);

    const salesTotal = sales._sum.total || 0;
    const rentTotal = rent._sum.amount || 0;
    const feesTotal = fees._sum.amount || 0;
    const total = salesTotal + rentTotal + feesTotal;
    const lastSalesTotal = lastSales._sum.total || 0;
    const lastRentTotal = lastRent._sum.amount || 0;
    const lastFeesTotal = lastFees._sum.amount || 0;
    const lastMonth = lastSalesTotal + lastRentTotal + lastFeesTotal;
    const growth = lastMonth > 0
      ? Math.round(((total - lastMonth) / lastMonth) * 100)
      : (total > 0 ? 100 : 0);

    const lowStockProducts = products
      .filter(p => (p.stock || 0) <= (p.lowStockAt || 10))
      .sort((a, b) => (a.stock || 0) - (b.stock || 0))
      .slice(0, 10);

    res.json({
      success: true,
      data: {
        revenue: {
          total,
          sales: salesTotal,
          rent: rentTotal,
          fees: feesTotal,
          thisMonth: total,
          lastMonth,
          growth
        },
        transactions: {
          sales: sales._count || 0,
          rent: rent._count || 0,
          fees: fees._count || 0
        },
        receivables: {
          total: receivables._sum.balance || 0,
          overdue: overdueReceivables._sum.balance || 0,
          overdueCount: overdueReceivables._count || 0
        },
        customers: {
          total: customersCount || 0,
          newLeads: newLeads || 0
        },
        inventory: {
          totalProducts: products.length,
          lowStockProducts,
          lowStockCount: lowStockProducts.length,
          stockValue: products.reduce((s, p) => s + (p.stock || 0) * (p.buyingPrice || 0), 0)
        },
        payroll: payroll ? { id: payroll.id, status: payroll.status, netTotal: payroll.totalNet, month: payroll.month, year: payroll.year } : null,
        smsThisMonth: sms
      }
    });
  } catch (err) {
    console.error('Dashboard error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
