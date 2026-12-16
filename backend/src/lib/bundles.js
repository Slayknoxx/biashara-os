const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

// Default bundle catalog. Seeded into the Bundle table on boot; the table is the
// source of truth afterwards, so prices/names edited in the DB are not overwritten.
const BUNDLE_CATALOG = [
  {
    key: 'RETAIL',
    name: 'Retail & POS',
    description: 'Point of sale, inventory tracking, receipts and M-Pesa STK payments.',
    price: 2500,
    modules: ['retail'],
    sortOrder: 1
  },
  {
    key: 'PAYROLL',
    name: 'HR & Payroll',
    description: 'Employee records, PAYE/NSSF/SHA payroll and payslips.',
    price: 2000,
    modules: ['payroll'],
    sortOrder: 2
  },
  {
    key: 'RENTALS',
    name: 'Rentals',
    description: 'Property and unit management, leases and automated rent reminders.',
    price: 1500,
    modules: ['rentals'],
    sortOrder: 3
  }
];

// Legacy plan -> bundle keys, used to backfill existing subscriptions.
const LEGACY_PLAN_BUNDLES = {
  STARTER: ['RETAIL'],
  BUSINESS: ['RETAIL', 'PAYROLL', 'RENTALS'],
  ENTERPRISE: ['RETAIL', 'PAYROLL', 'RENTALS']
};

// Subscribers picking this many bundles or more in one checkout get the discount.
const MULTI_BUNDLE_DISCOUNT = { minBundles: 3, rate: 0.10 };

const TRIAL_DAYS = 14;

let catalogReady = null;

async function ensureBundleCatalog() {
  if (!catalogReady) {
    catalogReady = (async () => {
      for (const bundle of BUNDLE_CATALOG) {
        await prisma.bundle.upsert({
          where: { key: bundle.key },
          update: {},
          create: {
            key: bundle.key,
            name: bundle.name,
            description: bundle.description,
            price: bundle.price,
            modules: bundle.modules,
            sortOrder: bundle.sortOrder
          }
        }).catch(err => {
          catalogReady = null;
          throw err;
        });
      }
      // Schools module was removed on this branch; hide its legacy catalog entry.
      await prisma.bundle.updateMany({ where: { key: 'SCHOOLS' }, data: { isActive: false } });
    })();
  }
  return catalogReady;
}

function priceBundles(bundles) {
  const subtotal = bundles.reduce((sum, b) => sum + b.price, 0);
  const discountRate = bundles.length >= MULTI_BUNDLE_DISCOUNT.minBundles ? MULTI_BUNDLE_DISCOUNT.rate : 0;
  const discount = Math.round(subtotal * discountRate);
  return { subtotal, discountRate, discount, total: subtotal - discount, bundleCount: bundles.length };
}

// Keep Tenant.plan / Subscription.plan meaningful for the legacy badge/UI.
function deriveLegacyPlan(bundleKeys) {
  const count = new Set(bundleKeys).size;
  if (count >= 3) return 'ENTERPRISE';
  if (count >= 2) return 'BUSINESS';
  return 'STARTER';
}

function serializeSubscriptionBundle(sb) {
  return {
    id: sb.bundle.id,
    key: sb.bundle.key,
    name: sb.bundle.name,
    description: sb.bundle.description,
    price: sb.bundle.price,
    modules: sb.bundle.modules,
    sortOrder: sb.bundle.sortOrder,
    priceAtPurchase: sb.priceAtPurchase
  };
}

async function findActiveBundles() {
  await ensureBundleCatalog();
  return prisma.bundle.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } });
}

// Returns the tenant's subscription, creating a trial (all bundles) or backfilling
// an existing legacy subscription that has no bundle rows yet.
async function ensureTenantSubscription(tenant) {
  const allBundles = await findActiveBundles();
  const include = { bundles: { include: { bundle: true } } };

  let sub = await prisma.subscription.findUnique({ where: { tenantId: tenant.id }, include });

  if (!sub) {
    const now = new Date();
    const trialEnd = new Date(tenant.createdAt || now);
    trialEnd.setDate(trialEnd.getDate() + TRIAL_DAYS);
    try {
      sub = await prisma.subscription.create({
        data: {
          tenantId: tenant.id,
          plan: tenant.plan || 'STARTER',
          status: 'TRIAL',
          trialEndsAt: trialEnd,
          currentPeriodStart: tenant.createdAt || now,
          currentPeriodEnd: trialEnd,
          bundles: {
            create: allBundles.map(b => ({ bundleId: b.id, priceAtPurchase: b.price }))
          }
        },
        include
      });
    } catch (err) {
      // Another concurrent request created it first.
      if (err.code === 'P2002') {
        sub = await prisma.subscription.findUnique({ where: { tenantId: tenant.id }, include });
      } else {
        throw err;
      }
    }
  }

  if (sub && sub.bundles.length === 0) {
    // Active legacy subscriptions keep the bundles their old plan covered.
    // Legacy trials get every bundle, matching the new all-bundles trial.
    const keys = sub.status === 'TRIAL'
      ? allBundles.map(b => b.key)
      : (LEGACY_PLAN_BUNDLES[sub.plan] || ['RETAIL']);
    const chosen = allBundles.filter(b => keys.includes(b.key));
    if (chosen.length) {
      await prisma.subscriptionBundle.createMany({
        data: chosen.map(b => ({ subscriptionId: sub.id, bundleId: b.id, priceAtPurchase: b.price })),
        skipDuplicates: true
      });
      sub = await prisma.subscription.findUnique({ where: { tenantId: tenant.id }, include });
    }
  }

  return sub;
}

function computeAccess(sub) {
  const now = new Date();
  const periodEnd = new Date(sub.currentPeriodEnd);
  const daysLeft = Math.max(0, Math.ceil((periodEnd - now) / 86400000));
  const isExpired = daysLeft === 0 && sub.status !== 'ACTIVE';
  const hasAccess = sub.status === 'ACTIVE' || (sub.status === 'TRIAL' && !isExpired);
  const bundles = sub.bundles.filter(sb => sb.bundle.isActive !== false).map(sb => sb.bundle);
  const modules = hasAccess ? [...new Set(bundles.flatMap(b => b.modules || []))] : [];
  return { daysLeft, isExpired, hasAccess, modules, bundles };
}

async function getTenantAccess(tenant) {
  const subscription = await ensureTenantSubscription(tenant);
  return { subscription, ...computeAccess(subscription) };
}

module.exports = {
  prisma,
  BUNDLE_CATALOG,
  LEGACY_PLAN_BUNDLES,
  MULTI_BUNDLE_DISCOUNT,
  TRIAL_DAYS,
  ensureBundleCatalog,
  findActiveBundles,
  ensureTenantSubscription,
  computeAccess,
  getTenantAccess,
  priceBundles,
  deriveLegacyPlan,
  serializeSubscriptionBundle
};
