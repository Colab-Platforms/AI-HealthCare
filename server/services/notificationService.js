const cron = require('node-cron');
const Notification = require('../models/Notification');
const NotificationPreference = require('../models/NotificationPreference');
const NutritionSummary = require('../models/NutritionSummary');
const FoodLog = require('../models/FoodLog');
const PersonalizedDietPlan = require('../models/PersonalizedDietPlan');
const { sendToUser, sendToUsersBulk } = require('./fcmService');
const { isWithinWindow } = require('../utils/reminderWindow');

// Reminder types this tick can emit. Used to seed the "already sent today" set
// in one query instead of asking the DB once per user per type.
const REMINDER_TYPES = ['food_reminder', 'sleep_reminder', 'macro_update', 'diet_adherence', 'health_insight'];

const MEAL_TYPES = ['breakfast', 'lunch', 'snack', 'dinner'];

// insertMany payload cap — keeps any single write well under the 16MB BSON limit.
const INSERT_CHUNK = 500;

// How many 500-user chunks run concurrently. Bounded well under the shared
// Mongo pool size (maxPoolSize 20 — see config/db.js) so a big tick can't
// starve normal API traffic of connections; 5 leaves most of the pool free.
const CHUNK_CONCURRENCY = 5;

const startOfToday = () => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
};

// Identity of "this user has already been sent this reminder today"
const sentKey = (userId, type, mealType) => `${userId}:${type}${mealType ? `:${mealType}` : ''}`;

class NotificationService {
    constructor() {
        this.cronJobs = [];
        this.cachedPreferences = new Map(); // In-memory cache
        this.lastCacheUpdate = 0;
        // 15 min: preference *writes* invalidate this immediately (see
        // notificationPreferenceController.js), so TTL only bounds staleness
        // from any write path that doesn't go through that invalidation —
        // not the primary consistency mechanism, safe to keep long.
        this.CACHE_TTL = 15 * 60 * 1000;

        // Per-tick dedupe set — reloaded from the DB at the start of every tick
        // (see loadSentToday), not cached across ticks. Reminder inserts are the
        // only writes this reads back, and the query is a single indexed range
        // scan, so re-running it every 5 min costs one cheap query rather than
        // saving one — the point of doing it every tick instead of once a day is
        // correctness if this process is ever one of several instances: another
        // instance's send becomes visible here on the very next tick instead of
        // silently duplicating until this process's next day-boundary reseed.
        this.sentToday = new Set();

        // Re-entrancy guard — see checkAndSendUserNotifications.
        this.tickRunning = false;

        this.startSchedulers();
    }

    startSchedulers() {
        // The in-process every-minute scheduler is OFF unless explicitly enabled.
        //
        // This used to be gated on `!process.env.VERCEL`, which meant it stayed ON
        // for every non-Vercel deployment — including Render, where it ran a
        // full per-user scan every 60s against a live production database and
        // held the Mongo connection pool permanently saturated. Production is
        // driven by an Upstash QStash Schedule hitting POST /api/notifications/cron-tick
        // (see routes/notificationRoutes.js); this path is a local-dev convenience
        // only, so it now requires an opt-in rather than an opt-out.
        if (process.env.ENABLE_LOCAL_NOTIFICATION_CRON === 'true') {
            const job = cron.schedule('* * * * *', () => {
                this.checkAndSendUserNotifications();
            });
            this.cronJobs.push(job);
            console.log('🔔 Notification scheduler enabled (node-cron, local mode)');
        } else {
            console.log('🔔 Notification service ready (in-process scheduler disabled; driven by /api/notifications/cron-tick)');
        }
    }

    async checkAndSendUserNotifications() {
        // A slow tick must never stack on top of the next one. Unbounded overlap is
        // what turned this job into permanent load rather than a periodic spike.
        if (this.tickRunning) {
            console.warn('⏭️  Notification tick still in flight — skipping this one');
            return { ok: true, skipped: true };
        }
        this.tickRunning = true;
        const startedAt = Date.now();

        try {
            const today = startOfToday();
            const tomorrow = new Date(today);
            tomorrow.setDate(tomorrow.getDate() + 1);

            // Per-user local clock, not the server's. NotificationPreference has
            // carried a `timezone` field since it was added, but this loop used to
            // compare every user's reminder time against the SERVER's local clock
            // instead — invisible in local dev (a dev machine set to IST matches
            // Indian users by coincidence) but wrong in production, where Render
            // runs UTC by default: an "08:00" breakfast reminder only fired at
            // 08:00 UTC (1:30pm IST), long after anyone was looking for it.
            const timeFormatters = new Map(); // tz string -> cached Intl formatter
            const currentTimeFor = (timezone) => {
                const tz = timezone || 'UTC';
                let formatter = timeFormatters.get(tz);
                if (!formatter) {
                    try {
                        formatter = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
                    } catch (e) {
                        // Unknown/invalid IANA zone string — fall back to UTC rather than throwing.
                        formatter = timeFormatters.get('UTC') || new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hour12: false });
                    }
                    timeFormatters.set(tz, formatter);
                }
                return formatter.format(new Date());
            };

            await this.loadSentToday(today);
            const preferences = await this.getPreferencesWithCache();

            // ---- Pass 1: who is due for what (in memory, no queries) ----
            const dueMeals = new Map();     // userId -> Set<mealType>
            const dueSleep = new Map();     // userId -> targetSleepHours
            const dueMacro = [];            // userId[]
            const dueAdherence = [];        // userId[]
            const dueInsight = [];          // userId[]

            // Due only inside [time, time + 60min) on the user's own clock — not
            // "any time after the slot". Quiet hours still win: a reminder that
            // lands inside DND is simply skipped, and only goes out after DND ends
            // if its window is still open (see utils/reminderWindow.js).
            const isDue = (time, currentTime) => isWithinWindow(currentTime, time);
            const notSent = (userId, type, mealType) => !this.sentToday.has(sentKey(userId, type, mealType));

            for (const [userId, pref] of preferences) {
                // Each user's own local clock — see currentTimeFor above.
                const currentTime = currentTimeFor(pref.timezone);

                // Quiet hours (Do Not Disturb)
                if (pref.quietHours?.enabled) {
                    const { startTime, endTime } = pref.quietHours;
                    if (startTime && endTime) {
                        // Handle overnight ranges e.g. 22:00 - 07:00
                        const inQuietHours = startTime <= endTime
                            ? currentTime >= startTime && currentTime < endTime
                            : currentTime >= startTime || currentTime < endTime;
                        if (inQuietHours) continue;
                    }
                }

                if (pref.mealReminders?.enabled) {
                    const meals = new Set();
                    for (const mealType of MEAL_TYPES) {
                        if (isDue(pref.mealReminders[mealType], currentTime) && notSent(userId, 'food_reminder', mealType)) {
                            meals.add(mealType);
                        }
                    }
                    if (meals.size) dueMeals.set(userId, meals);
                }

                if (pref.sleepReminder?.enabled && isDue(pref.sleepReminder.time, currentTime) && notSent(userId, 'sleep_reminder')) {
                    dueSleep.set(userId, pref.sleepReminder.targetSleepHours);
                }
                if (pref.macroUpdate?.enabled && isDue(pref.macroUpdate.time, currentTime) && notSent(userId, 'macro_update')) {
                    dueMacro.push(userId);
                }
                if (pref.dietAdherence?.enabled && isDue(pref.dietAdherence.time, currentTime) && notSent(userId, 'diet_adherence')) {
                    dueAdherence.push(userId);
                }
                if (pref.healthInsights?.enabled && isDue(pref.healthInsights.time, currentTime) && notSent(userId, 'health_insight')) {
                    dueInsight.push(userId);
                }
            }

            const totalDue = dueMeals.size + dueSleep.size + dueMacro.length + dueAdherence.length + dueInsight.length;
            if (totalDue === 0) return { ok: true, written: 0 }; // nothing to do — tick costs nothing

            // ---- Pass 2: bulk reads, scoped to only the users who are actually due ----
            const foodLogUserIds = [...new Set([...dueMeals.keys(), ...dueAdherence])];

            const [foodLogs, summaries, dietPlans] = await Promise.all([
                foodLogUserIds.length
                    ? FoodLog.find({
                        userId: { $in: foodLogUserIds },
                        timestamp: { $gte: today, $lt: tomorrow }
                    }).select('userId mealType foodItems.name').lean()
                    : [],
                dueMacro.length
                    ? NutritionSummary.find({ userId: { $in: dueMacro }, date: today }).lean()
                    : [],
                dueAdherence.length
                    ? PersonalizedDietPlan.find({ userId: { $in: dueAdherence }, isActive: true })
                        .select('userId mealPlan').lean()
                    : [],
            ]);

            // Index the bulk results for O(1) lookup in pass 3
            const loggedMeals = new Set();          // `${userId}:${mealType}`
            const logsByUser = new Map();           // userId -> log[]
            for (const log of foodLogs) {
                const uid = log.userId.toString();
                loggedMeals.add(`${uid}:${log.mealType}`);
                if (!logsByUser.has(uid)) logsByUser.set(uid, []);
                logsByUser.get(uid).push(log);
            }
            const summaryByUser = new Map(summaries.map((s) => [s.userId.toString(), s]));
            const planByUser = new Map(dietPlans.map((p) => [p.userId.toString(), p]));

            // ---- Pass 3: build every document in memory, then write once ----
            const docs = [];
            const pushes = [];
            const emit = (doc, push) => {
                docs.push(doc);
                pushes.push({ userId: doc.userId, payload: push, key: sentKey(doc.userId, doc.type, doc.metadata?.mealType) });
            };

            for (const [userId, meals] of dueMeals) {
                for (const mealType of meals) {
                    if (loggedMeals.has(`${userId}:${mealType}`)) continue; // already ate & logged it
                    emit(...buildMealReminder(userId, mealType, tomorrow));
                }
            }
            for (const [userId, targetSleepHours] of dueSleep) {
                emit(...buildSleepReminder(userId, targetSleepHours, tomorrow));
            }
            for (const userId of dueMacro) {
                const summary = summaryByUser.get(userId);
                if (!summary) continue; // nothing logged today — same as before
                emit(...buildMacroUpdate(userId, summary, tomorrow));
            }
            for (const userId of dueAdherence) {
                const plan = planByUser.get(userId);
                if (!plan) continue; // no active plan — same as before
                emit(...buildDietAdherence(userId, plan, logsByUser.get(userId) || [], tomorrow));
            }
            for (const userId of dueInsight) {
                emit(...buildHealthInsight(userId, tomorrow));
            }

            if (docs.length === 0) return { ok: true, written: 0 };

            // Chunked so one oversized batch can't blow the BSON limit, and unordered
            // so a single bad document doesn't abort the rest of the chunk.
            const chunks = [];
            for (let i = 0; i < docs.length; i += INSERT_CHUNK) {
                chunks.push({ chunk: docs.slice(i, i + INSERT_CHUNK), chunkPushes: pushes.slice(i, i + INSERT_CHUNK) });
            }

            const processChunk = async ({ chunk, chunkPushes }) => {
                try {
                    // insertMany's returned array carries the generated _ids in the
                    // same order as `chunk` (true whenever every doc inserts cleanly,
                    // which these always do — they're built by this file, not user
                    // input) — used below to write each one's own push result back.
                    const inserted = await Notification.insertMany(chunk, { ordered: false });
                    // Only mark as sent once it is durably stored — a failed chunk is
                    // retried on the next tick rather than silently dropped.
                    for (const p of chunkPushes) this.sentToday.add(p.key);
                    const pushResult = await this.dispatchPush(chunkPushes);
                    await this.recordPushDelivery(inserted, pushResult?.results);
                    return inserted.length;
                } catch (error) {
                    console.error(`Notification insert chunk failed (${chunk.length} docs):`, error.message);
                    return 0;
                }
            };

            // Bounded concurrency, not Promise.all(chunks) — this Mongo connection
            // pool (maxPoolSize 20, see config/db.js) is shared with normal API
            // traffic. Running every chunk at once would compete with real user
            // requests for connections, reintroducing the exact "app went slow"
            // problem this rewrite exists to fix. CHUNK_CONCURRENCY caps how much
            // of the pool a tick can claim at any moment.
            let written = 0;
            for (let i = 0; i < chunks.length; i += CHUNK_CONCURRENCY) {
                const wave = chunks.slice(i, i + CHUNK_CONCURRENCY);
                const results = await Promise.all(wave.map(processChunk));
                written += results.reduce((sum, n) => sum + n, 0);
            }

            console.log(`🔔 Notification tick: ${written} sent in ${Date.now() - startedAt}ms`);
            return { ok: true, written };
        } catch (error) {
            console.error('Error in checkAndSendUserNotifications:', error.message);
            // Reported to the caller instead of swallowed, so /cron-tick can answer
            // 500 and let QStash retry. Re-running is safe: sends are deduped.
            return { ok: false, error: error.message };
        } finally {
            this.tickRunning = false;
        }
    }

    // Reloads the dedupe set from the DB at the start of every tick. `today`
    // already encodes the current day boundary, so this is naturally correct
    // across midnight too — no separate day-rollover branch needed. One
    // indexed range scan (type + createdAt), fast even at several thousand
    // reminders/day.
    async loadSentToday(today) {
        const sent = await Notification.find({
            type: { $in: REMINDER_TYPES },
            createdAt: { $gte: today }
        }).select('userId type metadata.mealType').lean();

        this.sentToday = new Set(
            sent.map((n) => sentKey(n.userId.toString(), n.type, n.metadata?.mealType))
        );
    }

    // Push fan-out via one bulk FCMToken lookup for the whole chunk instead of
    // one query per user — that per-user query was the actual bottleneck
    // (measured: ~73s for 36k pushes at 20-wide concurrency, entirely Mongo
    // round-trip time, before a single real Firebase call happened). Failures
    // are logged inside sendToUsersBulk, never thrown — a dead FCM token must
    // not stop the rest of the batch or retry the DB write.
    async dispatchPush(entries) {
        try {
            return await sendToUsersBulk(entries);
        } catch (error) {
            console.error('FCM bulk push failed:', error.message);
            return null;
        }
    }

    // Persists each notification's own push result (see Notification model's
    // pushDelivery field) so "did this one actually push, and why not" is a
    // DB read instead of hunting the exact minute in Render's live logs —
    // that gap was the real cost in the debugging that led here. Best-effort:
    // wrapped in its own catch so a write failure here never affects delivery
    // itself, which has already happened by this point either way.
    async recordPushDelivery(inserted, results) {
        if (!results || results.length !== inserted.length) return;
        try {
            const ops = inserted
                .map((doc, i) => results[i] ? { updateOne: { filter: { _id: doc._id }, update: { pushDelivery: results[i] } } } : null)
                .filter(Boolean);
            if (ops.length) await Notification.bulkWrite(ops, { ordered: false });
        } catch (error) {
            console.error('[Notification] pushDelivery write failed:', error.message);
        }
    }

    // ✅ OPTIMIZED: Get preferences with caching
    async getPreferencesWithCache() {
        const now = Date.now();
        
        // Return cache if still valid
        if (this.cachedPreferences.size > 0 && (now - this.lastCacheUpdate) < this.CACHE_TTL) {
            console.log('📦 Using cached preferences');
            return this.cachedPreferences;
        }

        // Fetch from database
        console.log('🔄 Refreshing preferences cache');
        // quietHours AND timezone both belong in this projection — same mistake
        // twice now. quietHours was added to the schema without being added here,
        // silently disabling Do Not Disturb for every user (fixed previously).
        // timezone had the identical bug: present on the schema and populated in
        // the DB, but never selected here, so pref.timezone was always undefined
        // in the tick loop and currentTimeFor() silently fell back to UTC for
        // every user regardless of what was actually saved — see notificationService's
        // currentTimeFor and the migration that backfilled real users' timezone.
        const preferences = await NotificationPreference.find({})
            .select('userId mealReminders sleepReminder macroUpdate dietAdherence healthInsights quietHours timezone')
            .lean(); // Use lean() for faster queries

        // Build cache map
        this.cachedPreferences.clear();
        for (const pref of preferences) {
            this.cachedPreferences.set(pref.userId.toString(), pref);
        }

        this.lastCacheUpdate = now;
        console.log(`✅ Cached ${this.cachedPreferences.size} user preferences`);
        
        return this.cachedPreferences;
    }

    // ✅ OPTIMIZED: Batch send notifications
    // ✅ OPTIMIZED: Invalidate cache when preferences change
    invalidateCache() {
        this.cachedPreferences.clear();
        this.lastCacheUpdate = 0;
        console.log('🔄 Notification cache invalidated');
    }

    // Create a notification for a specific user (can be called from controllers)
    async createNotification(userId, { type, title, message, icon, priority, actionUrl, metadata, expiresAt }) {
        try {
            const notification = await Notification.create({
                userId,
                type,
                title,
                message,
                icon: icon || '',
                priority: priority || 'medium',
                actionUrl,
                metadata,
                expiresAt
            });

            // Fire push notification — non-blocking, never fails the main flow
            sendToUser(userId, { title, body: message, data: { type, actionUrl: actionUrl || '' } })
                .catch(e => console.error('FCM push failed:', e.message));

            return notification;
        } catch (error) {
            console.error('Error creating notification:', error);
            return null;
        }
    }
}

// ---------------------------------------------------------------------------
// Reminder builders.
//
// Each returns [notificationDoc, pushPayload] and touches no I/O — all the data
// they need is handed in by the tick's bulk reads. Keeping them pure is what
// lets the tick construct an entire batch in memory and write it with a single
// insertMany, instead of interleaving a read and a write per user.
// ---------------------------------------------------------------------------

// Copy from the content team's notification set (Nov 2026).
const MEAL_REMINDERS = {
    breakfast: { title: 'Morning fuel', message: 'Your first meal sets your glucose for the day. Snap it in a second.' },
    lunch: { title: 'Midday check-in', message: 'Lunch shapes your afternoon energy. Log it while it\'s fresh.' },
    snack: { title: 'Quick bite?', message: 'Small meals count too. Add it to your day.' },
    dinner: { title: 'Last meal of the day', message: 'Dinner affects how well you sleep tonight. Log it now.' }
};

const HEALTH_INSIGHTS = [
    { title: 'Drink up', message: 'Even mild dehydration dulls focus. Aim for 8 to 10 glasses today.' },
    { title: 'Move for 5', message: 'A short walk after meals helps steady your glucose.' },
    { title: 'Breathe', message: 'Two minutes of slow breathing lowers stress faster than you think.' },
    { title: 'Eat the rainbow', message: 'More colour on your plate means more nutrients in your body.' },
    { title: 'Wind down early', message: 'Screens off 30 minutes before bed means deeper sleep.' }
];

const push = (title, message, type, actionUrl) => ({
    title,
    body: message,
    data: { type, actionUrl }
});

function buildMealReminder(userId, mealType, expiresAt) {
    const { title, message } = MEAL_REMINDERS[mealType];
    return [{
        userId,
        type: 'food_reminder',
        title,
        message,
        icon: '',
        priority: 'medium',
        actionUrl: '/nutrition',
        metadata: { mealType },
        expiresAt
    }, push(title, message, 'food_reminder', '/nutrition')];
}

function buildSleepReminder(userId, targetSleepHours, expiresAt) {
    const title = 'Time to recover';
    const message = `Aim for ${targetSleepHours} hours tonight. Tomorrow's energy starts now.`;
    return [{
        userId,
        type: 'sleep_reminder',
        title,
        message,
        icon: '',
        priority: 'medium',
        actionUrl: '/dashboard',
        metadata: { reminderType: 'sleep', targetHours: targetSleepHours },
        expiresAt
    }, push(title, message, 'sleep_reminder', '/dashboard')];
}

function buildMacroUpdate(userId, summary, expiresAt) {
    const pct = (value, goal) => (goal ? Math.round((value / goal) * 100) : 0);
    const calPct = pct(summary.totalCalories, summary.calorieGoal);
    const protPct = pct(summary.totalProtein, summary.proteinGoal);
    const carbsPct = pct(summary.totalCarbs, summary.carbsGoal);
    const fatsPct = pct(summary.totalFats, summary.fatsGoal);

    // The content set has three cases; everything under 80% (including the
    // 50-79% band that used to have its own "Keep it up" line) is "under".
    let title;
    let statusMsg;
    if (calPct >= 80 && calPct <= 110) {
        title = 'Right on target';
        statusMsg = `You're at ${calPct}% of your calorie goal. Keep the rhythm.`;
    } else if (calPct > 110) {
        title = `Over by ${calPct - 100}%`;
        statusMsg = 'Today ran heavy. Tomorrow resets the balance.';
    } else {
        title = 'Room to fuel';
        statusMsg = `You've had ${calPct}% of your calories today. Your body needs more.`;
    }

    const message = `${statusMsg}\nProtein: ${summary.totalProtein}g/${summary.proteinGoal || '?'}g (${protPct}%) | Carbs: ${summary.totalCarbs}g/${summary.carbsGoal || '?'}g (${carbsPct}%) | Fats: ${summary.totalFats}g/${summary.fatsGoal || '?'}g (${fatsPct}%)`;

    return [{
        userId,
        type: 'macro_update',
        title,
        message,
        icon: '',
        priority: calPct < 50 || calPct > 120 ? 'high' : 'low',
        actionUrl: '/nutrition',
        metadata: {
            calories: { consumed: summary.totalCalories, goal: summary.calorieGoal, pct: calPct },
            protein: { consumed: summary.totalProtein, goal: summary.proteinGoal, pct: protPct },
            carbs: { consumed: summary.totalCarbs, goal: summary.carbsGoal, pct: carbsPct },
            fats: { consumed: summary.totalFats, goal: summary.fatsGoal, pct: fatsPct }
        },
        expiresAt
    }, push(title, statusMsg, 'macro_update', '/nutrition')];
}

function buildDietAdherence(userId, plan, todaysLogs, expiresAt) {
    const mealsLogged = todaysLogs.length;
    const loggedFoods = todaysLogs.flatMap((log) =>
        (log.foodItems || []).map((item) => item.name?.toLowerCase()).filter(Boolean)
    );

    const recommendedFoods = [];
    if (plan.mealPlan) {
        Object.values(plan.mealPlan).forEach((mealArray) => {
            if (Array.isArray(mealArray)) {
                mealArray.forEach((meal) => {
                    if (meal?.name) recommendedFoods.push(meal.name.toLowerCase());
                });
            }
        });
    }

    const matchCount = loggedFoods.filter((food) =>
        recommendedFoods.some((rec) => food.includes(rec) || rec.includes(food))
    ).length;

    let title;
    let message;
    let priority = 'low';
    if (mealsLogged === 0) {
        title = 'Your day is blank';
        message = 'No meals logged yet. One photo is all it takes.';
        priority = 'medium';
    } else if (matchCount > 0) {
        title = 'Strong day';
        message = `${matchCount} of your logged foods match your plan.`;
    } else {
        title = `${mealsLogged} ${mealsLogged === 1 ? 'meal' : 'meals'} in`;
        message = 'Add more of your plan to close the gap.';
        priority = 'medium';
    }

    return [{
        userId,
        type: 'diet_adherence',
        title,
        message,
        icon: '',
        priority,
        actionUrl: '/diet-plan',
        metadata: { mealsLogged, matchCount, totalRecommended: recommendedFoods.length },
        expiresAt
    }, push(title, message, 'diet_adherence', '/diet-plan')];
}

function buildHealthInsight(userId, expiresAt) {
    const insight = HEALTH_INSIGHTS[Math.floor(Math.random() * HEALTH_INSIGHTS.length)];
    return [{
        userId,
        type: 'health_insight',
        title: insight.title,
        message: insight.message,
        icon: '',
        priority: 'low',
        actionUrl: '/dashboard',
        metadata: { insightType: 'daily_tip' },
        expiresAt
    }, push(insight.title, insight.message, 'health_insight', '/dashboard')];
}

module.exports = new NotificationService();
