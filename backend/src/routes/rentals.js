const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const { stkPush } = require('../integrations/mpesa/mpesa');
const { sendSMS, templates } = require('../integrations/africastalking/notifications');
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const cleanText = (v) => (typeof v === 'string' ? v.trim() : (v == null ? '' : String(v).trim()));
const PROPERTY_TYPES = ['RESIDENTIAL', 'COMMERCIAL', 'MIXED'];
const LEASE_STATUSES = ['ACTIVE', 'EXPIRED', 'TERMINATED'];

function parseDateStrict(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isValidMonth(m) {
  const n = Number(m);
  return Number.isInteger(n) && n >= 1 && n <= 12;
}

function isValidYear(y) {
  const n = Number(y);
  return Number.isInteger(n) && n >= 2000 && n <= 2100;
}

function parseUnitInput(b, defaultType = 'Bedsitter') {
  const unitNo = cleanText(b.unitNo);
  if (!unitNo) return { error: 'Unit number is required' };
  const rentAmount = Number(b.rentAmount);
  if (b.rentAmount === undefined || b.rentAmount === null || b.rentAmount === '' || !Number.isFinite(rentAmount) || rentAmount < 0) {
    return { error: 'Valid rent amount is required' };
  }
  let depositAmount = 0;
  if (b.depositAmount !== undefined && b.depositAmount !== null && b.depositAmount !== '') {
    depositAmount = Number(b.depositAmount);
    if (!Number.isFinite(depositAmount) || depositAmount < 0) {
      return { error: 'Deposit amount must be a non-negative number' };
    }
  }
  const type = cleanText(b.type) || defaultType;
  return { unitNo, rentAmount: round2(rentAmount), depositAmount: round2(depositAmount), type };
}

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
    const name = cleanText(b.name);
    const address = cleanText(b.address);
    if (!name || !address) return res.status(400).json({ success: false, error: 'Name and address are required' });
    const type = b.type || 'RESIDENTIAL';
    if (!PROPERTY_TYPES.includes(type)) {
      return res.status(400).json({ success: false, error: 'Invalid property type' });
    }
    let totalUnits = 0;
    if (b.totalUnits !== undefined && b.totalUnits !== null && b.totalUnits !== '') {
      totalUnits = Number(b.totalUnits);
      if (!Number.isInteger(totalUnits) || totalUnits < 0) {
        return res.status(400).json({ success: false, error: 'Total units must be a non-negative whole number' });
      }
    }
    const prop = await prisma.property.create({
      data: {
        name,
        address,
        type,
        totalUnits,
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

async function createUnit(property, b) {
  const parsed = parseUnitInput(b);
  if (parsed.error) return { error: parsed.error };
  const duplicate = await prisma.unit.findFirst({
    where: { propertyId: property.id, unitNo: { equals: parsed.unitNo, mode: 'insensitive' } }
  });
  if (duplicate) return { error: `Unit ${parsed.unitNo} already exists in this property` };
  const unit = await prisma.unit.create({
    data: {
      propertyId: property.id,
      unitNo: parsed.unitNo,
      type: parsed.type,
      rentAmount: parsed.rentAmount,
      depositAmount: parsed.depositAmount
    }
  });
  return { unit };
}

router.post('/units', async (req, res) => {
  try {
    const b = req.body || {};
    const property = await prisma.property.findFirst({ where: { id: b.propertyId, tenantId: tenantOf(req) } });
    if (!property) return res.status(404).json({ success: false, error: 'Property not found' });
    const result = await createUnit(property, b);
    if (result.error) return res.status(400).json({ success: false, error: result.error });
    res.json({ success: true, data: result.unit });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

// Also accept nested property route used by some clients
router.post('/properties/:propertyId/units', async (req, res) => {
  try {
    const b = req.body || {};
    const property = await prisma.property.findFirst({ where: { id: req.params.propertyId, tenantId: tenantOf(req) } });
    if (!property) return res.status(404).json({ success: false, error: 'Property not found' });
    const result = await createUnit(property, b);
    if (result.error) return res.status(400).json({ success: false, error: result.error });
    res.json({ success: true, data: result.unit });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

router.patch('/units/:id', async (req, res) => {
  try {
    const existing = await prisma.unit.findFirst({ where: { id: req.params.id, property: { tenantId: tenantOf(req) } } });
    if (!existing) return res.status(404).json({ success: false, error: 'Unit not found' });
    const b = req.body || {};
    const data = {};
    if (b.unitNo !== undefined) {
      const unitNo = cleanText(b.unitNo);
      if (!unitNo) return res.status(400).json({ success: false, error: 'Unit number is required' });
      const duplicate = await prisma.unit.findFirst({
        where: { propertyId: existing.propertyId, unitNo: { equals: unitNo, mode: 'insensitive' }, NOT: { id: existing.id } }
      });
      if (duplicate) return res.status(400).json({ success: false, error: `Unit ${unitNo} already exists in this property` });
      data.unitNo = unitNo;
    }
    if (b.type !== undefined) {
      const type = cleanText(b.type);
      if (!type) return res.status(400).json({ success: false, error: 'Unit type is required' });
      data.type = type;
    }
    if (b.rentAmount !== undefined) {
      const rentAmount = Number(b.rentAmount);
      if (!Number.isFinite(rentAmount) || rentAmount < 0) {
        return res.status(400).json({ success: false, error: 'Rent amount must be a non-negative number' });
      }
      data.rentAmount = round2(rentAmount);
    }
    if (b.depositAmount !== undefined) {
      const depositAmount = Number(b.depositAmount);
      if (!Number.isFinite(depositAmount) || depositAmount < 0) {
        return res.status(400).json({ success: false, error: 'Deposit amount must be a non-negative number' });
      }
      data.depositAmount = round2(depositAmount);
    }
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
    if (status) {
      if (!LEASE_STATUSES.includes(String(status))) {
        return res.status(400).json({ success: false, error: 'Invalid lease status' });
      }
      where.status = String(status);
    }
    const take = Math.min(500, Math.max(1, parseInt(limit) || 50));
    const currentPage = Math.max(1, parseInt(page) || 1);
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
    const tenantName = cleanText(b.tenantName);
    const tenantPhone = cleanText(b.tenantPhone);
    if (!tenantName || !tenantPhone || !b.startDate) {
      return res.status(400).json({ success: false, error: 'Tenant name, phone and start date are required' });
    }
    const startDate = parseDateStrict(b.startDate);
    if (!startDate) return res.status(400).json({ success: false, error: 'Invalid start date' });
    let endDate = null;
    if (b.endDate) {
      endDate = parseDateStrict(b.endDate);
      if (!endDate) return res.status(400).json({ success: false, error: 'Invalid end date' });
      if (endDate < startDate) return res.status(400).json({ success: false, error: 'End date cannot be before start date' });
    }
    const rentRaw = b.rentAmount !== undefined && b.rentAmount !== null && b.rentAmount !== '' ? Number(b.rentAmount) : Number(unit.rentAmount || 0);
    if (!Number.isFinite(rentRaw) || rentRaw < 0) {
      return res.status(400).json({ success: false, error: 'Rent amount must be a non-negative number' });
    }
    const depositPaid = b.depositPaid === undefined || b.depositPaid === null || b.depositPaid === '' ? 0 : Number(b.depositPaid);
    if (!Number.isFinite(depositPaid) || depositPaid < 0) {
      return res.status(400).json({ success: false, error: 'Deposit paid must be a non-negative number' });
    }
    const status = b.status || 'ACTIVE';
    if (!LEASE_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, error: 'Invalid lease status' });
    }
    if (status === 'ACTIVE' && (unit.isOccupied || await prisma.lease.findFirst({ where: { unitId: unit.id, status: 'ACTIVE' } }))) {
      return res.status(400).json({ success: false, error: 'Unit already has an active lease' });
    }

    const lease = await prisma.$transaction(async (tx) => {
      if (status === 'ACTIVE') {
        const conflict = await tx.lease.findFirst({ where: { unitId: unit.id, status: 'ACTIVE' } });
        if (conflict) {
          const err = new Error('Unit already has an active lease');
          err.status = 400;
          throw err;
        }
      }
      const l = await tx.lease.create({
        data: {
          unitId: unit.id,
          tenantName,
          tenantPhone,
          tenantIdNo: cleanText(b.tenantIdNo) || 'N/A',
          rentAmount: round2(rentRaw),
          depositPaid: round2(depositPaid),
          startDate,
          endDate,
          status
        }
      });
      if (status === 'ACTIVE') {
        await tx.unit.update({ where: { id: unit.id }, data: { isOccupied: true } });
      }
      return l;
    });
    res.json({ success: true, data: lease });
  } catch (e) { res.status(e.status || 400).json({ success: false, error: e.message }); }
});

router.patch('/leases/:id/terminate', async (req, res) => {
  try {
    const existing = await prisma.lease.findFirst({ where: { id: req.params.id, unit: { property: { tenantId: tenantOf(req) } } } });
    if (!existing) return res.status(404).json({ success: false, error: 'Lease not found' });
    if (existing.status !== 'ACTIVE') {
      return res.status(400).json({ success: false, error: 'Only active leases can be terminated' });
    }
    const lease = await prisma.$transaction(async (tx) => {
      const l = await tx.lease.update({ where: { id: existing.id }, data: { status: 'TERMINATED', endDate: new Date() } });
      const otherActive = await tx.lease.count({ where: { unitId: l.unitId, status: 'ACTIVE', NOT: { id: l.id } } });
      await tx.unit.update({ where: { id: l.unitId }, data: { isOccupied: otherActive > 0 } });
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
    if (month) {
      if (!isValidMonth(month)) return res.status(400).json({ success: false, error: 'Invalid month' });
      where.month = parseInt(month, 10);
    }
    if (year) {
      if (!isValidYear(year)) return res.status(400).json({ success: false, error: 'Invalid year' });
      where.year = parseInt(year, 10);
    }
    const take = Math.min(500, Math.max(1, parseInt(limit) || 50));
    const currentPage = Math.max(1, parseInt(page) || 1);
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
    if (!leaseId || amount === undefined || amount === null || amount === '' || !month || !year) {
      return res.status(400).json({ success: false, error: 'leaseId, amount, month and year are required' });
    }
    const paidAmount = Number(amount);
    if (!Number.isFinite(paidAmount) || paidAmount <= 0) {
      return res.status(400).json({ success: false, error: 'Payment amount must be greater than 0' });
    }
    if (!isValidMonth(month)) return res.status(400).json({ success: false, error: 'Month must be between 1 and 12' });
    if (!isValidYear(year)) return res.status(400).json({ success: false, error: 'Year must be between 2000 and 2100' });
    const monthNum = parseInt(month, 10);
    const yearNum = parseInt(year, 10);

    const lease = await prisma.lease.findFirst({
      where: { id: leaseId, unit: { property: { tenantId } } },
      include: { unit: { include: { property: true } } }
    });
    if (!lease) return res.status(404).json({ success: false, error: 'Lease not found' });
    if (lease.status !== 'ACTIVE') {
      return res.status(400).json({ success: false, error: 'Cannot record rent payment for an inactive lease' });
    }

    const isLate = new Date() > new Date(yearNum, monthNum - 1, 5, 23, 59, 59);
    let payment = await prisma.rentPayment.create({
      data: {
        leaseId,
        amount: round2(paidAmount),
        month: monthNum,
        year: yearNum,
        mpesaRef: cleanText(mpesaRef) || null,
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
        round2(paidAmount),
        `${months[monthNum - 1]} ${yearNum}`,
        cleanText(mpesaRef) || 'MANUAL'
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
    include: {
      unit: { include: { property: { select: { name: true } } } },
      payments: { select: { month: true, year: true, amount: true } }
    }
  });
  const defaulters = [];
  for (const lease of activeLeases) {
    if (!lease.rentAmount || lease.rentAmount <= 0) continue;
    const paidByPeriod = new Map();
    for (const p of lease.payments) {
      const key = `${p.year}-${p.month}`;
      paidByPeriod.set(key, (paidByPeriod.get(key) || 0) + (p.amount || 0));
    }
    const start = lease.startDate ? new Date(lease.startDate) : new Date(currentYear, currentMonth - 1, 1);
    let y = start.getFullYear();
    let m = start.getMonth() + 1;
    if (!Number.isFinite(y) || !Number.isFinite(m)) { y = currentYear; m = currentMonth; }
    if (y > currentYear || (y === currentYear && m > currentMonth)) continue;
    // Guard against runaway loops from corrupt dates; only count the last 120 months.
    let guard = 0;
    let monthsOwed = 0;
    let totalOwed = 0;
    while ((y < currentYear || (y === currentYear && m <= currentMonth)) && guard < 120) {
      const paid = paidByPeriod.get(`${y}-${m}`) || 0;
      if (paid + 0.01 < lease.rentAmount) {
        monthsOwed += 1;
        totalOwed += Math.max(0, lease.rentAmount - paid);
      }
      m += 1;
      if (m > 12) { m = 1; y += 1; }
      guard += 1;
    }
    if (monthsOwed > 0) {
      defaulters.push({
        leaseId: lease.id,
        tenantName: lease.tenantName,
        tenantPhone: lease.tenantPhone,
        unitNo: lease.unit.unitNo,
        property: lease.unit.property.name,
        rentAmount: lease.rentAmount,
        monthsOwed,
        totalOwed: round2(totalOwed)
      });
    }
  }
  return defaulters;
}

router.get('/defaulters', async (req, res) => {
  try {
    const defaulters = await getDefaulters(tenantOf(req));
    res.json({
      success: true,
      data: defaulters,
      count: defaulters.length,
      totalOwed: round2(defaulters.reduce((s, d) => s + (d.totalOwed || d.rentAmount), 0))
    });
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
      const amountDue = d.totalOwed ?? d.rentAmount;
      const result = await sendSMS({
        tenantId,
        to: d.tenantPhone,
        message: `Dear ${d.tenantName}, your rent of KES ${Number(amountDue).toLocaleString()} for ${d.unitNo} (${d.property}) is overdue${d.monthsOwed > 1 ? ` (${d.monthsOwed} months)` : ''}. Please pay immediately to avoid penalties. BiasharaOS`,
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
    const { leaseId } = req.body || {};
    const now = new Date();
    const month = req.body?.month ?? (now.getMonth() + 1);
    const year = req.body?.year ?? now.getFullYear();
    if (!leaseId) return res.status(400).json({ success: false, error: 'leaseId is required' });
    const lease = await prisma.lease.findFirst({ where: { id: leaseId, unit: { property: { tenantId } } } });
    if (!lease) return res.status(404).json({ success: false, error: 'Lease not found' });
    if (lease.status !== 'ACTIVE') {
      return res.status(400).json({ success: false, error: 'Lease is not active' });
    }
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant?.mpesaShortcode || !tenant?.mpesaPasskey) {
      return res.status(400).json({ success: false, error: 'M-Pesa shortcode not configured on your account' });
    }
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
