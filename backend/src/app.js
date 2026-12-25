require('dotenv').config();

// Fix BigInt for Prisma
BigInt.prototype.toJSON = function () { return Number(this); };

const express = require('express');
const helmet = require('helmet');
const morgan = require('morgan');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const cron = require('node-cron');

const logger = require('./config/logger');
const { errorHandler } = require('./middleware/errorHandler');
const { authenticate, denyCashier, requireRoles } = require('./middleware/auth');
const { requireModule } = require('./middleware/moduleAccess');
const { ensureBundleCatalog } = require('./lib/bundles');

const app = express();

// ====================== MIDDLEWARE (in correct order) ======================
app.use(helmet());
app.use(morgan('dev'));

// CORS - allow the configured frontend plus local dev origins
const allowedOrigins = [
  process.env.FRONTEND_URL,
  'https://frontend-three-peach-18.vercel.app',
  'https://biashara-os-ten.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173'
].filter(Boolean);

// Allow the configured frontend, known deployments, and any local/LAN dev origin
// (so the app can be opened from another PC on the same network).
const isLocalOrigin = (origin) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d+)?$/i.test(origin || '');

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin) || isLocalOrigin(origin)) return callback(null, true);
    return callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'ngrok-skip-browser-warning']
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Rate limiting
app.use(rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 500
}));

// Trust proxy
app.set('trust proxy', 1);

// ====================== ROUTES ======================
app.use('/api/auth', require('./routes/auth'));
app.use('/api/mpesa', require('./routes/mpesa'));
app.use('/api/bundles', require('./routes/bundles'));

// Protected routes
app.use('/api/users', authenticate, requireRoles('OWNER', 'MANAGER'), require('./routes/users'));
app.use('/api/crm', authenticate, denyCashier, require('./routes/crm'));
app.use('/api/inventory', authenticate, denyCashier, require('./routes/inventory'));
app.use('/api/rentals', authenticate, denyCashier, requireModule('rentals'), require('./routes/rentals'));
app.use('/api/finance', authenticate, denyCashier, require('./routes/finance'));
app.use('/api/retail', authenticate, requireModule('retail'), require('./routes/retail'));
app.use('/api/payroll', authenticate, denyCashier, requireModule('payroll'), require('./routes/payroll'));
app.use('/api', authenticate, require('./routes/apiRoutes'));
app.use('/api/invoices', authenticate, denyCashier, require('./routes/invoice'));
app.use('/api/dashboard', authenticate, denyCashier, require('./routes/dashboard'));
app.use('/api/customers', authenticate, require('./routes/customers'));
app.use('/api/expenses', authenticate, denyCashier, require('./routes/expenses'));
app.use('/api/suppliers', authenticate, denyCashier, require('./routes/suppliers'));
app.use('/api/reports', authenticate, denyCashier, require('./routes/reports'));
app.use('/api/subscription', authenticate, denyCashier, require('./routes/subscription'));

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'BiasharaOS', timestamp: new Date().toISOString() });
});

// Error handler must be last
app.use(errorHandler);

// ====================== CRON JOBS ======================
cron.schedule('0 9 25 * *', () => {
  logger.info('Running rent reminders');
  require('./modules/rentals/rentReminders').sendRentReminders();
});

// ====================== START SERVER ======================
const PORT = process.env.PORT || 3001;
ensureBundleCatalog()
  .catch(err => logger.error('Bundle catalog seed failed: ' + err.message))
  .finally(() => {
    app.listen(PORT, '0.0.0.0', () => {
      logger.info(`BiasharaOS API running on http://localhost:${PORT}`);
    });
  });
