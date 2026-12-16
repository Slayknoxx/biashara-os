const express = require('express');
const router = express.Router();
const { stkPush } = require('../integrations/mpesa/mpesa');
const {
  prisma,
  LEGACY_PLAN_BUNDLES,
  MULTI_BUNDLE_DISCOUNT,
  getTenantAccess,
  findActiveBundles,
  priceBundles,
  deriveLegacyPlan,
  serializeSubscriptionBundle
} = require('../lib/bundles');

// Legacy names/features shown on the subscription summary; modules are now sold per bundle.
const PLANS = {
  STARTER:    { price: 2500, name: 'Starter',    modules: ['retail'] },
  BUSINESS:   { price: 5500, name: 'Business',   modules: ['retail','payroll','rentals'] },
  ENTERPRISE: { price: 12000, name: 'Enterprise', modules: ['retail','payroll','rentals'] }
};

router.get('/status', async (req, res) => {
  try {
    const access = await getTenantAccess(req.tenant);
    const sub = access.subscription;
    res.json({
      success: true,
      data: {
        ...sub,
        bundles: sub.bundles.filter(sb => sb.bundle.isActive !== false).map(serializeSubscriptionBundle),
        daysLeft: access.daysLeft,
        planDetails: PLANS[sub.plan],
        isExpired: access.isExpired,
        hasAccess: access.hasAccess,
        modules: access.modules,
        discount: MULTI_BUNDLE_DISCOUNT
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Subscribe to one, several, or all bundles at once with a single M-Pesa STK push.
// Body: { bundleIds: [id, ...], phone }  (legacy: { plan, phone })
router.post('/pay', async (req, res) => {
  try {
    const { bundleIds, plan, phone } = req.body || {};

    let selected = [];
    if (Array.isArray(bundleIds) && bundleIds.length > 0) {
      const ids = [...new Set(bundleIds)];
      selected = await prisma.bundle.findMany({
        where: { id: { in: ids }, isActive: true },
        orderBy: { sortOrder: 'asc' }
      });
      if (selected.length !== ids.length) {
        return res.status(400).json({ success: false, error: 'One or more selected bundles are invalid' });
      }
    } else if (plan) {
      const keys = LEGACY_PLAN_BUNDLES[plan];
      if (!keys) return res.status(400).json({ success: false, error: 'Invalid plan' });
      selected = (await findActiveBundles()).filter(b => keys.includes(b.key));
    }

    if (selected.length === 0) {
      return res.status(400).json({ success: false, error: 'Select at least one bundle' });
    }
    if (!phone) {
      return res.status(400).json({ success: false, error: 'Phone number is required' });
    }

    // Subscription revenue is collected by the platform, not the tenant's own shortcode,
    // so new clients can pay before (or without) configuring their own M-Pesa integration.
    const platformShortcode = process.env.MPESA_SUBSCRIPTION_SHORTCODE || process.env.MPESA_SHORTCODE;
    const platformPasskey = process.env.MPESA_SUBSCRIPTION_PASSKEY || process.env.MPESA_PASSKEY;
    if (!platformShortcode || !platformPasskey) {
      return res.status(503).json({ success: false, error: 'Subscription payments are not configured yet. Please contact support.' });
    }

    const quote = priceBundles(selected);
    const legacyPlan = deriveLegacyPlan(selected.map(b => b.key));
    const bundleNames = selected.map(b => b.name).join(' + ');
    const description = quote.discount > 0
      ? `BiasharaOS ${bundleNames} (${Math.round(quote.discountRate * 100)}% off)`
      : `BiasharaOS ${bundleNames}`;

    const result = await stkPush({
      phone,
      amount: quote.total,
      accountRef: 'BIASHARA-' + req.tenant.id.slice(0, 8).toUpperCase(),
      description: description.slice(0, 60),
      shortcode: platformShortcode,
      passkey: platformPasskey
    });

    if (!result.success) {
      return res.status(502).json({ success: false, error: result.error || 'M-Pesa request failed' });
    }

    const now = new Date();
    const end = new Date(now);
    end.setMonth(end.getMonth() + 1);

    await prisma.$transaction(async tx => {
      const subscription = await tx.subscription.upsert({
        where: { tenantId: req.tenant.id },
        create: {
          tenantId: req.tenant.id,
          plan: legacyPlan,
          status: 'ACTIVE',
          trialEndsAt: now,
          currentPeriodStart: now,
          currentPeriodEnd: end
        },
        update: {
          plan: legacyPlan,
          status: 'ACTIVE',
          trialEndsAt: now,
          currentPeriodStart: now,
          currentPeriodEnd: end
        }
      });
      await tx.subscriptionBundle.deleteMany({ where: { subscriptionId: subscription.id } });
      await tx.subscriptionBundle.createMany({
        data: selected.map(b => ({ subscriptionId: subscription.id, bundleId: b.id, priceAtPurchase: b.price }))
      });
      await tx.tenant.update({ where: { id: req.tenant.id }, data: { plan: legacyPlan } });
    });

    res.json({
      success: true,
      checkoutId: result.checkoutRequestId,
      amount: quote.total,
      subtotal: quote.subtotal,
      discount: quote.discount,
      discountRate: quote.discountRate,
      plan: legacyPlan,
      bundles: selected.map(b => ({ id: b.id, key: b.key, name: b.name, price: b.price }))
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
