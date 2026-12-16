const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const { stkPush } = require('../integrations/mpesa/mpesa');
const { sendSMS, templates } = require('../integrations/africastalking/notifications');
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;

// ─── STUDENTS ─────────────────────────────────────────────────────────────────
router.get('/students', async (req, res) => {
  try {
    const { search, class: cls, stream, page = 1, limit = 50 } = req.query;
    const where = { tenantId: tenantOf(req), isActive: true };
    if (cls) where.class = cls;
    if (stream) where.stream = stream;
    if (search) where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { admNo: { contains: search, mode: 'insensitive' } },
      { guardianPhone: { contains: search } }
    ];
    const take = parseInt(limit) || 50;
    const currentPage = parseInt(page) || 1;
    const [students, total] = await Promise.all([
      prisma.student.findMany({ where, orderBy: { name: 'asc' }, take, skip: (currentPage - 1) * take }),
      prisma.student.count({ where })
    ]);
    res.json({ success: true, data: students, total });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/students', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ success: false, error: 'Student name is required' });
    const count = await prisma.student.count({ where: { tenantId } });
    const year = new Date().getFullYear();
    const admNo = b.admNo || (year + '/' + String(count + 1).padStart(4, '0'));
    const student = await prisma.student.create({
      data: {
        tenantId,
        admNo,
        name: b.name,
        dob: b.dob ? new Date(b.dob) : new Date('2010-01-01'),
        gender: b.gender || 'MALE',
        guardianName: b.guardianName || 'Guardian',
        guardianPhone: String(b.guardianPhone || ''),
        guardianEmail: b.guardianEmail || null,
        class: b.class || 'Grade 1',
        stream: b.stream || null,
        year: parseInt(b.year || year)
      }
    });
    if (student.guardianPhone) {
      await sendSMS({
        tenantId,
        to: student.guardianPhone,
        message: `Dear ${student.guardianName}, ${student.name} (Adm: ${student.admNo}) registered at ${req.tenant?.name || 'school'}. BiasharaOS`,
        module: 'school'
      }).catch(() => {});
    }
    res.json({ success: true, data: student });
  } catch (e) {
    if (e.code === 'P2002') return res.status(400).json({ success: false, error: 'Admission number already exists' });
    res.status(400).json({ success: false, error: e.message });
  }
});

router.patch('/students/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.student.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Student not found' });
    const b = req.body || {};
    const data = {};
    const fields = ['name', 'gender', 'guardianName', 'guardianEmail', 'class', 'stream', 'admNo'];
    for (const f of fields) if (b[f] !== undefined) data[f] = b[f];
    if (b.guardianPhone !== undefined) data.guardianPhone = String(b.guardianPhone || '');
    if (b.dob !== undefined) data.dob = b.dob ? new Date(b.dob) : existing.dob;
    if (b.year !== undefined) data.year = parseInt(b.year);
    if (b.isActive !== undefined) data.isActive = !!b.isActive;
    const s = await prisma.student.update({ where: { id: existing.id }, data });
    res.json({ success: true, data: s });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

// ─── FEE STRUCTURES ───────────────────────────────────────────────────────────
router.get('/fee-structures', async (req, res) => {
  try {
    const fs_ = await prisma.feeStructure.findMany({ where: { tenantId: tenantOf(req) }, orderBy: [{ year: 'desc' }, { class: 'asc' }] });
    res.json({ success: true, data: fs_ });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// legacy singular alias
router.get('/fee-structure', async (req, res) => {
  try {
    const fs_ = await prisma.feeStructure.findMany({ where: { tenantId: tenantOf(req) }, orderBy: [{ year: 'desc' }, { term: 'asc' }] });
    res.json({ success: true, data: fs_ });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

async function createFeeStructure(req, res) {
  try {
    const b = req.body || {};
    if (!b.class || !b.term || !b.year || b.tuition === undefined) {
      return res.status(400).json({ success: false, error: 'class, term, year and tuition are required' });
    }
    const tuition = Number(b.tuition || 0);
    const lunch = Number(b.lunch || 0);
    const activity = Number(b.activity || 0);
    const boarding = Number(b.boarding || 0);
    const transport = Number(b.transport || 0);
    const uniform = Number(b.uniform || 0);
    const pta = Number(b.pta || 0);
    const total = tuition + lunch + activity + boarding + transport + uniform + pta;
    const fs_ = await prisma.feeStructure.create({
      data: {
        tenantId: tenantOf(req),
        class: b.class,
        term: parseInt(b.term),
        year: parseInt(b.year),
        tuition, lunch, activity, boarding, transport, uniform, pta, total
      }
    });
    res.json({ success: true, data: fs_ });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
}

router.post('/fee-structures', createFeeStructure);
router.post('/fee-structure', createFeeStructure);

// ─── FEE PAYMENTS ─────────────────────────────────────────────────────────────
router.get('/payments', async (req, res) => {
  try {
    const { studentId, term, year, page = 1, limit = 50 } = req.query;
    const where = { student: { tenantId: tenantOf(req) } };
    if (studentId) where.studentId = studentId;
    if (term) where.term = parseInt(term);
    if (year) where.year = parseInt(year);
    const take = parseInt(limit) || 50;
    const currentPage = parseInt(page) || 1;
    const [payments, total] = await Promise.all([
      prisma.feePayment.findMany({
        where,
        include: { student: { select: { name: true, admNo: true, class: true, guardianPhone: true } } },
        orderBy: { paidAt: 'desc' },
        take,
        skip: (currentPage - 1) * take
      }),
      prisma.feePayment.count({ where })
    ]);
    res.json({ success: true, data: payments, total });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/payments', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { studentId, term, year, amount, mpesaRef, paymentMode = 'CASH' } = req.body || {};
    if (!studentId || amount === undefined || !term || !year) {
      return res.status(400).json({ success: false, error: 'studentId, term, year and amount are required' });
    }
    const student = await prisma.student.findFirst({ where: { id: studentId, tenantId } });
    if (!student) return res.status(404).json({ success: false, error: 'Student not found' });

    const feeStruct = await prisma.feeStructure.findFirst({
      where: { tenantId, class: student.class, term: parseInt(term), year: parseInt(year) }
    });
    const totalFee = feeStruct?.total || 0;
    const prevPaid = await prisma.feePayment.aggregate({
      where: { studentId, term: parseInt(term), year: parseInt(year) },
      _sum: { amount: true }
    });
    const paid = (prevPaid._sum.amount || 0) + Number(amount);
    const balance = Math.max(0, totalFee - paid);
    const count = await prisma.feePayment.count({ where: { student: { tenantId } } });
    const receiptNo = 'FEE-' + String(count + 1).padStart(6, '0');

    let payment = await prisma.feePayment.create({
      data: {
        studentId,
        term: parseInt(term),
        year: parseInt(year),
        amount: Number(amount),
        balance,
        mpesaRef: mpesaRef || null,
        paymentMode: paymentMode || 'CASH',
        receiptNo,
        paidAt: new Date()
      }
    });

    if (student.guardianPhone) {
      const sms = await sendSMS({
        tenantId,
        to: student.guardianPhone,
        message: templates.feeReceipt(
          String(student.guardianName || 'Parent').split(' ')[0],
          String(student.name || 'Student').split(' ')[0],
          amount,
          mpesaRef || receiptNo,
          balance
        ),
        module: 'school'
      }).catch(() => ({ success: false }));
      if (sms.success) {
        payment = await prisma.feePayment.update({ where: { id: payment.id }, data: { smsSent: true } });
      }
    }

    res.json({ success: true, data: { ...payment, payment, totalFee, totalPaid: paid, balance, receiptNo } });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

// ─── FEE DEFAULTERS ───────────────────────────────────────────────────────────
router.get('/defaulters', async (req, res) => {
  try {
    const { term, year } = req.query;
    const t = parseInt(term || 1), y = parseInt(year || new Date().getFullYear());
    const tenantId = tenantOf(req);

    const students = await prisma.student.findMany({ where: { tenantId, isActive: true }, include: { feePayments: { where: { term: t, year: y } } } });
    const feeStructures = await prisma.feeStructure.findMany({ where: { tenantId, term: t, year: y } });
    const feeMap = Object.fromEntries(feeStructures.map(f => [f.class, f.total]));

    const defaulters = students.map(s => {
      const totalFee = feeMap[s.class] || 0;
      const paid = s.feePayments.reduce((sum, p) => sum + (p.amount || 0), 0);
      const balance = totalFee - paid;
      return { ...s, totalFee, paid, balance, feePayments: undefined };
    }).filter(s => s.balance > 0).sort((a, b) => b.balance - a.balance);

    res.json({ success: true, data: defaulters, count: defaulters.length, totalOwed: defaulters.reduce((s, d) => s + d.balance, 0) });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// ─── SEND BULK FEE REMINDERS ──────────────────────────────────────────────────
router.post('/send-reminders', async (req, res) => {
  try {
    const { term, year } = req.body || {};
    const t = parseInt(term || 1), yr = parseInt(year || new Date().getFullYear());
    const tenantId = tenantOf(req);
    const students = await prisma.student.findMany({ where: { tenantId, isActive: true }, include: { feePayments: { where: { term: t, year: yr } } } });
    const feeStructures = await prisma.feeStructure.findMany({ where: { tenantId, term: t, year: yr } });
    const feeMap = Object.fromEntries(feeStructures.map(f => [f.class, f.total]));
    let sent = 0, failed = 0;
    for (const s of students) {
      const totalFee = feeMap[s.class] || 0;
      const paid = s.feePayments.reduce((sum, p) => sum + (p.amount || 0), 0);
      const balance = totalFee - paid;
      if (balance <= 0) continue;
      if (!s.guardianPhone) { failed++; continue; }
      const result = await sendSMS({
        tenantId,
        to: s.guardianPhone,
        message: templates.feeBalance(
          String(s.guardianName || 'Parent').split(' ')[0],
          String(s.name || 'Student').split(' ')[0],
          balance,
          t,
          yr
        ),
        module: 'school'
      }).catch(() => ({ success: false }));
      if (result.success) sent++; else failed++;
    }
    res.json({ success: true, sent, failed, smsConfigured: failed === 0 || sent > 0 });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// ─── M-PESA PAYMENT REQUEST ───────────────────────────────────────────────────
router.post('/request-payment', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { studentId, term, year, amount } = req.body || {};
    const student = await prisma.student.findFirst({ where: { id: studentId, tenantId } });
    if (!student) return res.status(404).json({ success: false, error: 'Student not found' });
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant?.mpesaShortcode) return res.status(400).json({ success: false, error: 'M-Pesa not configured' });
    const result = await stkPush({
      phone: student.guardianPhone,
      amount: Number(amount),
      accountRef: student.admNo,
      description: `Fees Term ${term}/${year}`,
      shortcode: tenant.mpesaShortcode,
      passkey: tenant.mpesaPasskey
    });
    res.json({ success: !!result.success, data: result });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// ─── COLLECTION REPORT ────────────────────────────────────────────────────────
router.get('/reports/collection', async (req, res) => {
  try {
    const { term, year } = req.query;
    const tenantId = tenantOf(req);
    const t = parseInt(term || 1), y = parseInt(year || new Date().getFullYear());
    const [defaulters, summary] = await Promise.all([
      prisma.$queryRaw`SELECT s.name, s."admNo", s."guardianPhone", s.class, COALESCE(SUM(fp.amount),0) as paid, fs.total as expected, (fs.total-COALESCE(SUM(fp.amount),0)) as balance FROM "Student" s JOIN "FeeStructure" fs ON fs.class=s.class AND fs.term=${t} AND fs.year=${y} AND fs."tenantId"=${tenantId} LEFT JOIN "FeePayment" fp ON fp."studentId"=s.id AND fp.term=${t} AND fp.year=${y} WHERE s."tenantId"=${tenantId} AND s."isActive"=true GROUP BY s.id,s.name,s."admNo",s."guardianPhone",s.class,fs.total HAVING (fs.total-COALESCE(SUM(fp.amount),0))>0 ORDER BY balance DESC`,
      prisma.$queryRaw`SELECT COUNT(DISTINCT s.id)::int as students, COALESCE(SUM(fp.amount),0)::float as collected, COALESCE(SUM(fs.total),0)::float as expected FROM "Student" s JOIN "FeeStructure" fs ON fs.class=s.class AND fs.term=${t} AND fs.year=${y} AND fs."tenantId"=${tenantId} LEFT JOIN "FeePayment" fp ON fp."studentId"=s.id AND fp.term=${t} AND fp.year=${y} WHERE s."tenantId"=${tenantId} AND s."isActive"=true`
    ]);
    res.json({ success: true, data: { summary: summary[0] || { students: 0, collected: 0, expected: 0 }, defaulters } });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

router.post('/notify-defaulters', async (req, res) => {
  try {
    const { term, year } = req.body || {};
    const tenantId = tenantOf(req);
    const t = parseInt(term || 1), y = parseInt(year || new Date().getFullYear());
    const defaulters = await prisma.$queryRaw`SELECT s.name, s."guardianPhone", s."guardianName", (fs.total-COALESCE(SUM(fp.amount),0)) as balance FROM "Student" s JOIN "FeeStructure" fs ON fs.class=s.class AND fs.term=${t} AND fs.year=${y} AND fs."tenantId"=${tenantId} LEFT JOIN "FeePayment" fp ON fp."studentId"=s.id AND fp.term=${t} AND fp.year=${y} WHERE s."tenantId"=${tenantId} AND s."isActive"=true GROUP BY s.id,s.name,s."guardianPhone",s."guardianName",fs.total HAVING (fs.total-COALESCE(SUM(fp.amount),0))>0`;
    let notified = 0;
    for (const d of defaulters) {
      if (!d.guardianPhone) continue;
      const result = await sendSMS({
        tenantId,
        to: d.guardianPhone,
        message: templates.feeBalance(
          String(d.guardianName || 'Parent').split(' ')[0],
          String(d.name || 'Student').split(' ')[0],
          Number(d.balance),
          t,
          y
        ),
        module: 'school'
      }).catch(() => ({ success: false }));
      if (result.success) notified++;
    }
    res.json({ success: true, data: { notified } });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// ─── STATS ────────────────────────────────────────────────────────────────────
router.get('/stats', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const now = new Date();
    const mStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const term = Math.ceil((now.getMonth() + 1) / 4);
    const [students, payments, feeStructures] = await Promise.all([
      prisma.student.findMany({ where: { tenantId, isActive: true }, select: { class: true } }),
      prisma.feePayment.aggregate({ where: { paidAt: { gte: mStart }, student: { tenantId } }, _sum: { amount: true }, _count: true }),
      prisma.feeStructure.findMany({ where: { tenantId, term, year: now.getFullYear() } })
    ]);
    const classes = [...new Set(students.map(s => s.class))];
    const totalExpected = students.reduce((s, st) => {
      const fee = feeStructures.find(f => f.class === st.class);
      return s + (fee?.total || 0);
    }, 0);
    res.json({
      success: true,
      data: {
        totalStudents: students.length, classes: classes.length,
        monthlyCollection: payments._sum.amount || 0, paymentsCount: payments._count || 0,
        totalExpected, currentTerm: term
      }
    });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

module.exports = router;
