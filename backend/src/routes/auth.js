const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { authenticate, denyCashier } = require('../middleware/auth');

const prisma = new PrismaClient();
const JWT_SECRET = process.env.JWT_SECRET || 'biashara-super-secret-key-change-in-production-32chars';

// REGISTER - now includes required slug for Tenant
router.post('/register', async (req, res) => {
  try {
    const { businessName, name, email, phone, password, kraPin, county, plan } = req.body;
    if (!email || !password) return res.status(400).json({ success: false, error: 'Email and password required' });
    const cleanEmail = String(email).trim();
    const tenantPlan = ['STARTER', 'BUSINESS', 'ENTERPRISE'].includes(plan) ? plan : 'STARTER';
    const tenantName = businessName || name || 'My Business';
    const tenantPhone = phone || '0700000000';
    const slug = tenantName.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').slice(0,30) + '-' + Date.now().toString().slice(-5);
    const hashed = await bcrypt.hash(password, 12);
    const existing = await prisma.user.findFirst({ where: { email: { equals: cleanEmail, mode: 'insensitive' } } });
    if (existing) return res.status(400).json({ success: false, error: 'Email already registered' });
    const tenant = await prisma.tenant.create({
      data: { name: tenantName, slug, phone: tenantPhone, email: cleanEmail, kraPin: kraPin || null, plan: tenantPlan }
    });
    const user = await prisma.user.create({
      data: { tenantId: tenant.id, name: tenantName, email: cleanEmail, phone: tenantPhone, password: hashed, role: 'OWNER' },
      select: { id: true, name: true, email: true, role: true, tenantId: true }
    });
    // Start the 14-day trial with every module bundle included.
    try {
      const { ensureTenantSubscription } = require('../lib/bundles');
      await ensureTenantSubscription(tenant);
    } catch (seedErr) {
      console.error('Trial subscription init failed:', seedErr.message);
    }
    const token = jwt.sign({ id: user.id, userId: user.id, tenantId: tenant.id }, JWT_SECRET, { expiresIn: '30d' });
    res.status(201).json({ success: true, token, user: { id: user.id, name: user.name, email: user.email, role: user.role, tenantId: tenant.id }, tenant: { id: tenant.id, name: tenant.name, plan: tenant.plan } });
  } catch (err) {
    console.error('Register error:', err.message);
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'Email already registered' });
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ success: false, error: 'Email and password required' });
    const cleanEmail = String(email).trim();

    const user = await prisma.user.findFirst({
      where: { email: { equals: cleanEmail, mode: 'insensitive' } },
      include: { tenant: true }
    });

    if (!user) {
      return res.status(401).json({ success: false, error: 'Invalid credentials', message: 'Invalid credentials' });
    }

    if (!user.isActive) {
      return res.status(403).json({ success: false, error: 'Account disabled. Contact your administrator.' });
    }

    const isValidPassword = await bcrypt.compare(password, user.password);
    if (!isValidPassword) {
      return res.status(401).json({ success: false, error: 'Invalid credentials', message: 'Invalid credentials' });
    }

    const token = jwt.sign(
      { id: user.id, userId: user.id, email: user.email, role: user.role, tenantId: user.tenantId },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    const { mpesaPasskey, ...safeTenant } = user.tenant || {};
    res.json({
      success: true,
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        tenantId: user.tenantId
      },
      tenant: safeTenant
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ success: false, error: 'Server error', message: 'Server error' });
  }
});

// UPDATE BUSINESS PROFILE
router.patch('/profile', authenticate, denyCashier, async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const b = req.body || {};
    const data = {};
    if (b.name !== undefined) {
      const name = String(b.name || '').trim();
      if (!name) return res.status(400).json({ success: false, error: 'Business name is required' });
      data.name = name;
    }
    if (b.phone !== undefined) data.phone = String(b.phone || '').trim() || req.tenant.phone || '0700000000';
    if (b.email !== undefined) {
      const email = String(b.email || '').trim();
      if (!email) return res.status(400).json({ success: false, error: 'Email is required' });
      data.email = email;
    }
    if (b.kraPin !== undefined) data.kraPin = b.kraPin ? String(b.kraPin).trim() : null;
    if (b.address !== undefined) data.address = b.address ? String(b.address).trim() : null;
    const updated = await prisma.tenant.update({ where: { id: tenantId }, data });
    const { mpesaPasskey, ...safeTenant } = updated;
    res.json({ success: true, data: safeTenant });
  } catch (err) {
    console.error('Profile update error:', err.message);
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body || {};
    if (!email) return res.status(400).json({ success: false, error: 'Email is required' });
    // Avoid account enumeration: always respond with the same message.
    res.json({ success: true, data: { message: 'If that email is registered, password reset instructions have been sent.' } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
