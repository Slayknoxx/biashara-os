const { getTenantAccess } = require('../lib/bundles');

// Blocks access to a module route when none of the tenant's active subscription
// bundles include that module (e.g. the payroll bundle isn't purchased).
function requireModule(moduleKey) {
  return async (req, res, next) => {
    try {
      const access = await getTenantAccess(req.tenant);
      if (access.modules.includes(moduleKey)) return next();
      return res.status(403).json({
        success: false,
        code: 'BUNDLE_REQUIRED',
        module: moduleKey,
        error: `Your subscription does not include the ${moduleKey} bundle. Add it under Settings → Billing & Plan.`
      });
    } catch (err) {
      next(err);
    }
  };
}

module.exports = { requireModule };
