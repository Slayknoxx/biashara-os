const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const { calculatePayslip, calculatePAYE, calculateNHIF, calculateNSSF, generateP9 } = require('../modules/payroll/payrollEngine');
const { b2cPayment } = require('../integrations/mpesa/mpesa');
const { sendSMS, templates } = require('../integrations/africastalking/notifications');
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function normalizeAllowances(value) {
  if (!value) return { housing: 0, transport: 0, commuter: 0, medical: 0, other: 0 };
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  if (typeof value !== 'object' || Array.isArray(value)) return {};
  return value;
}

function parseDate(value, fallback = null) {
  if (!value) return fallback;
  const d = new Date(value);
  return isNaN(d.getTime()) ? fallback : d;
}

// ─── PAYROLL RUNS ─────────────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const payrolls = await prisma.payroll.findMany({
      where: { tenantId: tenantOf(req) },
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
      include: { _count: { select: { payslips: true } } }
    });
    res.json({ success: true, data: payrolls });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.post('/run', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const month = Number(req.body?.month);
    const year = Number(req.body?.year);
    if (!month || !year) return res.status(400).json({ success: false, error: 'month and year are required' });
    const employees = await prisma.employee.findMany({ where: { tenantId, isActive: true } });
    if (employees.length === 0) return res.status(400).json({ success: false, error: 'No active employees. Add employees under HR & Payroll → Employees before running payroll.' });

    const payslipData = employees.map(emp => ({
      employee: emp,
      calc: calculatePayslip({ basicSalary: Number(emp.basicSalary) || 0, allowances: normalizeAllowances(emp.allowances) })
    }));
    const totals = payslipData.reduce((a, { calc }) => ({
      totalGross: round2(a.totalGross + calc.grossSalary),
      totalPaye: round2(a.totalPaye + calc.paye),
      totalNhif: round2(a.totalNhif + calc.nhif),
      totalNssf: round2(a.totalNssf + calc.nssf),
      totalNet: round2(a.totalNet + calc.netSalary)
    }), { totalGross: 0, totalPaye: 0, totalNhif: 0, totalNssf: 0, totalNet: 0 });

    const { payroll, summary } = await prisma.$transaction(async (tx) => {
      const pr = await tx.payroll.upsert({
        where: { tenantId_month_year: { tenantId, month, year } },
        create: { tenantId, month, year, ...totals, status: 'DRAFT' },
        update: { ...totals, status: 'DRAFT' }
      });
      await tx.payslip.deleteMany({ where: { payrollId: pr.id } });
      await tx.payslip.createMany({
        data: payslipData.map(({ employee, calc }) => ({
          payrollId: pr.id,
          employeeId: employee.id,
          basicSalary: calc.basicSalary,
          allowances: calc.allowances,
          grossSalary: calc.grossSalary,
          paye: calc.paye,
          nhif: calc.nhif,
          nssf: calc.nssf,
          otherDeductions: calc.otherDeductions || 0,
          netSalary: calc.netSalary
        }))
      });
      return {
        payroll: pr,
        summary: payslipData.map(({ employee, calc }) => ({
          employeeId: employee.id,
          name: employee.name || `${employee.firstName || ''} ${employee.lastName || ''}`.trim(),
          gross: calc.grossSalary,
          paye: calc.paye,
          nhif: calc.nhif,
          nssf: calc.nssf,
          net: calc.netSalary
        }))
      };
    });

    res.json({ success: true, data: { payroll, employeeCount: employees.length, totals, summary } });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.post('/calculate', async (req, res) => {
  try {
    const b = req.body || {};
    const basicSalary = Number(b.basicSalary || 0);
    const a = normalizeAllowances(b.allowances);
    const housingAllowance = Number(a.housing || 0);
    const transportAllowance = Number(a.transport || 0);
    const commuterAllowance = Number(a.commuter || 0);
    const medicalAllowance = Number(a.medical || 0);
    const otherAllowances = Number(a.other || 0);
    const allowancesTotal = housingAllowance + transportAllowance + commuterAllowance + medicalAllowance + otherAllowances;
    const grossSalary = round2(basicSalary + allowancesTotal);
    const nssf = calculateNSSF(grossSalary);
    const nhif = calculateNHIF(grossSalary);
    const commuterExempt = Math.min(commuterAllowance, 5000);
    const taxableIncome = round2(Math.max(0, grossSalary - nssf - commuterExempt));
    const paye = calculatePAYE(taxableIncome);
    const ahl = 0;
    const totalDeductions = round2(paye + nhif + nssf + ahl);
    const netSalary = round2(grossSalary - totalDeductions);

    res.json({
      success: true,
      data: {
        basicSalary,
        housingAllowance,
        transportAllowance,
        commuterAllowance,
        medicalAllowance,
        otherAllowances,
        allowances: allowancesTotal,
        grossSalary,
        nssf,
        sha: nhif,
        nhif,
        taxableIncome,
        paye,
        ahl,
        totalDeductions,
        netSalary,
        breakdown: {
          personalRelief: 2400,
          commuterExempt,
          nssf,
          sha: nhif,
          taxableIncome,
          paye,
          totalDeductions,
          netSalary
        }
      }
    });
  } catch (err) { res.status(400).json({ success: false, error: err.message }); }
});

router.get('/:id/payslips', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const payroll = await prisma.payroll.findFirst({ where: { id: req.params.id, tenantId } });
    if (!payroll) return res.status(404).json({ success: false, error: 'Payroll not found' });
    const payslips = await prisma.payslip.findMany({
      where: { payrollId: payroll.id },
      include: { employee: true },
      orderBy: { netSalary: 'desc' }
    });
    const data = payslips.map(s => {
      const emp = s.employee || {};
      const parts = String(emp.name || '').trim().split(/\s+/);
      return {
        ...s,
        employee: {
          ...emp,
          firstName: emp.firstName || parts[0] || '',
          lastName: emp.lastName || parts.slice(1).join(' ') || ''
        }
      };
    });
    res.json({ success: true, data });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.patch('/:id/approve', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const payroll = await prisma.payroll.findFirst({ where: { id: req.params.id, tenantId } });
    if (!payroll) return res.status(404).json({ success: false, error: 'Payroll not found' });
    const updated = await prisma.payroll.update({ where: { id: payroll.id }, data: { status: 'APPROVED' } });
    res.json({ success: true, data: updated });
  } catch (err) { res.status(400).json({ success: false, error: err.message }); }
});

router.post('/disburse', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { payrollId } = req.body;
    const payroll = await prisma.payroll.findFirst({ where: { id: payrollId, tenantId }, include: { payslips: { include: { employee: true } } } });
    if (!payroll) return res.status(404).json({ success: false, error: 'Payroll not found' });
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const results = [];
    for (const payslip of payroll.payslips) {
      const phone = payslip.employee.mpesaPhone || payslip.employee.phone;
      if (!phone) { results.push({ employee: payslip.employee.name, status: 'skipped' }); continue; }
      const mpesa = await b2cPayment({ phone, amount: payslip.netSalary, remarks: `Salary ${months[payroll.month - 1]} ${payroll.year}` });
      if (mpesa.success) {
        await prisma.payslip.update({ where: { id: payslip.id }, data: { mpesaRef: mpesa.conversationId } });
        await sendSMS({ tenantId: payroll.tenantId, to: phone, message: templates.payslip((payslip.employee.name || 'Employee').split(' ')[0], payslip.netSalary, months[payroll.month - 1], payroll.year, mpesa.conversationId || 'B2C'), module: 'payroll' }).catch(() => {});
      }
      results.push({ employee: payslip.employee.name, status: mpesa.success ? 'sent' : 'failed' });
    }
    await prisma.payroll.update({ where: { id: payrollId }, data: { status: 'PAID', processedAt: new Date() } });
    res.json({ success: true, data: { results, totalDisbursed: payroll.totalNet } });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.get('/:id/p9/:employeeId', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const payslips = await prisma.payslip.findMany({ where: { payroll: { tenantId }, employeeId: req.params.employeeId } });
    const employee = await prisma.employee.findFirst({ where: { id: req.params.employeeId, tenantId } });
    if (!employee) return res.status(404).json({ success: false, error: 'Employee not found' });
    res.json({ success: true, data: generateP9(payslips, employee) });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// ─── EMPLOYEES ────────────────────────────────────────────────────────────────
router.get('/employees', async (req, res) => {
  try {
    const employees = await prisma.employee.findMany({ where: { tenantId: tenantOf(req), isActive: true }, orderBy: { name: 'asc' } });
    const data = employees.map(e => {
      const parts = String(e.name || '').trim().split(/\s+/);
      return {
        ...e,
        allowances: normalizeAllowances(e.allowances),
        firstName: e.firstName || parts[0] || '',
        lastName: e.lastName || parts.slice(1).join(' ') || '',
        nationalId: e.nationalId || e.idNumber || ''
      };
    });
    res.json({ success: true, data });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.post('/employees', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const b = req.body || {};
    if (!b.firstName && !b.name) return res.status(400).json({ success: false, error: 'First name is required' });
    if (b.basicSalary === undefined || b.basicSalary === '' || isNaN(Number(b.basicSalary))) {
      return res.status(400).json({ success: false, error: 'Valid basic salary is required' });
    }
    const count = await prisma.employee.count({ where: { tenantId } });
    let employeeNo = b.employeeNo || 'EMP-' + String(count + 1).padStart(4, '0');
    const existing = await prisma.employee.findUnique({ where: { tenantId_employeeNo: { tenantId, employeeNo } } });
    if (existing) employeeNo = 'EMP-' + Date.now().toString().slice(-8);

    const firstName = b.firstName || '';
    const lastName = b.lastName || '';
    const name = b.name || `${firstName} ${lastName}`.trim();
    const nationalId = b.nationalId || b.idNumber || '';
    const emp = await prisma.employee.create({
      data: {
        tenantId,
        employeeNo,
        name,
        firstName: firstName || null,
        lastName: lastName || null,
        idNumber: nationalId || 'N/A',
        nationalId: nationalId || null,
        kraPin: b.kraPin || null,
        gender: b.gender || null,
        dob: parseDate(b.dob, null),
        phone: b.phone || '',
        email: b.email || null,
        department: b.department || 'General',
        designation: b.designation || 'Staff',
        employmentType: b.employmentType || 'PERMANENT',
        basicSalary: Number(b.basicSalary),
        allowances: normalizeAllowances(b.allowances),
        mpesaPhone: b.mpesaPhone || null,
        paymentMode: b.paymentMode || 'MPESA',
        joinDate: parseDate(b.joinDate, new Date()),
        isActive: true
      }
    });
    res.status(201).json({ success: true, data: emp });
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'Employee number already exists' });
    res.status(400).json({ success: false, error: err.message });
  }
});

router.patch('/employees/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.employee.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Employee not found' });
    const b = req.body || {};
    const data = {};
    if (b.firstName !== undefined) data.firstName = b.firstName || null;
    if (b.lastName !== undefined) data.lastName = b.lastName || null;
    if (b.firstName !== undefined || b.lastName !== undefined || b.name !== undefined) {
      const firstName = b.firstName !== undefined ? b.firstName : existing.firstName;
      const lastName = b.lastName !== undefined ? b.lastName : existing.lastName;
      data.name = b.name || `${firstName || ''} ${lastName || ''}`.trim() || existing.name;
    }
    if (b.nationalId !== undefined || b.idNumber !== undefined) {
      const nationalId = b.nationalId !== undefined ? b.nationalId : b.idNumber;
      data.nationalId = nationalId || null;
      data.idNumber = nationalId || 'N/A';
    }
    if (b.kraPin !== undefined) data.kraPin = b.kraPin || null;
    if (b.gender !== undefined) data.gender = b.gender || null;
    if (b.dob !== undefined) data.dob = parseDate(b.dob, null);
    if (b.phone !== undefined) data.phone = b.phone || '';
    if (b.email !== undefined) data.email = b.email || null;
    if (b.department !== undefined) data.department = b.department || 'General';
    if (b.designation !== undefined) data.designation = b.designation || 'Staff';
    if (b.employmentType !== undefined) data.employmentType = b.employmentType || 'PERMANENT';
    if (b.basicSalary !== undefined) data.basicSalary = Number(b.basicSalary || 0);
    if (b.allowances !== undefined) data.allowances = normalizeAllowances(b.allowances);
    if (b.mpesaPhone !== undefined) data.mpesaPhone = b.mpesaPhone || null;
    if (b.paymentMode !== undefined) data.paymentMode = b.paymentMode || 'MPESA';
    if (b.joinDate !== undefined) data.joinDate = parseDate(b.joinDate, existing.joinDate);
    if (b.isActive !== undefined) data.isActive = !!b.isActive;
    const emp = await prisma.employee.update({ where: { id: existing.id }, data });
    res.json({ success: true, data: emp });
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'Employee number already exists' });
    res.status(400).json({ success: false, error: err.message });
  }
});

module.exports = router;
