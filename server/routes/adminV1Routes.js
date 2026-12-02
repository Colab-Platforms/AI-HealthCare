const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { protect, authorize } = require('../middleware/auth');
const { enforce } = require('../middleware/rbac');
const ApprovalRequest = require('../models/ApprovalRequest');
const AdminAuditLog = require('../models/AdminAuditLog');
const engine = require('../services/approvalEngine');
const { MATRIX } = require('../config/permissions');
const analytics = require('../controllers/adminAnalyticsController');
const User = require('../models/User');
const { logAudit } = require('../services/auditService');

// Shared by Admin, Tech Admin and Super Admin panels. Role checks run here, on the server.
router.use(protect, authorize('admin', 'takeadmin', 'superadmin'));

const wrap = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
};

// What the signed-in role may do; the frontend uses this to build navigation only.
router.get('/me/permissions', (req, res) => {
  const out = {};
  Object.entries(MATRIX).forEach(([m, roles]) => {
    if (roles[req.user.role]) out[m] = roles[req.user.role];
  });
  res.json({ role: req.user.role, permissions: out });
});

// ---- Approval requests -------------------------------------------------
router.post('/requests', enforce('approvals', 'CREATE'), wrap((req) => {
  const { module, recordId, action, newValue, reason, priority } = req.body;
  return engine.submit(req.user, { module, recordId, action, newValue, reason, priority, httpReq: req });
}));

router.get('/requests', enforce('approvals', 'VIEW'), wrap(async (req) => {
  const q = {};
  if (req.user.role !== 'superadmin') q.requesterId = req.user._id; // non-approvers see only their own
  if (req.query.status) q.status = req.query.status;
  if (req.query.module) q.module = req.query.module;
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(parseInt(req.query.limit, 10) || 20, 100);
  const [items, total] = await Promise.all([
    ApprovalRequest.find(q).sort({ submittedAt: -1 }).skip((page - 1) * limit).limit(limit)
      .populate('requesterId', 'name role').lean(),
    ApprovalRequest.countDocuments(q),
  ]);
  return { items, total, page, limit };
}));

router.get('/requests/:id', enforce('approvals', 'VIEW'), wrap(async (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw Object.assign(new Error('Invalid id'), { status: 400 });
  const doc = await ApprovalRequest.findById(req.params.id).populate('requesterId', 'name role').lean();
  if (!doc) throw Object.assign(new Error('Request not found'), { status: 404 });
  const ownerId = String(doc.requesterId?._id || doc.requesterId);
  if (req.user.role !== 'superadmin' && ownerId !== String(req.user._id)) {
    throw Object.assign(new Error('Not your request'), { status: 403 });
  }
  return doc;
}));

router.post('/requests/:id/cancel', enforce('approvals', 'CREATE'), wrap((req) => engine.cancel(req.user, req.params.id, req)));
router.post('/requests/:id/approve', enforce('approvals', 'APPROVE'), wrap((req) => engine.approve(req.user, req.params.id, req.body.comment, req)));
router.post('/requests/:id/reject', enforce('approvals', 'APPROVE'), wrap((req) => engine.reject(req.user, req.params.id, req.body.comment, req)));
router.post('/requests/:id/request-changes', enforce('approvals', 'APPROVE'), wrap((req) => engine.requestChanges(req.user, req.params.id, req.body.comment, req)));

// ---- Analytics (group totals only; groups under 10 users are hidden) -----
router.get('/analytics/platform', enforce('user_analytics', 'VIEW'), analytics.platform);
router.get('/analytics/retention', enforce('user_analytics', 'VIEW'), analytics.retention);
router.get('/analytics/features', enforce('user_analytics', 'VIEW'), analytics.features);
router.get('/analytics/regional', enforce('regional', 'VIEW'), analytics.regional);
router.get('/analytics/behaviour', enforce('user_analytics', 'VIEW'), analytics.behaviour);

// ---- Admin accounts (Super Admin only) ------------------------------------
const STAFF = ['admin', 'takeadmin', 'superadmin'];
router.get('/admins', enforce('admin_management', 'VIEW'), wrap(async () => {
  const items = await User.find({ role: { $in: STAFF } }).select('name email role isActive createdAt').sort({ createdAt: -1 }).lean();
  return { items };
}));

router.post('/admins', enforce('admin_management', 'CREATE'), wrap(async (req) => {
  const { name, email, password, role } = req.body || {};
  if (!['admin', 'takeadmin'].includes(role)) {
    throw Object.assign(new Error('Only Admin and Tech Admin can be created here. A Super Admin needs a second Super Admin to confirm.'), { status: 400 });
  }
  const mail = String(email || '').trim().toLowerCase();
  if (!name || !String(name).trim()) throw Object.assign(new Error('Name is required'), { status: 400 });
  if (!/^\S+@\S+\.\S+$/.test(mail)) throw Object.assign(new Error('Valid email is required'), { status: 400 });
  if (!password || String(password).length < 8) throw Object.assign(new Error('Password must be at least 8 characters'), { status: 400 });
  if (await User.findOne({ email: mail })) throw Object.assign(new Error('An account with this email already exists'), { status: 409 });
  const u = await User.create({
    name: String(name).trim(), email: mail, password, role,
    isActive: true, isEmailVerified: true, privacyPolicyAccepted: true, authProvider: 'local',
  });
  await logAudit(req, { action: 'create:admin', module: 'admin_management', recordId: String(u._id), newValue: { email: mail, role }, reason: 'Admin account created' });
  return { _id: u._id, name: u.name, email: u.email, role: u.role, isActive: u.isActive };
}));

router.patch('/admins/:id', enforce('admin_management', 'EDIT'), wrap(async (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw Object.assign(new Error('Invalid id'), { status: 400 });
  if (String(req.params.id) === String(req.user._id)) throw Object.assign(new Error('You cannot change your own account here'), { status: 403 });
  const u = await User.findById(req.params.id);
  if (!u || !STAFF.includes(u.role)) throw Object.assign(new Error('Admin account not found'), { status: 404 });
  if (u.role === 'superadmin') throw Object.assign(new Error('Super Admin accounts need a second Super Admin to change'), { status: 403 });
  const set = {};
  if (typeof req.body.isActive === 'boolean') set.isActive = req.body.isActive;
  if (['admin', 'takeadmin'].includes(req.body.role)) set.role = req.body.role;
  if (!Object.keys(set).length) throw Object.assign(new Error('Nothing to change'), { status: 400 });
  const old = { role: u.role, isActive: u.isActive };
  await User.updateOne({ _id: u._id }, { $set: set });
  await logAudit(req, { action: 'update:admin', module: 'admin_management', recordId: String(u._id), oldValue: old, newValue: set, reason: 'Admin account changed' });
  return { ok: true };
}));

// ---- Notifications to user segments (Take / Take+ / all) ------------------
const notify = require('../controllers/adminNotificationController');
router.get('/notifications/audience', enforce('notifications', 'CREATE'), wrap(() => notify.audience()));
router.post('/notifications/send', enforce('notifications', 'CREATE'), wrap((req) => notify.send(req)));

// ---- Audit log (read-only; there is deliberately no write/delete route) --
router.get('/audit-logs', enforce('audit_logs', 'VIEW'), wrap(async (req) => {
  const q = {};
  if (req.query.mine === 'true') q.actorId = req.user._id; // optional: only my own activity
  ['module', 'action', 'actorRole', 'result'].forEach((k) => { if (req.query[k]) q[k] = req.query[k]; });
  if (req.query.from || req.query.to) {
    q.at = {};
    if (req.query.from) q.at.$gte = new Date(req.query.from);
    if (req.query.to) q.at.$lte = new Date(req.query.to);
  }
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
  const [items, total] = await Promise.all([
    AdminAuditLog.find(q).sort({ at: -1 }).skip((page - 1) * limit).limit(limit).populate('actorId', 'name email').lean(),
    AdminAuditLog.countDocuments(q),
  ]);
  return { items, total, page, limit };
}));

module.exports = router;
