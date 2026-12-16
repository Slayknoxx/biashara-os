const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const { stkPush } = require('../integrations/mpesa/mpesa');
const { sendSMS, templates } = require('../integrations/africastalking/notifications');
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;

// ─── PROPERTIES ──────────────────────────────────────────────────────────────
router.get('/properties', async (req, res) => {
  try {
    const props = await prisma.property.findMany({
      where: { tenantId: tenantOf(req), isActive: true },
      include: { units: { include: { leases: { where: { status: 'ACTIVE' }, take: 1 } } } },
      orderBy: { name: 'asc' }
    });
    const withStats = props.map(p => ({
      ...p,
      totalUnits: p.units.length,
      occupiedUnits: p.units.filter(u => u.isOccupied).length,
      vacantUnits: p.units.filter(u => !u.isOccupied).length,
      monthlyRent: p.units.filter(u => u.isOccupied).reduce((s, u) => s + (u.rentAmount || 0), 0)
    }));
    res.json({ success: true, data: withStats });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/properties', async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.name || !b.address) return res.status(400).json({ success: false, error: 'Name and address are required' });
    const prop = await prisma.property.create({
      data: {
        name: b.name,
        address: b.address,
        type: b.type || 'RESIDENTIAL',
        totalUnits: Number(b.totalUnits || 0),
        tenantId: tenantOf(req)
      }
    });
    res.json({ success: true, data: prop });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

// ─── UNITS ────────────────────────────────────────────────────────────────────
router.get('/properties/:id/units', async (req, res) => {
  try {
    const property = await prisma.property.findFirst({ where: { id: req.params.id, tenantId: tenantOf(req) } });
    if (!property) return res.status(404).json({ success: false, error: 'Property not found' });
    const units = await prisma.unit.findMany({
      where: { propertyId: property.id },
      include: { leases: { where: { status: 'ACTIVE' }, take: 1 } },
      orderBy: { unitNo: 'asc' }
    });
    res.json({ success: true, data: units });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/units', async (req, res) => {
  try {
    const b = req.body || {};
    const property = await prisma.property.findFirst({ where: { id: b.propertyId, tenantId: tenantOf(req) } });
    if (!property) return res.status(404).json({ success: false, error: 'Property not found' });
    const unit = await prisma.unit.create({
      data: {
        propertyId: property.id,
        unitNo: b.unitNo,
        type: b.type || 'Bedsitter',
        rentAmount: Number(b.rentAmount),
        depositAmount: Number(b.depositAmount || 0)
      }
    });
    res.json({ success: true, data: unit });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

// Also accept nested property route used by some clients
router.post('/properties/:propertyId/units', async (req, res) => {
  try {
    const b = req.body || {};
    const property = await prisma.property.findFirst({ where: { id: req.params.propertyId, tenantId: tenantOf(req) } });
    if (!property) return res.status(404).json({ success: false, error: 'Property not found' });
    const unit = await prisma.unit.create({
      data: {
        propertyId: property.id,
        unitNo: b.unitNo,
        type: b.type || 'Bedsitter',
        rentAmount: Number(b.rentAmount),
        depositAmount: Number(b.depositAmount || 0)
      }
    });
    res.json({ success: true, data: unit });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

router.patch('/units/:id', async (req, res) => {
  try {
    const existing = await prisma.unit.findFirst({ where: { id: req.params.id, property: { tenantId: tenantOf(req) } } });
    if (!existing) return res.status(404).json({ success: false, error: 'Unit not found' });
    const b = req.body || {};
    const data = {};
    if (b.unitNo !== undefined) data.unitNo = b.unitNo;
    if (b.type !== undefined) data.type = b.type;
    if (b.rentAmount !== undefined) data.rentAmount = Number(b.rentAmount || 0);
    if (b.depositAmount !== undefined) data.depositAmount = Number(b.depositAmount || 0);
    if (b.isOccupied !== undefined) data.isOccupied = !!b.isOccupied;
    const unit = await prisma.unit.update({ where: { id: existing.id }, data });
    res.json({ success: true, data: unit });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

// ─── LEASES ───────────────────────────────────────────────────────────────────
router.get('/leases', async (req, res) => {
  try {
    const { status, page = 1, limit = 50 } = req.query;
    const where = { unit: { property: { tenantId: tenantOf(req) } } };
    if (status) where.status = status;
    const take = parseInt(limit) || 50;
    const currentPage = parseInt(page) || 1;
    const leases = await prisma.lease.findMany({
      where,
      include: { unit: { include: { property: { select: { name: true } } } }, payments: { orderBy: { paidAt: 'desc' }, take: 3 } },
      orderBy: { createdAt: 'desc' },
      take,
      skip: (currentPage - 1) * take
    });
    res.json({ success: true, data: leases });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/leases', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const b = req.body || {};
    const unit = await prisma.unit.findFirst({ where: { id: b.unitId, property: { tenantId } } });
    if (!unit) return res.status(404).json({ success: false, error: 'Unit not found' });
    if (!b.tenantName || !b.tenantPhone || !b.startDate) {
      return res.status(400).json({ success: false, error: 'Tenant name, phone and start date are required' });
    }
    const lease = await prisma.$transaction(async (tx) => {
      const l = await tx.lease.create({
        data: {
          unitId: b.unitId,
          tenantName: b.tenantName,
          tenantPhone: String(b.tenantPhone),
          tenantIdNo: b.tenantIdNo || 'N/A',
          rentAmount: Number(b.rentAmount ?? unit.rentAmount ?? 0),
          depositPaid: Number(b.depositPaid || 0),
          startDate: new Date(b.startDate),
          endDate: b.endDate ? new Date(b.endDate) : null,
          status: b.status || 'ACTIVE'
        }
      });
      await tx.unit.update({ where: { id: b.unitId }, data: { isOccupied: true } });
      return l;
    });
    res.json({ success: true, data: lease });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

router.patch('/leases/:id/terminate', async (req, res) => {
  try {
    const existing = await prisma.lease.findFirst({ where: { id: req.params.id, unit: { property: { tenantId: tenantOf(req) } } } });
    if (!existing) return res.status(404).json({ success: false, error: 'Lease not found' });
    const lease = await prisma.$transaction(async (tx) => {
      const l = await tx.lease.update({ where: { id: existing.id }, data: { status: 'TERMINATED', endDate: new Date() } });
      await tx.unit.update({ where: { id: l.unitId }, data: { isOccupied: false } });
      return l;
    });
    res.json({ success: true, data: lease });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

// ─── RENT PAYMENTS ────────────────────────────────────────────────────────────
router.get('/payments', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { leaseId, month, year, page = 1, limit = 50 } = req.query;
    const where = { lease: { unit: { property: { tenantId } } } };
    if (leaseId) where.leaseId = leaseId;
    if (month) where.month = parseInt(month);
    if (year) where.year = parseInt(year);
    const take = parseInt(limit) || 50;
    const currentPage = parseInt(page) || 1;
    const [payments, total] = await Promise.all([
      prisma.rentPayment.findMany({
        where,
        include: { lease: { include: { unit: { include: { property: { select: { name: true } } } } } } },
        orderBy: { paidAt: 'desc' },
        take,
        skip: (currentPage - 1) * take
      }),
      prisma.rentPayment.count({ where })
    ]);
    res.json({ success: true, data: payments, total });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/payments', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { leaseId, amount, month, year, mpesaRef, paymentMethod = 'CASH' } = req.body || {};
    if (!leaseId || amount === undefined || !month || !year) {
      return res.status(400).json({ success: false, error: 'leaseId, amount, month and year are required' });
    }
    const lease = await prisma.lease.findFirst({
      where: { id: leaseId, unit: { property: { tenantId } } },
      include: { unit: { include: { property: true } } }
    });
    if (!lease) return res.status(404).json({ success: false, error: 'Lease not found' });

    const isLate = new Date() > new Date(Number(year), Number(month) - 1, 5);
    let payment = await prisma.rentPayment.create({
      data: {
        leaseId,
        amount: Number(amount),
        month: parseInt(month),
        year: parseInt(year),
        mpesaRef: mpesaRef || null,
        isLate,
        smsSent: false,
        paidAt: new Date()
      }
    });

    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const sms = await sendSMS({
      tenantId,
      to: lease.tenantPhone,
      message: templates.rentReceipt(
        String(lease.tenantName || 'Tenant').split(' ')[0],
        Number(amount),
        `${months[parseInt(month) - 1] || month} ${year}`,
        mpesaRef || 'MANUAL'
      ),
      module: 'rent'
    }).catch(() => ({ success: false }));
    if (sms.success) {
      payment = await prisma.rentPayment.update({ where: { id: payment.id }, data: { smsSent: true } });
    }

    res.json({ success: true, data: { ...payment, paymentMethod } });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

// ─── DEFAULTERS LIST ──────────────────────────────────────────────────────────
async function getDefaulters(tenantId) {
  const now = new Date();
  const currentMonth = now.getMonth() + 1;
  const currentYear = now.getFullYear();
  const activeLeases = await prisma.lease.findMany({
    where: { status: 'ACTIVE', unit: { property: { tenantId } } },
    include: { unit: { include: { property: { select: { name: true } } } }, payments: { where: { month: currentMonth, year: currentYear } } }
  });
  return activeLeases
    .filter(l => l.payments.length === 0)
    .map(l => ({
      leaseId: l.id,
      tenantName: l.tenantName,
      tenantPhone: l.tenantPhone,
      unitNo: l.unit.unitNo,
      property: l.unit.property.name,
      rentAmount: l.rentAmount,
      monthsOwed: 1
    }));
}

router.get('/defaulters', async (req, res) => {
  try {
    const defaulters = await getDefaulters(tenantOf(req));
    res.json({ success: true, data: defaulters, count: defaulters.length, totalOwed: defaulters.reduce((s, d) => s + d.rentAmount, 0) });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// ─── SEND BULK REMINDERS ──────────────────────────────────────────────────────
router.post('/send-reminders', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const defaulters = await getDefaulters(tenantId);
    let sent = 0, failed = 0;
    for (const d of defaulters) {
      if (!d.tenantPhone) { failed++; continue; }
      const result = await sendSMS({
        tenantId,
        to: d.tenantPhone,
        message: `Dear ${d.tenantName}, your rent of KES ${Number(d.rentAmount).toLocaleString()} for ${d.unitNo} (${d.property}) is overdue. Please pay immediately to avoid penalties. BiasharaOS`,
        module: 'rent'
      }).catch(() => ({ success: false }));
      if (result.success) sent++; else failed++;
    }
    res.json({ success: true, sent, failed, total: defaulters.length, smsConfigured: failed === 0 || sent > 0 });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// ─── M-PESA PAYMENT REQUEST ───────────────────────────────────────────────────
router.post('/request-payment', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { leaseId, month, year } = req.body || {};
    const lease = await prisma.lease.findFirst({ where: { id: leaseId, unit: { property: { tenantId } } } });
    if (!lease) return res.status(404).json({ success: false, error: 'Lease not found' });
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant?.mpesaShortcode) return res.status(400).json({ success: false, error: 'M-Pesa shortcode not configured on your account' });
    const result = await stkPush({
      phone: lease.tenantPhone,
      amount: lease.rentAmount,
      accountRef: 'RENT-' + String(lease.tenantName || '').replace(/ /g, '').slice(0, 8).toUpperCase(),
      description: `Rent ${month}/${year}`,
      shortcode: tenant.mpesaShortcode,
      passkey: tenant.mpesaPasskey
    });
    res.json({ success: !!result.success, data: result });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// ─── OCCUPANCY REPORT ─────────────────────────────────────────────────────────
router.get('/reports/occupancy', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const now = new Date();
    const properties = await prisma.property.findMany({
      where: { tenantId },
      include: {
        units: {
          include: {
            leases: {
              where: { status: 'ACTIVE' },
              include: { payments: { where: { month: now.getMonth() + 1, year: now.getFullYear() } } }
            }
          }
        }
      }
    });
    const stats = properties.reduce((a, p) => {
      a.total += p.units.length;
      a.occupied += p.units.filter(u => u.isOccupied).length;
      p.units.forEach(u => {
        const l = u.leases[0];
        if (l) {
          a.expectedRevenue += l.rentAmount;
          a.collectedRevenue += l.payments.reduce((s, p) => s + p.amount, 0);
        }
      });
      return a;
    }, { total: 0, occupied: 0, expectedRevenue: 0, collectedRevenue: 0 });
    const defaulters = await prisma.$queryRaw`SELECT l."tenantName", l."tenantPhone", u."unitNo", p.name as property_name, l."rentAmount", COALESCE(SUM(rp.amount),0) as paid FROM "Lease" l JOIN "Unit" u ON u.id=l."unitId" JOIN "Property" p ON p.id=u."propertyId" LEFT JOIN "RentPayment" rp ON rp."leaseId"=l.id AND rp.month=${now.getMonth() + 1} AND rp.year=${now.getFullYear()} WHERE p."tenantId"=${tenantId} AND l.status='ACTIVE' GROUP BY l.id,l."tenantName",l."tenantPhone",u."unitNo",p.name,l."rentAmount" HAVING COALESCE(SUM(rp.amount),0) < l."rentAmount"`;
    res.json({
      success: true,
      data: {
        ...stats,
        occupancyRate: stats.total > 0 ? Math.round(stats.occupied / stats.total * 100) : 0,
        collectionRate: stats.expectedRevenue > 0 ? Math.round(stats.collectedRevenue / stats.expectedRevenue * 100) : 0,
        defaulters
      }
    });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// ─── DASHBOARD STATS ──────────────────────────────────────────────────────────
router.get('/stats', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const now = new Date();
    const mStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const [properties, leases, payments, defaulters] = await Promise.all([
      prisma.property.findMany({ where: { tenantId }, include: { units: true } }),
      prisma.lease.count({ where: { status: 'ACTIVE', unit: { property: { tenantId } } } }),
      prisma.rentPayment.aggregate({ where: { paidAt: { gte: mStart }, lease: { unit: { property: { tenantId } } } }, _sum: { amount: true }, _count: true }),
      prisma.lease.count({ where: { status: 'ACTIVE', unit: { property: { tenantId } }, payments: { none: { month: now.getMonth() + 1, year: now.getFullYear() } } } }).catch(() => 0)
    ]);
    const totalUnits = properties.reduce((s, p) => s + p.units.length, 0);
    const occupiedUnits = properties.reduce((s, p) => s + p.units.filter(u => u.isOccupied).length, 0);
    res.json({
      success: true,
      data: {
        properties: properties.length, totalUnits, occupiedUnits,
        vacantUnits: totalUnits - occupiedUnits,
        occupancyRate: totalUnits > 0 ? Math.round(occupiedUnits / totalUnits * 100) : 0,
        activeLeases: leases, monthlyCollection: payments._sum.amount || 0,
        paymentsCount: payments._count || 0, defaulters
      }
    });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

module.exports = router;
