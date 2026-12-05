const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/auth');
const {
  getAllUsers, getUserDetails, updateUserStatus, updateUserRole, impersonateUser,
  getAllReports, getReportStats, getUniqueReportUsers,
  getDeficiencyRules, createDeficiencyRule, updateDeficiencyRule, deleteDeficiencyRule,
  getSupplementMappings, createSupplementMapping, updateSupplementMapping, deleteSupplementMapping,
  getDietPlanTemplates, createDietPlanTemplate, updateDietPlanTemplate, approveDietPlanTemplate, deleteDietPlanTemplate,
  getAllDoctors, approveDoctor, rejectDoctor, createDoctor, updateDoctor, deleteDoctor, toggleDoctorVisibility,
  getAllCachedFoods, createCachedFood, updateCachedFood, deleteCachedFood, bulkCreateCachedFood,
  deleteUser, getFilteredUsers
} = require('../controllers/adminController');
const { getDoctorScheduleOverview } = require('../controllers/doctorController');
const {
  getSubscribers, getPayments, getRevenueSummary, overrideSubscription, getPaymentInvoice
} = require('../controllers/adminSubscriptionController');
const {
  getSummary, getCostOverTime, getByFeature, getByModel,
  getByUser, getLogs, getCacheStats, getBudgetStatus
} = require('../controllers/usageController');
const { getVersionConfig, pushVersionUpdate } = require('../controllers/appVersionController');

// All routes require admin or superadmin role
// Tech Admin (role 'takeadmin'): read-only on these lists, plus direct edit/delete on the food database.
const TECH_ADMIN_READ = /^\/(users|reports|food-cache|activity)(\/|$)/;
router.use(protect, (req, res, next) => {
  if (req.user && req.user.role === 'takeadmin' && req.method === 'GET' && TECH_ADMIN_READ.test(req.path)) return next();
  if (req.user && req.user.role === 'takeadmin' && /^\/food-cache(\/|$)/.test(req.path)) return next(); // direct food edits (no approval)
  return authorize('admin', 'superadmin')(req, res, next);
});

// Audit trail: every create / edit / delete by Admin, Tech Admin or Super Admin is recorded.
const { logAudit } = require('../services/auditService');
const SENSITIVE = /pass|token|secret|otp/i;
const scrub = (v, depth = 0) => {
  if (v == null || typeof v !== 'object') return typeof v === 'string' && v.length > 300 ? v.slice(0, 300) + '…' : v;
  if (depth > 2) return '[nested]';
  if (Array.isArray(v)) return v.length > 20 ? `[${v.length} items]` : v.map((x) => scrub(x, depth + 1));
  return Object.fromEntries(Object.entries(v).slice(0, 40).map(([k, x]) => [k, SENSITIVE.test(k) ? '[hidden]' : scrub(x, depth + 1)]));
};
router.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  res.on('finish', () => {
    const ok = res.statusCode < 400;
    const seg = (req.path.split('/')[1] || 'admin').replace(/-/g, '_');
    const verb = { POST: 'create', PUT: 'edit', PATCH: 'edit', DELETE: 'delete' }[req.method] || req.method.toLowerCase();
    logAudit(req, {
      action: verb,
      module: seg,
      recordId: req.params?.id || req.path.split('/')[2],
      newValue: req.method === 'DELETE' ? undefined : scrub(req.body),
      reason: `${req.method} ${req.originalUrl.split('?')[0]}`,
      result: ok ? 'success' : (res.statusCode === 403 ? 'blocked' : 'failed'),
    });
  });
  next();
});

// 🏓 Internal Router Ping (debugging aid — now behind the auth gate above)
router.get('/ping-internal', (req, res) => {
  res.json({ status: 'admin-router-active', msg: 'Admin Router is correctly mounted and receiving traffic!' });
});

// 📱 App version-gate push — pure config write, app detects it on next launch
router.get('/app-version', getVersionConfig);
router.post('/app-version/push', pushVersionUpdate);

// Dashboard & Stats
router.get('/stats', getReportStats);

// Subscription Management
router.get('/subscriptions', getSubscribers);
router.get('/subscriptions/payments', getPayments);
router.get('/subscriptions/payments/:paymentId/invoice', getPaymentInvoice);
router.get('/subscriptions/revenue', getRevenueSummary);
router.patch('/subscriptions/:userId/override', authorize('superadmin'), overrideSubscription);

// User Management
router.get('/users', getAllUsers);
router.get('/users/filter/advanced', getFilteredUsers);
router.get('/users/:id', getUserDetails);
router.patch('/users/:id/status', authorize('superadmin'), updateUserStatus);
router.patch('/users/:id/role', authorize('superadmin'), updateUserRole);
router.post('/users/:id/impersonate', authorize('superadmin'), impersonateUser);
router.delete('/users/:id', authorize('superadmin'), deleteUser);

// Report Oversight
router.get('/reports', getAllReports);
router.get('/reports/users/unique', getUniqueReportUsers);

// Deficiency Rules
router.get('/deficiency-rules', getDeficiencyRules);
router.post('/deficiency-rules', createDeficiencyRule);
router.put('/deficiency-rules/:id', updateDeficiencyRule);
router.delete('/deficiency-rules/:id', deleteDeficiencyRule);

// Supplement Mappings
router.get('/supplements', getSupplementMappings);
router.post('/supplements', createSupplementMapping);
router.put('/supplements/:id', updateSupplementMapping);
router.delete('/supplements/:id', deleteSupplementMapping);

// Diet Plan Templates
router.get('/diet-plans', getDietPlanTemplates);
router.post('/diet-plans', createDietPlanTemplate);
router.put('/diet-plans/:id', updateDietPlanTemplate);
router.patch('/diet-plans/:id/approve', approveDietPlanTemplate);
router.delete('/diet-plans/:id', deleteDietPlanTemplate);

// Doctor Management & Approval
router.get('/doctors', getAllDoctors);
router.post('/doctors', createDoctor);
router.put('/doctors/:id', updateDoctor);
router.patch('/doctors/:id/approve', approveDoctor);
router.patch('/doctors/:id/reject', rejectDoctor);
router.patch('/doctors/:id/visibility', toggleDoctorVisibility);
router.get('/doctors/:id/schedule-overview', getDoctorScheduleOverview);
router.delete('/doctors/:id', deleteDoctor);

// Food Cache Management
router.get('/food-cache', getAllCachedFoods);
router.post('/food-cache/bulk', bulkCreateCachedFood);
router.post('/food-cache', createCachedFood);
router.put('/food-cache/:id', updateCachedFood);
// 'Clear All' removed: bulk food deletion must go through an approval request.
router.delete('/food-cache/:id', deleteCachedFood);

// Food reference DB review: ai_pending queue, edit/approve/reject/merge (docs/FOOD_DB_FLOW.md 8.4)
router.use('/foods', require('./adminFoodRoutes'));

// Claude AI Usage & Cost Tracking
router.get('/usage/summary',        getSummary);
router.get('/usage/cost-over-time', getCostOverTime);
router.get('/usage/by-feature',     getByFeature);
router.get('/usage/by-model',       getByModel);
router.get('/usage/by-user',        getByUser);
router.get('/usage/logs',           getLogs);
router.get('/usage/cache-stats',    getCacheStats);
router.get('/usage/budget',         getBudgetStatus);

module.exports = router;
