/**
 * Insight freshness on STAGING (5 Dec): does today's insight card follow each
 * new log? A test user logs a day step by step (meal, sleep, water, workout,
 * second meal, second workout, more meals); after each log we time how long
 * until the cards change and print what they say.
 *
 * Real: the app (in-process), staging DB, the insight AI (Claude). Not used:
 * QStash (unset, so the refresh runs in this process like on Render).
 *
 * Run from server/:  USE_STAGING_DB=true node scripts/insightFreshnessE2E.js
 * Writes scripts/out/insightFreshness.json. Cleans up after itself.
 */
process.env.VERCEL = '1';
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
if (process.env.USE_STAGING_DB !== 'true') { console.error('Staging only (USE_STAGING_DB=true).'); process.exit(1); }
process.env.QSTASH_TOKEN = process.env.INSIGHT_E2E_QSTASH === 'true' ? (process.env.QSTASH_TOKEN || '') : ''; // '' survives server.js reloading .env: refresh runs here

// Print what each refresh did per card (generated / updated / removed / failed).
const insightSvc = require('../services/dailyInsightService');
const origRefresh = insightSvc.refreshTodayInsights;
insightSvc.refreshTodayInsights = async (...args) => {
    const r = await origRefresh(...args);
    const notable = Object.entries(r).filter(([, v]) => !['unchanged', 'no_data'].includes(v));
    if (notable.length) console.log(`  refresh: ${notable.map(([k, v]) => `${k}=${v}`).join(', ')}`);
    return r;
};

const mongoose = require('mongoose');
const RUN = Date.now().toString(36);
const EMAIL = `insight-e2e-${RUN}@example.invalid`;
const PASSWORD = `Ie-${RUN}-Pw9!`;
const WAIT_MS = 45000;

let base; let token; let userId;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, url, body) {
    const res = await fetch(`${base}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch { /* empty */ }
    if (res.status === 429) { console.log('  429, waiting 61 s'); await sleep(61000); return api(method, url, body); }
    return { status: res.status, body: json };
}

const cardsOf = (body) => Object.fromEntries((body?.insights || []).map((c) => [c.insightType, {
    title: c.title, text: c.description || c.summary || '', updatedAt: String(c.updatedAt || ''),
}]));

let before = {};
const steps = [];
async function stepLog(name, method, url, body) {
    console.log(`\n── ${name} ──`);
    const t0 = Date.now();
    const r = await api(method, url, body);
    console.log(`  log: ${r.status}${r.status >= 300 ? ` ${JSON.stringify(r.body)?.slice(0, 200)}` : ''}`);
    // What the app does today: poll GET /today until `refreshing` is false.
    let now = before; let firstChangeMs = null; let polls = 0; let last;
    while (Date.now() - t0 < WAIT_MS) {
        await sleep(1000);
        last = await api('GET', '/api/insights/today');
        polls++;
        now = cardsOf(last.body);
        const changed = Object.keys(now).some((k) => !before[k] || before[k].updatedAt !== now[k].updatedAt);
        if (changed && firstChangeMs == null) firstChangeMs = Date.now() - t0;
        if (!last.body?.refreshing && polls >= 3) break;
    }
    const diff = {};
    for (const k of new Set([...Object.keys(before), ...Object.keys(now)])) {
        if (!now[k]) diff[k] = 'REMOVED';
        else if (!before[k]) diff[k] = 'NEW';
        else diff[k] = before[k].updatedAt === now[k].updatedAt ? 'same' : 'UPDATED';
    }
    console.log(`  first card change after: ${firstChangeMs == null ? 'NO CHANGE' : `${(firstChangeMs / 1000).toFixed(1)} s`}; polls: ${polls}; still refreshing: ${Boolean(last?.body?.refreshing)}`);
    for (const [k, c] of Object.entries(now)) console.log(`  [${k}] ${diff[k]}: ${c.title} | ${c.text.slice(0, 220)}`);
    steps.push({ name, logStatus: r.status, firstChangeMs, polls, diff, cards: now });
    before = now;
}

async function main() {
    const app = require('../server');
    for (let i = 0; i < 60 && mongoose.connection.readyState !== 1; i++) await sleep(500);
    if (!/staging$/i.test(mongoose.connection.name)) { console.error(`Refusing: DB "${mongoose.connection.name}" is not staging.`); process.exit(1); }
    const server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    console.log(`App on ${base}, DB ${mongoose.connection.name}`);
    const started = Date.now();
    try {
        const code = String(100000 + Math.floor(Math.random() * 899999));
        await require('../models/Otp').create({ email: EMAIL, code });
        const reg = await api('POST', '/api/auth/register', { name: 'Insight Tester', email: EMAIL, password: PASSWORD, otp: code, privacyPolicyAccepted: true });
        if (reg.status !== 201) throw new Error(`signup ${reg.status} ${JSON.stringify(reg.body)}`);
        token = reg.body.token;
        userId = (await require('../models/User').findOne({ email: EMAIL }).lean())._id;
        for (const [s, data] of [['basic', { dateOfBirth: '1994-03-12', gender: 'male' }], ['body', { heightCm: 172, weightKg: 78 }], ['diet', { preference: 'vegetarian' }]]) {
            await api('PATCH', `/api/health-profile/${s}`, { data });
        }
        const ts = () => new Date().toISOString();
        const meal = (mealType, name, n) => ({ mealType, timestamp: ts(), foodItems: [{ name, nutrition: n }] });

        await stepLog('1. Breakfast: poha', 'POST', '/api/nutrition/log-meal', meal('breakfast', 'Poha', { calories: 350, protein: 7, carbs: 60, fats: 9 }));
        await stepLog('2. Sleep: 6 h last night', 'POST', '/api/wearables/sleep', { deviceType: 'manual', sleepData: { date: ts().slice(0, 10), totalSleepMinutes: 360 } });
        await stepLog('3. Water: 500 ml', 'POST', '/api/nutrition/log-water', { waterIntake: 500 });
        await stepLog('4. Workout 1: running 30 min', 'POST', '/api/exercise/log', { activityType: 'running', duration: 30, intensity: 'medium' });
        await stepLog('5. Lunch: paneer roti (2nd meal)', 'POST', '/api/nutrition/log-meal', meal('lunch', 'Paneer sabzi with 2 roti', { calories: 550, protein: 24, carbs: 55, fats: 24 }));
        await stepLog('6. Workout 2: yoga 30 min', 'POST', '/api/exercise/log', { activityType: 'yoga', duration: 30, intensity: 'low' });
        await stepLog('7. Snack: samosa (3rd meal)', 'POST', '/api/nutrition/log-meal', meal('snack', 'Samosa', { calories: 300, protein: 5, carbs: 30, fats: 18 }));
        await stepLog('8. Dinner: dal rice (4th meal)', 'POST', '/api/nutrition/log-meal', meal('dinner', 'Dal rice', { calories: 500, protein: 18, carbs: 80, fats: 10 }));
        await stepLog('9. Water: +1000 ml (1500 total)', 'POST', '/api/nutrition/log-water', { waterIntake: 1500 });
        await sleep(3000); // let the last refresh finish before reading usage
    } finally {
        if (userId) {
            const usage = await mongoose.connection.db.collection('usagelogs').aggregate([
                { $match: { userId, createdAt: { $gte: new Date(started) } } },
                { $group: { _id: { model: '$model', feature: '$feature' }, calls: { $sum: 1 }, inTok: { $sum: '$inputTokens' }, outTok: { $sum: '$outputTokens' }, usd: { $sum: '$costUsd' } } },
            ]).toArray().catch(() => []);
            console.log('AI usage (this run):');
            for (const u of usage) console.log(`  ${u._id.model} [${u._id.feature}] calls=${u.calls} in=${u.inTok} out=${u.outTok} $${u.usd.toFixed(4)}`);
        }
        await cleanup().catch((e) => console.error('cleanup failed:', e.message));
        server.close();
    }
    const out = { at: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000), steps };
    fs.mkdirSync(path.join(__dirname, 'out'), { recursive: true });
    fs.writeFileSync(path.join(__dirname, 'out', 'insightFreshness.json'), JSON.stringify(out, null, 2));
    console.log('\nSaved scripts/out/insightFreshness.json');
    await mongoose.disconnect();
    process.exit(0);
}

async function cleanup() {
    if (!userId) return;
    const db = mongoose.connection.db;
    const u = userId;
    await Promise.all([
        ...['healthgoals', 'fitnessgoals', 'healthmetrics', 'nutritionsummaries', 'consentlogs', 'refreshtokens', 'foodlogs', 'exerciselogs', 'activitylogs', 'dailyinsights', 'dailyhealthscores', 'dailyprogresses', 'finaldailyinsights'].map((c) => db.collection(c).deleteMany({ userId: u })),
        ...['health_profiles', 'profile_history', 'coach_states', 'wearabledatas', 'gamifications', 'sleepsessions', 'dailyactivitymetrics'].map((c) => db.collection(c).deleteMany({ user: u })),
        db.collection('otps').deleteMany({ email: EMAIL }),
    ]);
    await require('../models/User').deleteOne({ _id: u });
    console.log('\nCleanup: test user and all data removed.');
}

main().catch((e) => { console.error(e); process.exit(1); });
