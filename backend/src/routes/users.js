const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const prisma = new PrismaClient();

const USER_SELECT = {
  id: true,
  name: true,
  email: true,
  phone: true,
  role: true,
  isActive: true,
  createdAt: true
};

// List users for the current business (used to manage POS cashier logins).
router.get('/', async (req, res) => {
  try {
    const where = { tenantId: req.tenantId };
    if (req.query.role) where.role = String(req.query.role).toUpperCase();
    const users = await prisma.user.findMany({
      where,
      select: USER_SELECT,
      orderBy: { createdAt: 'desc' }
    });
    res.json({ success: true, data: users });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Create a POS-only cashier login under the current business.
router.post('/', async (req, res) => {
  try {
    const { name, email, phone, password } = req.body || {};
    const cleanName = String(name || '').trim();
    const cleanEmail = String(email || '').trim();
    const cleanPhone = String(phone || '').trim() || null;
    if (!cleanName) return res.status(400).json({ success: false, error: 'Name is required' });
    if (!cleanEmail || !/^[^@]+@[^@]+\.[^@]+$/.test(cleanEmail)) {
      return res.status(400).json({ success: false, error: 'A valid email address is required' });
    }
    if (!password || String(password).length < 6) {
      return res.status(400).json({ success: false, error: 'Password must be at least 6 characters' });
    }

    const existing = await prisma.user.findFirst({ where: { email: { equals: cleanEmail, mode: 'insensitive' } } });
    if (existing) return res.status(400).json({ success: false, error: 'Email already registered' });

    const hashed = await bcrypt.hash(String(password), 10);
    const user = await prisma.user.create({
      data: {
        tenantId: req.tenantId,
        name: cleanName,
        email: cleanEmail,
        phone: cleanPhone,
        password: hashed,
        role: 'CASHIER',
        isActive: true
      },
      select: USER_SELECT
    });
    res.status(201).json({ success: true, data: user });
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'Email already registered' });
    res.status(400).json({ success: false, error: err.message });
  }
});

// Update a POS cashier (name, phone, email, active status or password).
router.patch('/:id', async (req, res) => {
  try {
    const existing = await prisma.user.findFirst({
      where: { id: req.params.id, tenantId: req.tenantId, role: 'CASHIER' }
    });
    if (!existing) return res.status(404).json({ success: false, error: 'POS user not found' });

    const b = req.body || {};
    const data = {};
    if (b.name !== undefined) {
      const cleanName = String(b.name || '').trim();
      if (!cleanName) return res.status(400).json({ success: false, error: 'Name is required' });
      data.name = cleanName;
    }
    if (b.email !== undefined) {
      const cleanEmail = String(b.email || '').trim();
      if (!cleanEmail || !/^[^@]+@[^@]+\.[^@]+$/.test(cleanEmail)) {
        return res.status(400).json({ success: false, error: 'A valid email address is required' });
      }
      const duplicate = await prisma.user.findFirst({
        where: { email: { equals: cleanEmail, mode: 'insensitive' }, NOT: { id: existing.id } }
      });
      if (duplicate) return res.status(400).json({ success: false, error: 'Email already registered' });
      data.email = cleanEmail;
    }
    if (b.phone !== undefined) data.phone = String(b.phone || '').trim() || null;
    if (b.isActive !== undefined) data.isActive = !!b.isActive;
    if (b.password !== undefined && b.password !== '') {
      if (String(b.password).length < 6) {
        return res.status(400).json({ success: false, error: 'Password must be at least 6 characters' });
      }
      data.password = await bcrypt.hash(String(b.password), 10);
    }

    const user = await prisma.user.update({
      where: { id: existing.id },
      data,
      select: USER_SELECT
    });
    res.json({ success: true, data: user });
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'Email already registered' });
    res.status(400).json({ success: false, error: err.message });
  }
});

module.exports = router;
