const jwt = require('jsonwebtoken');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function authenticate(req, res, next) {
  try {
    const token = req.headers.authorization?.replace('Bearer ', '');
    if (!token) return res.status(401).json({ success: false, error: 'Unauthorized' });
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'biashara-super-secret-key-change-in-production-32chars');
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId || decoded.id },
      include: { tenant: true }
    });
    if (!user || !user.isActive) return res.status(401).json({ success: false, error: 'Invalid session' });
    const { password, ...safeUser } = user;
    req.user = safeUser;
    req.tenant = user.tenant;
    req.tenantId = user.tenantId;
    next();
  } catch {
    return res.status(401).json({ success: false, error: 'Invalid token' });
  }
}

const isCashier = (user) => user?.role === 'CASHIER';

// Blocks POS-only users from admin/back-office endpoints.
function denyCashier(req, res, next) {
  if (isCashier(req.user)) {
    return res.status(403).json({ success: false, error: 'POS users can only access Point of Sale' });
  }
  next();
}

function requireRoles(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ success: false, error: 'You do not have permission to perform this action' });
    }
    next();
  };
}

module.exports = { authenticate, denyCashier, requireRoles, isCashier };
