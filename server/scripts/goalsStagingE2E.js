/**
 * End-to-end check on STAGING that goals live in HealthProfile (30 Nov):
 * real HTTP calls against the real app (server.js in-process, crons off) and
 * the staging DB, with this branch's code.
 *
 *   OLD user (coach test persona): its goal is set through the OLD APIs first
 *   (goal screen, weekly fitness goal, step / sleep / water goals), then the
 *   migration runs for it, then every goal step through /api/health-profile.
 *   The persona's data is restored at the end.
 *   NEW users (created here, deleted at the end): (1) signup with the old
 *   onboarding form + goal, migrated, then the same steps; (2) bare signup that
 *   sets everything through /api/health-profile only (the new app flow).
 *
 * Checks (✓ / ✗): migration copies every old value and keeps the calories;
 * re-run copies nothing; GET returns goals + targets + completeness; a goal
 * change, a weight change and diabetes recalculate targets with the same
 * formula; unsafe pace -> 422, confirmed -> saved; clients cannot write
 * targets or the consent flag; stale version -> 409.
 * PENDING lines: places still read from the old stores (step 5/6 of the plan),
 * listed for information, not counted as failures.
 *
 * Run from server/ (staging only):
 *   $env:USE_STAGING_DB="true"; node scripts/goalsStagingE2E.js
 */
process.env.VERCEL = '1'; // server.js: export the app, no crons, no listen
// --flag: run with GOALS_IN_PROFILE=true (step 5): old APIs write the profile,
// old stores are copies. Then every reader must show the profile's numbers
// (PENDING lines become real checks).
if (process.argv.includes('--flag')) process.env.GOALS_IN_PROFILE = 'true';
// Goals step 7a: the switch is gone, the profile path is always on (--flag kept for old commands).
const FLAG = true;
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

if (process.env.USE_STAGING_DB !== 'true') {
    console.error('Refusing to run: staging only (set USE_STAGING_DB=true).');
    process.exit(1);
}

const mongoose = require('mongoose');

const PERSONAS = ['coach-test-b@example.invalid', 'coach-test@example.invalid'];
const RUN = Date.now().toString(36);
const NEW_EMAILS = [`e2e-goals-old-form-${RUN}@example.invalid`, `e2e-goals-new-app-${RUN}@example.invalid`];
const PASSWORD = `E2e-${RUN}-Pw9!`;

let base;
let passed = 0;
let failed = 0;
const pending = [];
function check(name, ok, detail = '') {
    if (ok) passed++; else failed++;
    console.log(`${ok ? '  ✓' : '  ✗'} ${name}${!ok && detail ? `  -> ${detail}` : ''}`);
}
function note(name, ok, detail) {
    if (FLAG) return check(name, ok, detail); // with the switch on these are real checks
    if (ok) return console.log(`  ✓ ${name}`);
    pending.push(name);
    console.log(`  … PENDING ${name}  -> ${detail}`);
}

class RateLimited extends Error {}
async function api(method, url, { token, body } = {}) {
    const res = await fetch(`${base}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch { /* empty */ }
    if (res.status === 429) throw new RateLimited(`${method} ${url} rate limited (429)`);
    return { status: res.status, body: json };
}

const models = () => ({
    User: require('../models/User'),
    HealthGoal: require('../models/HealthGoal'),
    FitnessGoal: require('../models/FitnessGoal'),
    HealthProfile: require('../modules/health-profile/models/HealthProfile'),
});
const { computeTargets } = require('../modules/health-profile/services/goalTargets');
const { migrateUser } = require('./migrateGoalsToProfile');
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const hp = (userId) => models().HealthProfile.findOne({ user: oid(userId) }).lean();
const activeGoal = (userId) => models().HealthGoal.findOne({ userId: oid(userId), isActive: true }).sort({ createdAt: -1 }).lean();
const patch = (token, section, body) => api('PATCH', `/api/health-profile/${section}`, { token, body });

// targets on the stored profile must be exactly what the formula gives for it
async function targetsConsistent(label, userId) {
    const p = await hp(userId);
    const want = computeTargets(p);
    const strip = (t) => (t ? JSON.stringify({ ...t, computedAt: null }) : null);
    check(`${label}: stored targets = formula on the stored profile`, strip(p?.targets) === strip(want), JSON.stringify({ stored: p?.targets?.calories, formula: want?.calories }));
    return p;
}

// Switch on: every screen / reader that shows a goal number must show the profile's.
async function everywhere(label, userId, token) {
    if (!FLAG) return;
    const p = await hp(userId);
    const t = p?.targets;
    const g = await activeGoal(userId);
    const goalsApi = await api('GET', '/api/nutrition/goals', { token });
    const me = await api('GET', '/api/auth/profile', { token });
    const dash = await api('GET', '/api/health/dashboard', { token });
    const life = await api('GET', '/api/nutrition/lifestyle-goals', { token });
    const fit = await api('GET', '/api/exercise/goals', { token });
    const coach = await require('../modules/ai-coach/context/targets').getTargets(userId);
    const diet = await require('../services/dietTargets').resolveDietTargets(await models().User.findById(userId).lean());
    if (t) {
        const seen = {
            'HealthGoal copy': g?.dailyCalorieTarget,
            'GET /nutrition/goals': goalsApi.body?.healthGoal?.dailyCalorieTarget,
            'GET /auth/profile nutritionGoal': me.body?.nutritionGoal?.calorieGoal,
            'dashboard goals.calories': dash.body?.goals?.calories,
            coach: coach?.targets?.calories,
            'diet generator': diet?.calorieGoal,
        };
        const wrong = Object.entries(seen).filter(([, v]) => v !== t.calories);
        check(`${label}: every screen shows the profile's ${t.calories} kcal`, wrong.length === 0, JSON.stringify(seen));
        check(`${label}: protein too (goal, profile API, coach)`, g?.macroTargets?.protein === t.protein && me.body?.nutritionGoal?.proteinGoal === t.protein && coach?.targets?.protein === t.protein,
            JSON.stringify({ profile: t.protein, goal: g?.macroTargets?.protein, api: me.body?.nutritionGoal?.proteinGoal, coach: coach?.targets?.protein }));
    }
    const G = p?.goals || {};
    if (G.stepsPerDay) check(`${label}: step / sleep / water goals screen = profile`, life.body?.stepGoal === G.stepsPerDay && (!G.sleepHoursPerNight || life.body?.sleepGoalHours === G.sleepHoursPerNight) && (!G.waterMlPerDay || life.body?.waterGoalMl === G.waterMlPerDay),
        JSON.stringify({ api: life.body, profile: [G.stepsPerDay, G.sleepHoursPerNight, G.waterMlPerDay] }));
    if (G.weeklyActiveMinutes) check(`${label}: weekly fitness goal screen = profile`, fit.body?.goal?.weeklyMinutesTarget === G.weeklyActiveMinutes, JSON.stringify({ api: fit.body?.goal, profile: G.weeklyActiveMinutes }));
}

// Old APIs with the switch on: they must write the profile and keep the same contract.
async function oldApisWithSwitch(label, userId, token) {
    if (!FLAG) return;
    const p0 = await hp(userId);
    const base = { currentWeight: p0.body.weightKg, height: p0.body.heightCm, age: p0.basic.age, gender: p0.basic.gender };
    const unsafe = await api('PUT', '/api/nutrition/goals', { token, body: { ...base, goalType: 'weight_loss', targetWeight: p0.body.weightKg - 10, targetWeeks: 2 } });
    check(`${label}: old goal screen, unsafe pace -> 422 same fields as before`, unsafe.status === 422 && unsafe.body?.requiresConsent === true && unsafe.body?.warningMessage && 'weeksUsed' in unsafe.body && 'timeframeReceived' in unsafe.body,
        `${unsafe.status} ${JSON.stringify(unsafe.body)}`);
    const ok = await api('PUT', '/api/nutrition/goals', { token, body: { ...base, goalType: 'weight_loss', targetWeight: p0.body.weightKg - 10, targetWeeks: 2, acknowledgeUnsafe: true } });
    const p1 = await hp(userId);
    check(`${label}: ...confirmed -> 200, written to the profile (lose, date, consent)`, ok.status === 200 && p1.goals.weightDirection === 'lose' && Boolean(p1.goals.targetDate) && p1.goals.unsafePaceAcknowledged === true
        && ok.body?.healthGoal?.dailyCalorieTarget === p1.targets.calories, `${ok.status} ${JSON.stringify({ g: p1.goals.weightDirection, kcal: [ok.body?.healthGoal?.dailyCalorieTarget, p1.targets?.calories] })}`);
    await everywhere(`${label} after old goal screen`, userId, token);

    const over = await api('PATCH', '/api/nutrition/goals/calorie-override', { token, body: { dailyCalorieTarget: p1.targets.calories + 100, acknowledgeUnsafe: true } });
    const p2 = await hp(userId);
    check(`${label}: old calorie override -> profile calorieTargetManual, targets manual`, over.status === 200 && p2.goals.calorieTargetManual === p1.targets.calories + 100 && p2.targets.calorieSource === 'manual' && p2.targets.calories === p1.targets.calories + 100,
        `${over.status} ${JSON.stringify({ manual: p2.goals.calorieTargetManual, t: p2.targets })}`);
    await everywhere(`${label} after calorie override`, userId, token);

    const logsBefore = (await activeGoal(userId))?.weeklyWeightLogs?.length || 0;
    const wl = await api('POST', '/api/nutrition/log-weight', { token, body: { weight: Math.round((p2.body.weightKg - 0.6) * 10) / 10 } });
    const p3 = await hp(userId);
    const g3 = await activeGoal(userId);
    check(`${label}: weight log -> profile weight, goal copy follows, log entry added`, wl.status < 300 && p3.body.weightKg === Math.round((p2.body.weightKg - 0.6) * 10) / 10 && g3.currentWeight === p3.body.weightKg && (g3.weeklyWeightLogs?.length || 0) === logsBefore + 1,
        `${wl.status} ${JSON.stringify({ w: p3.body.weightKg, goalW: g3?.currentWeight, logs: [logsBefore, g3?.weeklyWeightLogs?.length] })}`);
    await everywhere(`${label} after weight log`, userId, token);

    const form = await api('PUT', '/api/nutrition/goals', { token, body: { ...base, currentWeight: p3.body.weightKg, goalType: 'muscle_gain', targetWeight: p3.body.weightKg + 3, targetWeeks: 52 } });
    const p4 = await hp(userId);
    check(`${label}: goal screen resubmit -> muscle gain, typed calories reset`, form.status === 200 && p4.goals.weightDirection === 'gain' && (p4.goals.fitnessFocus || []).includes('muscle') && p4.goals.calorieTargetManual === undefined && p4.targets.calorieSource === 'auto',
        `${form.status} ${JSON.stringify(p4.goals)}`);
    await everywhere(`${label} after goal screen resubmit`, userId, token);
}

// Everything after migration / signup, through /api/health-profile only.
async function goalSteps(label, userId, token) {
    const HealthGoal = require('../models/HealthGoal');

    // GET: goals, targets, completeness
    const got = await api('GET', '/api/health-profile', { token });
    check(`${label}: GET 200 with goals + targets`, got.status === 200 && got.body?.profile?.goals?.weightDirection && got.body?.profile?.targets?.calories > 0,
        JSON.stringify({ s: got.status, dir: got.body?.profile?.goals?.weightDirection, kcal: got.body?.profile?.targets?.calories }));
    const goalsSection = (got.body?.completeness?.sections || []).find((s) => s.key === 'goals');
    check(`${label}: completeness counts the goal as answered`, goalsSection?.percent === 100, JSON.stringify(goalsSection));
    let version = got.body?.version;

    // safe goal change: gain + muscle at 0.1 kg/week
    const safe = await patch(token, 'goals', { data: { weightDirection: 'gain', targetWeightKg: Math.round((got.body.profile.body.weightKg || 60) + 4), paceKgPerWeek: 0.1, fitnessFocus: ['muscle'] }, version });
    check(`${label}: safe goal change 200, targets recalculated as muscle_gain`, safe.status === 200 && safe.body?.profile?.targets?.goalType === 'muscle_gain',
        `${safe.status} ${JSON.stringify(safe.body?.profile?.targets || safe.body)}`);
    version = safe.body?.version;
    await targetsConsistent(`${label} after goal change`, userId);
    check(`${label}: version went up by one`, version === got.body.version + 1, `${got.body.version} -> ${version}`);

    // stale version -> 409, nothing saved
    const stale = await patch(token, 'goals', { data: { stepsPerDay: 7000 }, version: version - 1 });
    check(`${label}: stale version -> 409`, stale.status === 409, `${stale.status}`);

    // unsafe pace -> 422, nothing saved; confirmed -> saved
    const before = await hp(userId);
    const unsafe = await patch(token, 'goals', { data: { paceKgPerWeek: 2 }, version });
    check(`${label}: unsafe pace -> 422 with consent fields`, unsafe.status === 422 && unsafe.body?.requiresConsent === true && /safe maximum/.test(unsafe.body?.warningMessage || '') && 'weeksUsed' in (unsafe.body || {}),
        `${unsafe.status} ${JSON.stringify(unsafe.body)}`);
    check(`${label}: ...and nothing saved`, (await hp(userId)).version === before.version && (await hp(userId)).goals.paceKgPerWeek === 0.1);
    const ok = await patch(token, 'goals', { data: { paceKgPerWeek: 2 }, version, acknowledgeUnsafe: true });
    const afterAck = await hp(userId);
    check(`${label}: confirmed -> 200, consent recorded, calories use the capped pace`, ok.status === 200 && afterAck.goals.unsafePaceAcknowledged === true && afterAck.targets.weeklyRateKg < 2,
        `${ok.status} ${JSON.stringify({ ack: afterAck.goals.unsafePaceAcknowledged, rate: afterAck.targets?.weeklyRateKg })}`);
    version = ok.body?.version;
    const back = await patch(token, 'goals', { data: { paceKgPerWeek: 0.1 }, version });
    check(`${label}: back to a safe pace drops the consent flag`, back.status === 200 && (await hp(userId)).goals.unsafePaceAcknowledged === undefined, `${back.status}`);
    version = back.body?.version;

    // weight change -> targets follow (same write)
    const kcalBefore = (await hp(userId)).targets.calories;
    const w = await patch(token, 'body', { data: { weightKg: Math.round(((await hp(userId)).body.weightKg + 3) * 10) / 10 }, version });
    check(`${label}: weight change 200, calories changed in the same write`, w.status === 200 && w.body?.profile?.targets?.calories !== kcalBefore && w.body?.version === version + 1,
        `${w.status} ${kcalBefore} -> ${w.body?.profile?.targets?.calories}`);
    version = w.body?.version;
    await targetsConsistent(`${label} after weight change`, userId);

    // daily targets in goals
    const daily = await patch(token, 'goals', { data: { stepsPerDay: 9500, sleepHoursPerNight: 7.5, waterMlPerDay: 2750, weeklyActiveMinutes: 180 }, version });
    const d = (await hp(userId)).goals;
    check(`${label}: steps / sleep / water / weekly minutes saved in goals`, daily.status === 200 && d.stepsPerDay === 9500 && d.sleepHoursPerNight === 7.5 && d.waterMlPerDay === 2750 && d.weeklyActiveMinutes === 180, `${daily.status}`);
    version = daily.body?.version;

    // clients cannot write the calculated part or the consent flag
    const t = await patch(token, 'targets', { data: { calories: 9999 } });
    const flag = await patch(token, 'goals', { data: { unsafePaceAcknowledged: true } });
    const bad = await patch(token, 'goals', { data: { fitnessFocus: ['yoga'], weightDirection: 'bulk' } });
    check(`${label}: PATCH /targets 400, consent flag 400, bad values 400`, t.status === 400 && flag.status === 400 && bad.status === 400, `${t.status} ${flag.status} ${bad.status}`);
    check(`${label}: ...targets untouched`, (await hp(userId)).targets.calories !== 9999);

    await everywhere(label, userId, token);
    // PENDING without the switch (steps 5-6): the old stores and old APIs do not follow yet
    const g = await HealthGoal.findOne({ userId: oid(userId), isActive: true }).sort({ createdAt: -1 }).lean();
    const p = await hp(userId);
    if (g) note(`${label}: HealthGoal (read by dashboard / diet / coach today) shows the profile's calories`, g.dailyCalorieTarget === p.targets.calories, `HealthGoal ${g.dailyCalorieTarget} vs profile ${p.targets.calories}`);
    const lg = await api('GET', '/api/nutrition/lifestyle-goals', { token });
    note(`${label}: GET /nutrition/lifestyle-goals shows the profile's step goal`, lg.body?.data?.stepGoal === p.goals.stepsPerDay || lg.body?.stepGoal === p.goals.stepsPerDay,
        `API ${JSON.stringify(lg.body?.data || lg.body)?.slice(0, 120)} vs profile ${p.goals.stepsPerDay}`);
}

// ── OLD user ───────────────────────────────────────────────────────────────

async function snapshot(userId) {
    const db = mongoose.connection.db;
    const id = oid(userId);
    return {
        at: new Date(),
        hp: await db.collection('health_profiles').findOne({ user: id }),
        goals: await db.collection('healthgoals').find({ userId: id }).toArray(),
        fitness: await db.collection('fitnessgoals').find({ userId: id }).toArray(),
        user: await db.collection('users').findOne({ _id: id }, { projection: { password: 1, profile: 1 } }),
    };
}

async function restore(userId, s) {
    const db = mongoose.connection.db;
    const id = oid(userId);
    if (s.hp) await db.collection('health_profiles').replaceOne({ _id: s.hp._id }, s.hp);
    await db.collection('healthgoals').deleteMany({ userId: id });
    if (s.goals.length) await db.collection('healthgoals').insertMany(s.goals);
    await db.collection('fitnessgoals').deleteMany({ userId: id });
    if (s.fitness.length) await db.collection('fitnessgoals').insertMany(s.fitness);
    await db.collection('users').updateOne({ _id: id }, { $set: { password: s.user.password, profile: s.user.profile } });
    await db.collection('profile_history').deleteMany({ user: id, createdAt: { $gte: s.at } });
    await require('../modules/health-profile/services/profileWriteService').invalidateProfileCaches(String(id));
}

async function oldUser() {
    const { User } = models();
    let user = null;
    for (const email of PERSONAS) {
        user = await User.findOne({ email }).select('_id email').lean();
        if (user) break;
    }
    if (!user) return check('a coach test persona exists on staging', false, PERSONAS.join(', '));
    const userId = user._id;
    console.log(`\n── OLD user (${user.email.split('@')[0]}) ──`);
    const snap = await snapshot(userId);
    try {
        const u = await User.findById(userId);
        u.password = PASSWORD; // hashed by the pre-save hook
        await u.save();
        const li = await api('POST', '/api/auth/login', { body: { email: user.email, password: PASSWORD } });
        check('login 200', li.status === 200, `${li.status}`);
        const token = li.body?.token;

        // The state before this release: goal only in the old stores.
        await mongoose.connection.db.collection('health_profiles').updateOne({ user: oid(userId) }, {
            $unset: Object.fromEntries(['weightDirection', 'targetDate', 'paceKgPerWeek', 'unsafePaceAcknowledged', 'fitnessFocus', 'stepsPerDay', 'weeklyActiveMinutes',
                'weeklyWorkoutCalories', 'weeklyDistanceKm', 'sleepHoursPerNight', 'waterMlPerDay', 'calorieTargetManual'].map((k) => [`goals.${k}`, '']).concat([['targets', '']])),
        });
        await require('../modules/health-profile/services/profileWriteService').invalidateProfileCaches(String(userId));
        const p0 = await hp(userId);
        const oldGoal = await api('PUT', '/api/nutrition/goals', { token, body: {
            goalType: 'weight_loss', currentWeight: p0.body.weightKg, targetWeight: Math.round(p0.body.weightKg - 4), targetWeeks: 24,
            height: p0.body.heightCm, age: p0.basic.age, gender: p0.basic.gender, activityLevel: 'lightly_active',
        } });
        check('old goal screen: PUT /nutrition/goals 200', oldGoal.status === 200, `${oldGoal.status} ${JSON.stringify(oldGoal.body)?.slice(0, 200)}`);
        const fit = await api('PUT', '/api/exercise/goals', { token, body: { weeklyMinutesTarget: 210, weeklyCaloriesTarget: 2400, weeklyDistanceKmTarget: 15 } });
        const life = await api('PATCH', '/api/nutrition/lifestyle-goals', { token, body: { stepGoal: 8500, sleepGoalHours: 8, waterGoalMl: 3000 } });
        check('old fitness + lifestyle goal APIs 200', fit.status === 200 && life.status === 200, `${fit.status} ${life.status}`);
        const g = await activeGoal(userId);
        if (FLAG) {
            const pf = await hp(userId);
            check('switch on: old APIs wrote the profile (lose, weekly 210 min, 8500 steps)', pf.goals?.weightDirection === 'lose' && pf.goals?.weeklyActiveMinutes === 210 && pf.goals?.stepsPerDay === 8500, JSON.stringify(pf.goals));
            await everywhere('switch on, after old APIs', userId, token);
        } else {
            check('...HealthProfile has no weight direction yet (pre-migration state)', !(await hp(userId)).goals?.weightDirection);
        }

        // migration
        const m = await migrateUser(userId, { apply: true });
        const p = await hp(userId);
        // Switch on: the goal is already in the profile; only a one-time fill from the old
        // fitness screen text (fitnessFocus) may remain, never a goal number.
        if (FLAG) check('migration: no goal number left to copy', (m.copied || []).every((k) => k === 'fitnessFocus') && m.kcal.same !== false, JSON.stringify(m));
        else check('migration: copied', m.action === 'copied', JSON.stringify(m));
        check('migration: goal -> lose, target date, from the goal screen', p.goals.weightDirection === 'lose' && Boolean(p.goals.targetDate), JSON.stringify(p.goals));
        check('migration: weekly fitness goal copied', p.goals.weeklyActiveMinutes === 210 && p.goals.weeklyWorkoutCalories === 2400 && p.goals.weeklyDistanceKm === 15, JSON.stringify(p.goals));
        check('migration: step / sleep / water goals copied', p.goals.stepsPerDay === 8500 && p.goals.sleepHoursPerNight === 8 && p.goals.waterMlPerDay === 3000, JSON.stringify(p.goals));
        check(`migration: calories unchanged for the user (${g.dailyCalorieTarget})`, p.targets?.calories === g.dailyCalorieTarget && p.targets?.protein === g.macroTargets?.protein,
            JSON.stringify({ goal: [g.dailyCalorieTarget, g.macroTargets?.protein], profile: [p.targets?.calories, p.targets?.protein], causes: m.causes }));
        await targetsConsistent('after migration', userId);
        const again = await migrateUser(userId, { apply: true });
        check('migration re-run copies nothing (idempotent)', again.action === 'nothing_to_copy' && (await hp(userId)).version === p.version, JSON.stringify(again));

        await goalSteps('old user', userId, token);
        await oldApisWithSwitch('old user', userId, token);
    } finally {
        await restore(userId, snap);
        console.log('  (persona restored)');
    }
}

// ── NEW users ──────────────────────────────────────────────────────────────

async function newUsers() {
    const Otp = require('../models/Otp');
    const { User } = models();
    const otp = () => String(100000 + Math.floor(Math.random() * 899999));

    console.log('\n── NEW user 1: signup with the old onboarding form + goal, then migrated ──');
    let code = otp();
    await Otp.create({ email: NEW_EMAILS[0], code });
    const reg = await api('POST', '/api/auth/register', { body: {
        name: 'E2E Goals Old Form', email: NEW_EMAILS[0], password: PASSWORD, otp: code, privacyPolicyAccepted: true,
        profile: { age: 52, gender: 'female', height: 160, weight: 82, activityLevel: 'lightly_active', isDiabetic: 'yes', goals: ['Manage Diabetes'] },
        nutritionGoal: { goal: 'weight_loss', targetWeight: 72, weeklyGoal: 0.25 },
    } });
    check('register 201', reg.status === 201, `${reg.status} ${JSON.stringify(reg.body)?.slice(0, 200)}`);
    const u1 = await User.findOne({ email: NEW_EMAILS[0] }).lean();
    const g1 = await activeGoal(u1._id);
    const m1 = await migrateUser(u1._id, { apply: true });
    const p1 = await hp(u1._id);
    check('migration: lose at 0.25 kg/week, onboarding focus kept', p1.goals.weightDirection === 'lose' && p1.goals.paceKgPerWeek === 0.25 && (p1.goals.primary || []).includes('Manage Diabetes'), JSON.stringify(p1.goals));
    check(`migration: calories = HealthGoal (${g1?.dailyCalorieTarget}), diabetic split`, p1.targets?.calories === g1?.dailyCalorieTarget && p1.targets?.carbs === g1?.macroTargets?.carbs,
        JSON.stringify({ goal: [g1?.dailyCalorieTarget, g1?.macroTargets?.carbs], profile: [p1.targets?.calories, p1.targets?.carbs], m1 }));
    await goalSteps('new user 1', u1._id, reg.body?.token);
    await oldApisWithSwitch('new user 1', u1._id, reg.body?.token);

    console.log('\n── NEW user 2: bare signup, everything through /api/health-profile (new app) ──');
    code = otp();
    await Otp.create({ email: NEW_EMAILS[1], code });
    const reg2 = await api('POST', '/api/auth/register', { body: { name: 'E2E Goals New App', email: NEW_EMAILS[1], password: PASSWORD, otp: code, privacyPolicyAccepted: true } });
    check('bare register 201', reg2.status === 201, `${reg2.status}`);
    const u2 = await User.findOne({ email: NEW_EMAILS[1] }).lean();
    const token2 = reg2.body?.token;
    const v0 = (await api('GET', '/api/health-profile', { token: token2 })).body;
    check('...no goal, no targets yet', !v0?.profile?.goals?.weightDirection && !v0?.profile?.targets, JSON.stringify(v0?.profile?.targets));
    let r = await patch(token2, 'basic', { data: { age: 29, gender: 'male' } });
    r = await patch(token2, 'body', { data: { heightCm: 178, weightKg: 64 }, version: r.body?.version });
    r = await patch(token2, 'lifestyle', { data: { activityLevel: 'moderately_active' }, version: r.body?.version });
    check('...body + activity saved, still no targets (no goal yet)', r.status === 200 && !r.body?.profile?.targets, `${r.status}`);
    const goalRes = await patch(token2, 'goals', { data: { weightDirection: 'maintain', fitnessFocus: ['muscle'], stepsPerDay: 10000 }, version: r.body?.version });
    const expected = require('../models/HealthGoal').computeDraft({ goalType: 'maintain', currentWeight: 64, targetWeight: 64, height: 178, age: 29, gender: 'male', activityLevel: 'moderately_active' });
    check('...goal "only muscle" -> maintenance calories + muscle protein', goalRes.status === 200 && goalRes.body?.profile?.targets?.calories === expected.dailyCalorieTarget && goalRes.body?.profile?.targets?.protein === Math.round(64 * 1.8),
        `${goalRes.status} ${JSON.stringify(goalRes.body?.profile?.targets)} expected ${expected.dailyCalorieTarget}`);
    if (FLAG) {
        const copy = await activeGoal(u2._id);
        check('...HealthGoal copy made for old readers, same numbers', copy?.dailyCalorieTarget === goalRes.body?.profile?.targets?.calories && copy?.macroTargets?.protein === goalRes.body?.profile?.targets?.protein,
            JSON.stringify({ copy: copy?.dailyCalorieTarget, profile: goalRes.body?.profile?.targets?.calories }));
    } else {
        check('...no HealthGoal was needed', !(await activeGoal(u2._id)));
    }
    const dia = await api('POST', '/api/health-profile/conditions/items', { token: token2, body: { item: { name: 'Type 2 Diabetes', status: 'active' } } });
    check('...adding diabetes switches to the diabetic macro split', dia.status === 200 && dia.body?.profile?.targets?.carbs !== goalRes.body?.profile?.targets?.carbs, `${dia.status}`);
    await targetsConsistent('new user 2 after diabetes', u2._id);
    await goalSteps('new user 2', u2._id, token2);
    await oldApisWithSwitch('new user 2', u2._id, token2);
}

async function cleanupNewUsers() {
    const { User } = models();
    const users = await User.find({ email: { $in: NEW_EMAILS } }).select('_id').lean();
    const ids = users.map((u) => u._id);
    if (!ids.length) return;
    const db = mongoose.connection.db;
    await Promise.all([
        db.collection('healthgoals').deleteMany({ userId: { $in: ids } }),
        db.collection('fitnessgoals').deleteMany({ userId: { $in: ids } }),
        db.collection('health_profiles').deleteMany({ user: { $in: ids } }),
        db.collection('profile_history').deleteMany({ user: { $in: ids } }),
        db.collection('coach_states').deleteMany({ user: { $in: ids } }),
        db.collection('healthmetrics').deleteMany({ userId: { $in: ids } }),
        db.collection('nutritionsummaries').deleteMany({ userId: { $in: ids } }),
        db.collection('notificationpreferences').deleteMany({ $or: [{ user: { $in: ids } }, { userId: { $in: ids } }] }),
        db.collection('consentlogs').deleteMany({ userId: { $in: ids } }),
        db.collection('refreshtokens').deleteMany({ userId: { $in: ids } }),
        db.collection('otps').deleteMany({ email: { $in: NEW_EMAILS } }),
    ]);
    await User.deleteMany({ _id: { $in: ids } });
    console.log(`\nCleanup: removed ${ids.length} e2e user(s) and their rows.`);
}

async function main() {
    const app = require('../server');
    for (let i = 0; i < 60 && mongoose.connection.readyState !== 1; i++) await new Promise((r) => setTimeout(r, 500));
    if (!/staging$/i.test(mongoose.connection.name)) {
        console.error(`Refusing: connected DB "${mongoose.connection.name}" is not staging.`);
        process.exit(1);
    }
    const server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    console.log(`App on ${base}, DB ${mongoose.connection.name}`);
    try {
        await oldUser();
        await newUsers();
    } catch (err) {
        failed++;
        if (err instanceof RateLimited) console.error(`\nSTOPPED: ${err.message}. Wait 15 min and run again.`);
        else console.error('CRASH:', err);
    } finally {
        await cleanupNewUsers().catch((e) => console.error('cleanup failed:', e.message));
        server.close();
    }
    console.log(`\n${passed} passed, ${failed} failed, ${pending.length} pending (old stores, steps 5-6)`);
    await mongoose.disconnect().catch(() => {});
    process.exit(failed ? 1 : 0);
}

main();
