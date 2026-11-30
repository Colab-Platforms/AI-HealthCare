/**
 * Content-team notifications: copy, helpers, and claim-first dedupe.
 * NudgeLog / fcmService / FoodLog / NotificationPreference are stubbed; no DB or FCM.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const pushes = [];
const fcm = require('../services/fcmService');
fcm.sendToUser = async (userId, payload) => { pushes.push({ userId: String(userId), ...payload }); return { success: true }; };

const NudgeLog = require('../models/NudgeLog');
const claimed = new Set();
NudgeLog.create = async (doc) => {
    const key = `${doc.userId}:${doc.type}:${doc.periodKey}`;
    if (claimed.has(key)) { const e = new Error('dup'); e.code = 11000; throw e; }
    claimed.add(key);
    return { _id: key, ...doc };
};
NudgeLog.updateOne = async () => ({});

const FoodLog = require('../models/FoodLog');
const NotificationPreference = require('../models/NotificationPreference');
const lean = (v) => ({ sort: () => ({ select: () => ({ lean: async () => v }) }), select: () => ({ lean: async () => v }) });
let lastMeal = null;
FoodLog.findOne = () => lean(lastMeal);
NotificationPreference.findOne = () => lean({ timezone: 'Asia/Kolkata' });

const svc = require('../services/lifecycleNotificationService');
const { toMgdl, isAfterMeal, cleanMarkerName, getAbnormalMarkers, istDayKey } = svc._internal;

const reset = () => { pushes.length = 0; claimed.clear(); lastMeal = null; };

test('helpers', () => {
    assert.equal(toMgdl(10, 'mmol/L'), 180);
    assert.equal(toMgdl(150, 'mg/dL'), 150);
    assert.equal(isAfterMeal('after-meal'), true);
    assert.equal(isAfterMeal('post-meal'), true);
    assert.equal(isAfterMeal('fasting'), false);
    assert.equal(isAfterMeal('pre-meal'), false);
    assert.equal(cleanMarkerName('MCV (Mean Corpuscular Volume)'), 'MCV');
    assert.deepEqual(getAbnormalMarkers({ aiAnalysis: { metrics: { Iron: { status: 'low' }, HDL: { status: 'normal' } } } }), ['Iron']);
    assert.equal(istDayKey(new Date('2026-11-28T19:00:00Z')), '2026-11-29'); // 00:30 IST next day
});

test('copy matches the content set', () => {
    assert.deepEqual(svc.COPY.retest({ months: 1, marker: 'HbA1c' }), { title: 'Time to recheck', body: "It's been 1 month since your last HbA1c test." });
    assert.equal(svc.COPY.retest({ months: 3, marker: 'HbA1c' }).body, "It's been 3 months since your last HbA1c test.");
    assert.equal(svc.COPY.report_attention({ marker: 'Ferritin' }).title, 'Ferritin needs attention');
    assert.equal(svc.COPY.score_up({ points: 6 }).body, "Up 6 points. Whatever you're doing, keep doing it.");
});

test('glucose spike: only recent after-meal readings above 180, once per reading', async () => {
    reset();
    lastMeal = { mealType: 'lunch' };
    const base = { userId: 'u1', unit: 'mg/dL', recordedAt: new Date() };
    await svc.notifyGlucoseReading({ ...base, _id: 'm1', value: 150, readingContext: 'after-meal' });
    await svc.notifyGlucoseReading({ ...base, _id: 'm2', value: 210, readingContext: 'fasting' });
    await svc.notifyGlucoseReading({ ...base, _id: 'm3', value: 210, readingContext: 'after-meal', recordedAt: new Date(Date.now() - 6 * 3600e3) });
    assert.equal(pushes.length, 0);

    await svc.notifyGlucoseReading({ ...base, _id: 'm4', value: 210, readingContext: 'after-meal' });
    await svc.notifyGlucoseReading({ ...base, _id: 'm4', value: 210, readingContext: 'after-meal' }); // retry
    assert.equal(pushes.length, 1);
    assert.match(pushes[0].title, /^Glucose spike at \d{1,2}:\d{2} (AM|PM)$/);
    assert.equal(pushes[0].body, '210 mg/dL after lunch. See what drove it.');
    assert.equal(pushes[0].data.type, 'glucose_spike');
});

test('report ready: marker push when out of range, decoded otherwise', async () => {
    reset();
    await svc.notifyReportReady('u1', { _id: 'r1', aiAnalysis: { metrics: { 'LDL Cholesterol': { status: 'high' } } } });
    await svc.notifyReportReady('u1', { _id: 'r2', aiAnalysis: { metrics: { HDL: { status: 'normal' } } } });
    assert.equal(pushes[0].title, 'LDL Cholesterol needs attention');
    assert.equal(pushes[1].title, 'Your report is decoded');
});

test('streak and TAKE+ welcome push only once', async () => {
    reset();
    await svc.notifyStreakMilestone('u1', 7);
    await svc.notifyStreakMilestone('u1', 7);
    await svc.notifyTakePlusWelcome('u1');
    await svc.notifyTakePlusWelcome('u1');
    assert.deepEqual(pushes.map((p) => p.title), ['7 days straight', 'Welcome to TAKE+']);
});

test('vault upload copy for one and many files', async () => {
    reset();
    await svc.notifyVaultUpload('u1', [{ title: 'Lipid Profile' }]);
    await svc.notifyVaultUpload('u1', [{ title: 'A' }, { title: 'B' }]);
    assert.equal(pushes[0].body, 'Lipid Profile is secure and ready whenever you need it.');
    assert.equal(pushes[1].body, '2 files are secure and ready whenever you need them.');
});
