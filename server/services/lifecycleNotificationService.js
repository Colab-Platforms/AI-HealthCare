// Push notifications added from the content team's notification set (Nov 2026):
// glucose, Medical Vault, reports, streaks, onboarding and TAKE+.
//
// Everything that must reach a user at most once (per day, per report, ever)
// goes through sendOnce(), which claims a unique NudgeLog row BEFORE pushing —
// the same claim-first pattern the nudge cron uses, so a retry, an overlapping
// cron run or a second instance loses the claim and sends nothing.
//
// Every entry point here is best-effort: it logs and returns, never throws,
// so a push problem can't fail the request or cron that triggered it.

const NudgeLog = require('../models/NudgeLog');
const HealthMetric = require('../models/HealthMetric');
const HealthReport = require('../models/HealthReport');
const FoodLog = require('../models/FoodLog');
const User = require('../models/User');
const WearableData = require('../models/WearableData');
const NotificationPreference = require('../models/NotificationPreference');
const { sendToUser } = require('./fcmService');

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000; // IST has no DST, so a fixed offset is exact

// Glucose thresholds (mg/dL), standard ADA targets.
const GLUCOSE_LOW = 70;
const GLUCOSE_HIGH = 180;
const MMOL_TO_MGDL = 18;

// A spike push only for a reading taken recently — a back-dated entry for last
// week is not something to alert on now.
const SPIKE_MAX_AGE_MS = 3 * 60 * 60 * 1000;
const MEAL_LOOKBACK_MS = 4 * 60 * 60 * 1000;

// Retest: monthly after the report, at most this many times.
const RETEST_MAX_MONTHS = 6;
const RETEST_MIN_UPLOAD_AGE_MS = 28 * DAY_MS; // don't fire the day an old report is uploaded

// ── Pure helpers ─────────────────────────────────────────────────────────────

const istDayStart = (date = new Date()) =>
    new Date(Math.floor((date.getTime() + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS);

const istDayKey = (date = new Date()) => new Date(istDayStart(date).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

const toMgdl = (value, unit) => {
    const v = Number(value);
    if (!Number.isFinite(v)) return null;
    return /mmol/i.test(unit || '') ? Math.round(v * MMOL_TO_MGDL) : Math.round(v);
};

// "after-meal", "post-meal", "after_meal", "postprandial", "pp"
const isAfterMeal = (readingContext) => /^(after|post)[-_ ]?meal$|postprandial|^pp$/i.test(String(readingContext || '').trim());

// "MCV (Mean Corpuscular Volume)" -> "MCV"
const cleanMarkerName = (name) => String(name || '').replace(/\s*\(.*\)\s*$/, '').trim();

const getAbnormalMarkers = (report) =>
    Object.entries(report?.aiAnalysis?.metrics || {})
        .filter(([, m]) => m?.status === 'high' || m?.status === 'low')
        .map(([name]) => cleanMarkerName(name))
        .filter(Boolean);

const formatClock = (date, timeZone) => {
    try {
        return new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true }).format(date);
    } catch {
        return new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).format(date);
    }
};

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// ── Copy ─────────────────────────────────────────────────────────────────────

const COPY = {
    glucose_spike: ({ time, value, meal }) => ({ title: `Glucose spike at ${time}`, body: `${value} mg/dL after ${meal}. See what drove it.` }),
    glucose_steady: () => ({ title: 'Steady all day', body: 'Your glucose held in range. That\'s what good fuel looks like.' }),
    glucose_missing: () => ({ title: 'Missing a reading', body: 'Log today\'s glucose to see how food moves you.' }),
    vault_upload: ({ name, count }) => (count > 1
        ? { title: 'Saved to your Vault', body: `${count} files are secure and ready whenever you need them.` }
        : { title: 'Saved to your Vault', body: `${name} is secure and ready whenever you need it.` }),
    report_attention: ({ marker }) => ({ title: `${marker} needs attention`, body: 'It\'s outside the healthy range. Tap to understand why.' }),
    report_ready: () => ({ title: 'Your report is decoded', body: 'Every marker, explained. Tap to see what it means.' }),
    retest: ({ months, marker }) => ({ title: 'Time to recheck', body: `It's been ${plural(months, 'month', 'months')} since your last ${marker} test.` }),
    streak_7: () => ({ title: '7 days straight', body: 'A week of logging. Patterns start showing now.' }),
    streak_30: () => ({ title: '30 days in', body: 'Your data now knows you better than any single check-up.' }),
    score_up: ({ points }) => ({ title: 'Your score climbed', body: `Up ${points} points. Whatever you're doing, keep doing it.` }),
    onboarding_d1: () => ({ title: 'Welcome to TAKE', body: 'Start with one report. We\'ll decode the rest.' }),
    onboarding_d2: () => ({ title: 'Your first report is waiting', body: 'Upload a PDF and see every marker in plain words.' }),
    onboarding_d3: () => ({ title: 'Connect your watch', body: 'Sleep and movement make your picture complete.' }),
    takeplus_welcome: () => ({ title: 'Welcome to TAKE+', body: 'Everything unlocked. Your health, fully decoded.' }),
};

// FCM data values must all be strings.
const stringData = (data) => Object.fromEntries(Object.entries(data).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));

// ── Sending ──────────────────────────────────────────────────────────────────

// Claim (userId, type, periodKey) first, then push. Returns true only if this
// call sent it. A duplicate claim (11000) means it was already sent.
const sendOnce = async (userId, type, periodKey, { title, body, data = {}, reportId } = {}) => {
    let claim;
    try {
        claim = await NudgeLog.create({ userId, type, periodKey: String(periodKey), reportId, delivered: false });
    } catch (e) {
        if (e.code !== 11000) console.error(`[Lifecycle] claim failed (${type}, user ${userId}):`, e.message);
        return false;
    }
    try {
        const result = await sendToUser(userId, { title, body, data: stringData({ type, ...data }) });
        await NudgeLog.updateOne({ _id: claim._id }, { title, body, delivered: Boolean(result?.success) });
        return Boolean(result?.success);
    } catch (e) {
        console.error(`[Lifecycle] push failed (${type}, user ${userId}):`, e.message);
        return false;
    }
};

const sendPlain = async (userId, type, { title, body, data = {} }) => {
    try {
        await sendToUser(userId, { title, body, data: stringData({ type, ...data }) });
    } catch (e) {
        console.error(`[Lifecycle] push failed (${type}, user ${userId}):`, e.message);
    }
};

// ── Event triggers ───────────────────────────────────────────────────────────

// Called after a blood_sugar reading is saved. Pushes only for an after-meal
// reading above the high threshold, taken within the last few hours.
const notifyGlucoseReading = async ({ _id, userId, value, unit, readingContext, recordedAt }) => {
    try {
        if (!isAfterMeal(readingContext)) return;
        const mg = toMgdl(value, unit);
        if (mg == null || mg <= GLUCOSE_HIGH) return;
        const at = recordedAt ? new Date(recordedAt) : new Date();
        if (Date.now() - at.getTime() > SPIKE_MAX_AGE_MS) return;

        const [meal, pref] = await Promise.all([
            FoodLog.findOne({ userId, timestamp: { $gte: new Date(at.getTime() - MEAL_LOOKBACK_MS), $lte: at } })
                .sort({ timestamp: -1 }).select('mealType').lean(),
            NotificationPreference.findOne({ userId }).select('timezone').lean(),
        ]);
        const mealWord = meal?.mealType ? String(meal.mealType).toLowerCase() : 'a meal';
        const copy = COPY.glucose_spike({ time: formatClock(at, pref?.timezone || 'Asia/Kolkata'), value: mg, meal: mealWord });
        await sendOnce(userId, 'glucose_spike', String(_id), { ...copy, data: { actionUrl: '/glucose' } });
    } catch (e) {
        console.error('[Lifecycle] glucose spike check failed:', e.message);
    }
};

// Called after Medical Vault files are saved. `reports` = serialized created reports.
const notifyVaultUpload = async (userId, reports) => {
    if (!reports?.length) return;
    const name = reports[0]?.title || reports[0]?.originalName || 'Your file';
    await sendPlain(userId, 'vault_upload', { ...COPY.vault_upload({ name, count: reports.length }), data: { actionUrl: '/vault' } });
};

// One push when a report finishes analysis: the first out-of-range marker if
// there is one, otherwise the plain "decoded" message.
const notifyReportReady = async (userId, report) => {
    const reportId = String(report?._id || '');
    const [marker] = getAbnormalMarkers(report);
    const type = marker ? 'report_attention' : 'report_ready';
    const copy = marker ? COPY.report_attention({ marker }) : COPY.report_ready();
    await sendPlain(userId, type, { ...copy, data: { actionUrl: `/reports/${reportId}`, reportId } });
};

const notifyStreakMilestone = async (userId, days) => {
    const type = days >= 30 ? 'streak_30' : 'streak_7';
    await sendOnce(userId, type, 'once', { ...COPY[type](), data: { actionUrl: '/dashboard' } });
};

const notifyTakePlusWelcome = async (userId) => {
    await sendOnce(userId, 'takeplus_welcome', 'once', { ...COPY.takeplus_welcome(), data: { actionUrl: '/dashboard' } });
};

// ── Crons ────────────────────────────────────────────────────────────────────

const inChunks = async (items, size, fn) => {
    for (let i = 0; i < items.length; i += size) await Promise.allSettled(items.slice(i, i + size).map(fn));
};

// Per-user glucose stats for readings recorded in [from, to), in mg/dL.
const glucoseStatsByUser = async (from, to) => {
    const rows = await HealthMetric.aggregate([
        { $match: { type: 'blood_sugar', recordedAt: { $gte: from, $lt: to } } },
        { $project: { userId: 1, mg: { $cond: [{ $regexMatch: { input: { $ifNull: ['$unit', ''] }, regex: /mmol/i } }, { $multiply: ['$value', MMOL_TO_MGDL] }, '$value'] } } },
        { $group: { _id: '$userId', count: { $sum: 1 }, min: { $min: '$mg' }, max: { $max: '$mg' } } },
    ]);
    return new Map(rows.map((r) => [String(r._id), r]));
};

// 8 PM IST: users who logged glucose in the last 7 days but not today.
const runGlucoseMissingCron = async () => {
    try {
        const today = istDayStart();
        const [recent, todays] = await Promise.all([
            glucoseStatsByUser(new Date(today.getTime() - 7 * DAY_MS), today),
            glucoseStatsByUser(today, new Date(today.getTime() + DAY_MS)),
        ]);
        const targets = [...recent.keys()].filter((id) => !todays.has(id));
        const key = istDayKey();
        await inChunks(targets, 20, (id) => sendOnce(id, 'glucose_missing', key, { ...COPY.glucose_missing(), data: { actionUrl: '/glucose' } }));
        console.log(`[Lifecycle] glucose missing: ${targets.length} eligible`);
    } catch (e) {
        console.error('[Lifecycle] glucose missing cron failed:', e.message);
    }
};

// 9 PM IST: users with 2+ readings today, all within range.
const runGlucoseSteadyCron = async () => {
    try {
        const today = istDayStart();
        const todays = await glucoseStatsByUser(today, new Date(today.getTime() + DAY_MS));
        const targets = [...todays.entries()]
            .filter(([, s]) => s.count >= 2 && s.min >= GLUCOSE_LOW && s.max <= GLUCOSE_HIGH)
            .map(([id]) => id);
        const key = istDayKey();
        await inChunks(targets, 20, (id) => sendOnce(id, 'glucose_steady', key, { ...COPY.glucose_steady(), data: { actionUrl: '/glucose' } }));
        console.log(`[Lifecycle] glucose steady: ${targets.length} eligible`);
    } catch (e) {
        console.error('[Lifecycle] glucose steady cron failed:', e.message);
    }
};

// 10 AM IST: Day 1 / 2 / 3 after signup (IST calendar days).
const runOnboardingCron = async () => {
    try {
        const today = istDayStart();
        const users = await User.find({ createdAt: { $gte: new Date(today.getTime() - 3 * DAY_MS), $lt: today } })
            .select('_id createdAt').lean();
        if (!users.length) return;

        const ids = users.map((u) => u._id);
        const [withReport, withWearable] = await Promise.all([
            HealthReport.distinct('user', { user: { $in: ids } }),
            WearableData.distinct('user', { user: { $in: ids }, isConnected: true }),
        ]);
        const hasReport = new Set(withReport.map(String));
        const hasWearable = new Set(withWearable.map(String));

        const sends = [];
        for (const u of users) {
            const day = Math.round((today - istDayStart(new Date(u.createdAt))) / DAY_MS);
            const id = String(u._id);
            if (day === 1) sends.push([id, 'onboarding_d1']);
            else if (day === 2 && !hasReport.has(id)) sends.push([id, 'onboarding_d2']);
            else if (day === 3 && !hasWearable.has(id)) sends.push([id, 'onboarding_d3']);
        }
        await inChunks(sends, 20, ([id, type]) => sendOnce(id, type, 'once', { ...COPY[type](), data: { actionUrl: '/dashboard' } }));
        console.log(`[Lifecycle] onboarding: ${sends.length} sent/claimed`);
    } catch (e) {
        console.error('[Lifecycle] onboarding cron failed:', e.message);
    }
};

// Run with the 6 PM nudge cron: score-up (mirror of score_drop) and monthly retest.
const runReportFollowupCron = async () => {
    try {
        const now = Date.now();
        const reports = await HealthReport.find({
            status: 'completed',
            reportDate: { $gte: new Date(now - (RETEST_MAX_MONTHS + 1) * 31 * DAY_MS) },
        }).sort({ user: 1, reportDate: -1 }).select('user reportDate createdAt aiAnalysis.healthScore aiAnalysis.metrics').lean();

        const byUser = new Map();
        for (const r of reports) {
            const uid = String(r.user);
            if (!byUser.has(uid)) byUser.set(uid, []);
            if (byUser.get(uid).length < 2) byUser.get(uid).push(r);
        }

        const sends = [];
        for (const [uid, [latest, prev]] of byUser) {
            // Score up: latest report scored 5+ points above the previous one, within the last 7 days.
            const a = latest?.aiAnalysis?.healthScore;
            const b = prev?.aiAnalysis?.healthScore;
            if (prev && Number.isFinite(a) && Number.isFinite(b) && a - b >= 5 && now - new Date(latest.reportDate) <= 7 * DAY_MS) {
                sends.push(() => sendOnce(uid, 'score_up', String(latest._id), { ...COPY.score_up({ points: Math.round(a - b) }), reportId: latest._id, data: { actionUrl: `/reports/${latest._id}` } }));
            }

            // Retest: once per month after the latest report, while it still has an out-of-range marker.
            const [marker] = getAbnormalMarkers(latest);
            const months = Math.floor((now - new Date(latest.reportDate)) / (30 * DAY_MS));
            if (marker && months >= 1 && months <= RETEST_MAX_MONTHS && now - new Date(latest.createdAt) >= RETEST_MIN_UPLOAD_AGE_MS) {
                sends.push(() => sendOnce(uid, 'retest', `${latest._id}:${months}`, { ...COPY.retest({ months, marker }), reportId: latest._id, data: { actionUrl: '/reports' } }));
            }
        }
        await inChunks(sends, 20, (fn) => fn());
        console.log(`[Lifecycle] report follow-ups: ${sends.length} eligible`);
    } catch (e) {
        console.error('[Lifecycle] report follow-up cron failed:', e.message);
    }
};

module.exports = {
    COPY,
    notifyGlucoseReading,
    notifyVaultUpload,
    notifyReportReady,
    notifyStreakMilestone,
    notifyTakePlusWelcome,
    runGlucoseMissingCron,
    runGlucoseSteadyCron,
    runOnboardingCron,
    runReportFollowupCron,
    // exported for tests
    _internal: { istDayStart, istDayKey, toMgdl, isAfterMeal, cleanMarkerName, getAbnormalMarkers, formatClock },
};
