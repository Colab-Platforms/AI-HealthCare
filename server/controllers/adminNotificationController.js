/**
 * Admin-triggered notifications to a user segment.
 *   Take users  = customers WITHOUT an active Take+ plan
 *   Take+ users = customers with an active paid plan (take_plus, plus legacy premium/basic)
 *   All users   = every customer
 * Staff accounts (admin / takeadmin / superadmin) are never recipients.
 * Each recipient gets an in-app notification record AND a push (FCM) to their devices.
 */
const mongoose = require('mongoose');
const User = require('../models/User');
const Notification = require('../models/Notification');
const { sendToMultipleUsers } = require('../services/fcmService');
const { logAudit } = require('../services/auditService');

const STAFF = ['admin', 'takeadmin', 'superadmin'];
const PAID_PLANS = ['take_plus', 'premium', 'basic'];
const MAX_SEGMENT_SEND = 20000;

const base = { role: { $nin: STAFF }, isActive: { $ne: false } };
const paid = { 'subscription.plan': { $in: PAID_PLANS }, 'subscription.status': { $in: ['active', 'past_due'] } };

const SEGMENTS = {
  take: { label: 'Take users', filter: { ...base, $nor: [paid] } },
  take_plus: { label: 'Take+ users', filter: { ...base, ...paid } },
  all: { label: 'All users', filter: { ...base } },
};

const httpError = (status, message) => Object.assign(new Error(message), { status });

const ALLOWED_LINKS = ['', '/dashboard', '/shop', '/subscription', '/nutrition', '/medical-vault', '/diet-plan'];

const clean = (body = {}) => {
  const title = String(body.title || '').trim();
  const message = String(body.message || '').trim();
  const actionUrl = String(body.actionUrl || '').trim();
  if (!title) throw httpError(400, 'Title is required');
  if (title.length > 65) throw httpError(400, 'Title must be 65 characters or fewer');
  if (!message) throw httpError(400, 'Message is required');
  if (message.length > 240) throw httpError(400, 'Message must be 240 characters or fewer');
  if (!ALLOWED_LINKS.includes(actionUrl)) throw httpError(400, 'Unsupported link');
  return { title, message, actionUrl };
};

/** GET /notifications/audience  -> user counts per segment (counts only) */
exports.audience = async () => {
  const entries = await Promise.all(Object.entries(SEGMENTS).map(async ([key, s]) => [key, await User.countDocuments(s.filter)]));
  const counts = Object.fromEntries(entries);
  return { segments: Object.entries(SEGMENTS).map(([key, s]) => ({ key, label: s.label, count: counts[key] })) };
};

/** POST /notifications/send { segment, title, message, actionUrl, testOnly } */
exports.send = async (req) => {
  const { segment, testOnly } = req.body || {};
  const content = clean(req.body);
  const seg = SEGMENTS[segment];
  if (!seg && !testOnly) throw httpError(400, 'Choose who should receive this');

  let userIds;
  if (testOnly) {
    userIds = [req.user._id];
  } else {
    const rows = await User.find(seg.filter).select('_id').limit(MAX_SEGMENT_SEND + 1).lean();
    if (rows.length > MAX_SEGMENT_SEND) throw httpError(400, `Audience is larger than ${MAX_SEGMENT_SEND}. Ask a developer to run this send.`);
    userIds = rows.map((r) => r._id);
  }
  if (!userIds.length) throw httpError(400, 'No users in this audience');

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 864e5);
  let saved = 0;
  for (let i = 0; i < userIds.length; i += 500) {
    const chunk = userIds.slice(i, i + 500).map((userId) => ({
      userId,
      type: 'health_insight', // reuse an existing type so every app version can render it
      title: content.title,
      message: content.message,
      priority: 'medium',
      actionUrl: content.actionUrl || undefined,
      metadata: { source: 'admin_broadcast', segment: testOnly ? 'test' : segment, sentBy: String(req.user._id) },
      expiresAt,
    }));
    const res = await Notification.insertMany(chunk, { ordered: false });
    saved += res.length;
  }

  const push = await sendToMultipleUsers(userIds, {
    title: content.title,
    body: content.message,
    data: { type: 'health_insight', actionUrl: content.actionUrl || '', source: 'admin_broadcast' },
  });

  await logAudit(req, {
    action: testOnly ? 'send_test_notification' : 'send_notification',
    module: 'notifications',
    newValue: { segment: testOnly ? 'test' : segment, title: content.title, message: content.message, actionUrl: content.actionUrl, recipients: userIds.length, pushDelivered: push.succeeded || 0 },
    reason: testOnly ? 'Test to self' : `Sent to ${seg.label}`,
    result: 'success',
  });

  return {
    ok: true,
    audience: testOnly ? 'Only you (test)' : seg.label,
    recipients: userIds.length,
    inAppSaved: saved,
    pushDelivered: push.succeeded || 0,
    pushDevices: push.total || 0,
    pushNote: push.total ? undefined : 'No push sent: users had no registered devices, or push is not configured on this server. In-app notifications were still saved.',
  };
};
