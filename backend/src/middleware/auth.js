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

module.exports = { authenticate };
