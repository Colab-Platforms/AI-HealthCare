/**
 * Module-by-module end-to-end test on STAGING for the health profile + goals
 * work (steps 1-5): real HTTP against the real app (server.js in-process,
 * crons off), staging DB, this branch's code. Every module runs for an OLD
 * user (coach test persona, restored at the end) and a NEW user (signed up
 * here with the onboarding form, deleted at the end); the signup module also
 * uses a NEW-APP user (bare signup, everything through /api/health-profile).
 *
 * Modules:
 *   M1  Health profile API        GET, section edit, list item add / remove, "none", stale version 409, completeness
 *   M2  Goals via profile API     goal -> targets, pace vs date, 422 consent, targets / consent flag read-only
 *   M3  Old goal screen           GET / PUT /nutrition/goals, 422 + consent, preview writes nothing
 *   M4  Calorie override          typed calories, goal screen resubmit resets them
 *   M5  Daily goals               /nutrition/lifestyle-goals (steps, sleep, water), bad input -> 400, nothing written
 *   M6  Weekly fitness goal       /exercise/goals
 *   M7  Weight log                /nutrition/log-weight -> profile weight, targets, goal, log entry
 *   M8  Signup + old profile edit register with the onboarding goal, PUT /auth/profile goal input + weight edit
 *   M9  Migration                 old stores -> profile, calories unchanged, re-run copies nothing
 *   M10 Activity guard on goals   goal clashing with the profile -> profileAlerts (+ coach)
 * After every module (switch on): every screen shows the profile's numbers
 * (HealthGoal copy, /nutrition/goals, /auth/profile, dashboard, coach, diet
 * generator, /lifestyle-goals, /exercise/goals).
 *
 * Run from server/ (staging only), once per mode:
 *   $env:USE_STAGING_DB="true"; node scripts/goalModulesE2E.js --flag   # GOALS_IN_PROFILE=true (target state)
 *   $env:USE_STAGING_DB="true"; node scripts/goalModulesE2E.js          # switch off (today's behaviour must not change)
 * The auth limiter allows 10 logins / signups per 15 min: leave ~15 min between runs.
 */
process.env.VERCEL = '1';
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
const NEW_EMAILS = [`e2e-mod-new-${RUN}@example.invalid`, `e2e-mod-app-${RUN}@example.invalid`];
const PASSWORD = `E2e-${RUN}-Pw9!`;

// ── reporting: module x user matrix ────────────────────────────────────────
const results = new Map(); // `${module}|${user}` -> { pass, fail }
let current = { module: '-', user: '-' };
const failures = [];
function check(name, ok, detail = '') {
    const key = `${current.module}|${current.user}`;
    const r = results.get(key) || { pass: 0, fail: 0 };
    if (ok) r.pass++; else { r.fail++; failures.push(`[${current.module} / ${current.user}] ${name}  -> ${detail}`); }
    results.set(key, r);
    console.log(`  ${ok ? '✓' : '✗'} ${name}${!ok && detail ? `  -> ${String(detail).slice(0, 400)}` : ''}`);
}
const info = (s) => console.log(`  · ${s}`);

// ── HTTP ───────────────────────────────────────────────────────────────────
let base;
class AuthLimited extends Error {}
async function api(method, url, { token, body } = {}, retried = false) {
    const res = await fetch(`${base}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch { /* empty */ }
    if (res.status === 429) {
        if (/\/api\/auth\/(login|register)/.test(url)) throw new AuthLimited(`${method} ${url} rate limited`);
        if (!retried) { // per-minute write / read limiter: wait it out once
            info(`429 on ${method} ${url}, waiting 61 s`);
            await new Promise((r) => setTimeout(r, 61000));
            return api(method, url, { token, body }, true);
        }
    }
    return { status: res.status, body: json };
}

// ── data helpers ───────────────────────────────────────────────────────────
const M = () => ({
    User: require('../models/User'),
    HealthGoal: require('../models/HealthGoal'),
    FitnessGoal: require('../models/FitnessGoal'),
    HealthProfile: require('../modules/health-profile/models/HealthProfile'),
});
const { computeTargets } = require('../modules/health-profile/services/goalTargets');
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const hp = (id) => M().HealthProfile.findOne({ user: oid(id) }).lean();
const goalDoc = (id) => M().HealthGoal.findOne({ userId: oid(id), isActive: true }).sort({ createdAt: -1 }).lean();
const strip = (t) => (t ? JSON.stringify({ ...t, computedAt: null }) : null);
const r1 = (n) => Math.round(n * 10) / 10;

async function profilePatch(u, section, data, extra = {}) {
    const v = (await hp(u.id))?.version;
    return api('PATCH', `/api/health-profile/${section}`, { token: u.token, body: { data, version: v, ...extra } });
}

async function targetsFollowFormula(label, u) {
    const p = await hp(u.id);
    check(`${label}: stored targets = formula on the stored profile`, strip(p?.targets) === strip(computeTargets(p)), JSON.stringify({ stored: p?.targets?.calories, formula: computeTargets(p)?.calories }));
    return p;
}

// Switch on: every reader shows the profile's numbers.
async function everywhere(label, u) {
    if (!FLAG) return;
    const p = await hp(u.id);
    const t = p?.targets;
    const g = await goalDoc(u.id);
    const [goalsApi, me, dash, life, fit] = await Promise.all([
        api('GET', '/api/nutrition/goals', { token: u.token }),
        api('GET', '/api/auth/profile', { token: u.token }),
        api('GET', '/api/health/dashboard', { token: u.token }),
        api('GET', '/api/nutrition/lifestyle-goals', { token: u.token }),
        api('GET', '/api/exercise/goals', { token: u.token }),
    ]);
    const coach = await require('../modules/ai-coach/context/targets').getTargets(u.id);
    const diet = await require('../services/dietTargets').resolveDietTargets(await M().User.findById(u.id).lean());
    if (t) {
        const seen = {
            'HealthGoal copy': g?.dailyCalorieTarget,
            'GET /nutrition/goals': goalsApi.body?.healthGoal?.dailyCalorieTarget,
            'GET /auth/profile': me.body?.nutritionGoal?.calorieGoal,
            dashboard: dash.body?.goals?.calories,
            coach: coach?.targets?.calories,
            'diet generator': diet?.calorieGoal,
        };
        const wrong = Object.entries(seen).filter(([, v]) => v !== t.calories);
        check(`${label}: all 6 calorie readers = profile ${t.calories}`, wrong.length === 0, JSON.stringify(seen));
        check(`${label}: protein readers = profile ${t.protein}`, g?.macroTargets?.protein === t.protein && me.body?.nutritionGoal?.proteinGoal === t.protein && coach?.targets?.protein === t.protein,
            JSON.stringify({ goal: g?.macroTargets?.protein, api: me.body?.nutritionGoal?.proteinGoal, coach: coach?.targets?.protein }));
    }
    const G = p?.goals || {};
    if (G.stepsPerDay) check(`${label}: /lifestyle-goals = profile`, life.body?.stepGoal === G.stepsPerDay && (!G.sleepHoursPerNight || life.body?.sleepGoalHours === G.sleepHoursPerNight) && (!G.waterMlPerDay || life.body?.waterGoalMl === G.waterMlPerDay), JSON.stringify({ api: life.body, G }));
    if (G.weeklyActiveMinutes) check(`${label}: /exercise/goals = profile`, fit.body?.goal?.weeklyMinutesTarget === G.weeklyActiveMinutes, JSON.stringify(fit.body?.goal));
}

// ── modules ────────────────────────────────────────────────────────────────

async function m1ProfileApi(u) {
    const got = await api('GET', '/api/health-profile', { token: u.token });
    check('GET 200 with profile, version, completeness (7 sections)', got.status === 200 && Number.isInteger(got.body?.version) && got.body?.completeness?.sections?.length === 7, `${got.status}`);
    const v0 = got.body.version;

    const city = await profilePatch(u, 'basic', { city: `E2E City ${RUN}` });
    check('PATCH /basic 200, version +1, completeness in response', city.status === 200 && city.body?.version === v0 + 1 && typeof city.body?.completeness?.percent === 'number', `${city.status} ${city.body?.version}`);

    const add = await api('POST', '/api/health-profile/intolerances/items', { token: u.token, body: { item: { name: `E2E-lactose-${RUN}`, severity: 'mild' } } });
    const itemId = add.body?.itemId;
    check('POST /intolerances/items 200 with itemId, state has_items', add.status === 200 && Boolean(itemId) && add.body?.profile?.intolerances?.state === 'has_items', `${add.status}`);
    const del = await api('DELETE', `/api/health-profile/intolerances/items/${itemId}`, { token: u.token, body: {} });
    const p = await hp(u.id);
    check('DELETE item 200, item gone', del.status === 200 && !(p.intolerances?.items || []).some((i) => String(i._id) === String(itemId)), `${del.status}`);
    if (!(p.intolerances?.items || []).length) {
        const before = (await api('GET', '/api/health-profile/completeness', { token: u.token })).body?.percent;
        const none = await api('POST', '/api/health-profile/intolerances/none', { token: u.token, body: {} });
        const after = (await api('GET', '/api/health-profile/completeness', { token: u.token })).body;
        check('"I have none" 200, completeness goes up, field no longer missing', none.status === 200 && after.percent >= before && !after.missing.some((m) => m.field === 'intolerances'), `${none.status} ${before}->${after.percent}`);
    }
    const stale = await api('PATCH', '/api/health-profile/basic', { token: u.token, body: { data: { city: 'x' }, version: v0 } });
    check('stale version -> 409, nothing saved', stale.status === 409 && (await hp(u.id)).basic?.city === `E2E City ${RUN}`, `${stale.status}`);
    const comp = await api('GET', '/api/health-profile/completeness', { token: u.token });
    check('GET /completeness: labels (english + hinglish) and editSection on missing fields', comp.status === 200 && (comp.body?.missing || []).every((m) => m.label?.english && m.label?.hinglish && m.editSection), `${comp.status}`);
    const bad = await profilePatch(u, 'body', { shoeSize: 9 });
    check('unknown field -> 400', bad.status === 400, `${bad.status}`);
}

async function m2GoalsProfileApi(u) {
    const p0 = await hp(u.id);
    const w = p0.body.weightKg;
    // typed calories always win over the formula: clear them so the formula checks below apply
    const safe = await profilePatch(u, 'goals', { weightDirection: 'gain', targetWeightKg: Math.round(w + 3), paceKgPerWeek: 0.1, fitnessFocus: ['muscle'], calorieTargetManual: null });
    check('goal gain + muscle -> 200, targets muscle_gain', safe.status === 200 && safe.body?.profile?.targets?.goalType === 'muscle_gain', `${safe.status} ${JSON.stringify(safe.body?.profile?.targets || safe.body)}`);
    await targetsFollowFormula('after goal set', u);

    const recomp = await profilePatch(u, 'goals', { weightDirection: 'maintain', fitnessFocus: ['muscle'] });
    const t = recomp.body?.profile?.targets;
    const pr = await hp(u.id);
    const plainMaintain = computeTargets({ ...pr, goals: { ...pr.goals, fitnessFocus: undefined } });
    check('only muscle (maintain + muscle) -> maintenance calories, more protein than plain maintain',
        recomp.status === 200 && t?.goalType === 'maintain' && t?.weeklyRateKg === 0 && t?.calories === plainMaintain.calories && t?.protein > plainMaintain.protein,
        JSON.stringify({ t, plain: [plainMaintain?.calories, plainMaintain?.protein] }));

    const date = new Date(Date.now() + 30 * 7 * 86400000).toISOString();
    await profilePatch(u, 'goals', { weightDirection: 'lose', targetWeightKg: Math.round(w - 3), targetDate: date });
    const pace = await profilePatch(u, 'goals', { paceKgPerWeek: 0.25 });
    const pp = await hp(u.id);
    check('pace replaces an earlier target date (one at a time)', pace.status === 200 && pp.goals.paceKgPerWeek === 0.25 && pp.goals.targetDate === undefined && pp.targets.weeklyRateKg === -0.25, JSON.stringify(pp.goals));
    const both = await profilePatch(u, 'goals', { paceKgPerWeek: 0.3, targetDate: date });
    check('pace + date together -> 400', both.status === 400, `${both.status}`);

    const v = (await hp(u.id)).version;
    const unsafe = await profilePatch(u, 'goals', { paceKgPerWeek: 2 });
    check('unsafe pace -> 422 with consent fields, nothing saved', unsafe.status === 422 && unsafe.body?.requiresConsent === true && unsafe.body?.warningMessage && (await hp(u.id)).version === v, `${unsafe.status}`);
    const ack = await profilePatch(u, 'goals', { paceKgPerWeek: 2 }, { acknowledgeUnsafe: true });
    const pa = await hp(u.id);
    check('confirmed -> 200, consent recorded, calories on the capped pace', ack.status === 200 && pa.goals.unsafePaceAcknowledged === true && Math.abs(pa.targets.weeklyRateKg) < 2, JSON.stringify({ s: ack.status, r: pa.targets?.weeklyRateKg }));
    const backSafe = await profilePatch(u, 'goals', { paceKgPerWeek: 0.25 });
    check('safe again -> consent flag dropped', backSafe.status === 200 && (await hp(u.id)).goals.unsafePaceAcknowledged === undefined, `${backSafe.status}`);

    const t1 = await profilePatch(u, 'targets', { calories: 9999 });
    const t2 = await profilePatch(u, 'goals', { unsafePaceAcknowledged: true });
    const t3 = await profilePatch(u, 'goals', { weightDirection: 'bulk' });
    check('targets / consent flag / bad direction -> 400', t1.status === 400 && t2.status === 400 && t3.status === 400, `${t1.status} ${t2.status} ${t3.status}`);
    await targetsFollowFormula('end of M2', u);
    await everywhere('end of M2', u);
}

async function m3OldGoalScreen(u) {
    const p0 = await hp(u.id);
    const facts = { currentWeight: p0.body.weightKg, height: p0.body.heightCm, age: p0.basic.age || 30, gender: p0.basic.gender };
    const v0 = p0.version;
    const g0 = await goalDoc(u.id);
    const prev = await api('POST', '/api/nutrition/goals/preview', { token: u.token, body: { ...facts, goalType: 'weight_loss', targetWeight: facts.currentWeight - 4, targetWeeks: 24 } });
    check('POST /goals/preview answers (200, or 403 = plan without goalPlanner) and writes nothing',
        [200, 403].includes(prev.status) && (await hp(u.id)).version === v0 && (await goalDoc(u.id))?.dailyCalorieTarget === g0?.dailyCalorieTarget, `${prev.status}`);

    const unsafe = await api('PUT', '/api/nutrition/goals', { token: u.token, body: { ...facts, goalType: 'weight_loss', targetWeight: facts.currentWeight - 10, targetWeeks: 2 } });
    check('PUT unsafe -> 422 { requiresConsent, warningMessage, weeksUsed, timeframeReceived }', unsafe.status === 422 && unsafe.body?.requiresConsent === true && 'weeksUsed' in (unsafe.body || {}) && 'timeframeReceived' in (unsafe.body || {}), `${unsafe.status} ${JSON.stringify(unsafe.body)}`);
    check('...nothing saved', (await hp(u.id)).version === v0, '');

    const ok = await api('PUT', '/api/nutrition/goals', { token: u.token, body: { ...facts, goalType: 'weight_loss', targetWeight: facts.currentWeight - 4, targetWeeks: 24, activityLevel: 'lightly_active' } });
    const p1 = await hp(u.id);
    const g1 = await goalDoc(u.id);
    check('PUT safe -> 200 with healthGoal, profileAlerts, coach keys', ok.status === 200 && ok.body?.healthGoal && 'profileAlerts' in ok.body && 'coach' in ok.body, `${ok.status}`);
    if (FLAG) {
        check('switch on: written to the profile (lose, date, activity) and response = profile targets', p1.goals.weightDirection === 'lose' && Boolean(p1.goals.targetDate) && p1.lifestyle.activityLevel === 'lightly_active'
            && ok.body.healthGoal.dailyCalorieTarget === p1.targets.calories, JSON.stringify({ g: p1.goals.weightDirection, kcal: [ok.body.healthGoal.dailyCalorieTarget, p1.targets?.calories] }));
    } else {
        const expected = require('../models/HealthGoal').computeDraft({ goalType: 'weight_loss', currentWeight: g1.currentWeight, targetWeight: g1.targetWeight, height: g1.height, age: g1.age, gender: g1.gender, activityLevel: g1.activityLevel, targetDate: g1.targetDate, isDiabetic: g1.isDiabetic });
        check('switch off: HealthGoal saved with its own formula (old behaviour)', g1.goalType === 'weight_loss' && g1.dailyCalorieTarget === expected.dailyCalorieTarget, `${g1.dailyCalorieTarget} vs ${expected.dailyCalorieTarget}`);
        check('switch off: profile still gets the body facts + target weight (old bridge)', p1.goals.targetWeightKg === g1.targetWeight && p1.body.weightKg === facts.currentWeight, JSON.stringify(p1.goals));
    }
    const get = await api('GET', '/api/nutrition/goals', { token: u.token });
    check('GET /nutrition/goals 200 = active goal', get.status === 200 && get.body?.healthGoal?.dailyCalorieTarget === (await goalDoc(u.id)).dailyCalorieTarget, `${get.status}`);
    await everywhere('end of M3', u);
}

async function m4CalorieOverride(u) {
    const g = await goalDoc(u.id);
    const kcal = (g?.dailyCalorieTarget || 1800) + 120;
    const r = await api('PATCH', '/api/nutrition/goals/calorie-override', { token: u.token, body: { dailyCalorieTarget: kcal, acknowledgeUnsafe: true } });
    const g1 = await goalDoc(u.id);
    check(`override ${kcal} -> 200, goal shows ${kcal} (manual)`, r.status === 200 && g1.dailyCalorieTarget === kcal && g1.calorieSource === 'manual', `${r.status} ${g1?.dailyCalorieTarget} ${g1?.calorieSource}`);
    const tooLow = await api('PATCH', '/api/nutrition/goals/calorie-override', { token: u.token, body: { dailyCalorieTarget: 300 } });
    check('below the hard floor -> 400', tooLow.status === 400, `${tooLow.status}`);
    if (FLAG) {
        const p = await hp(u.id);
        check('switch on: typed calories live in the profile', p.goals.calorieTargetManual === kcal && p.targets.calories === kcal && p.targets.calorieSource === 'manual', JSON.stringify(p.targets));
    }
    await everywhere('after override', u);
    const p0 = await hp(u.id);
    const reset = await api('PUT', '/api/nutrition/goals', { token: u.token, body: { currentWeight: p0.body.weightKg, height: p0.body.heightCm, age: p0.basic.age || 30, gender: p0.basic.gender, goalType: 'maintenance' } });
    const g2 = await goalDoc(u.id);
    check('goal screen resubmit resets typed calories (auto again)', reset.status === 200 && g2.calorieSource === 'auto', `${reset.status} ${g2?.calorieSource}`);
    if (FLAG) check('switch on: profile typed calories cleared too', (await hp(u.id)).goals.calorieTargetManual === undefined, '');
    await everywhere('end of M4', u);
}

async function m5DailyGoals(u) {
    const set = await api('PATCH', '/api/nutrition/lifestyle-goals', { token: u.token, body: { stepGoal: 9100, sleepGoalHours: 7.5, waterGoalMl: 2600 } });
    const get = await api('GET', '/api/nutrition/lifestyle-goals', { token: u.token });
    check('PATCH 200, GET returns the new step / sleep / water goals', set.status === 200 && get.body?.stepGoal === 9100 && get.body?.sleepGoalHours === 7.5 && get.body?.waterGoalMl === 2600, `${set.status} ${JSON.stringify(get.body)}`);
    if (FLAG) {
        const G = (await hp(u.id)).goals;
        check('switch on: saved in the profile goals', G.stepsPerDay === 9100 && G.sleepHoursPerNight === 7.5 && G.waterMlPerDay === 2600, JSON.stringify(G));
    }
    const v = (await hp(u.id)).version;
    const bad = await api('PATCH', '/api/nutrition/lifestyle-goals', { token: u.token, body: { stepGoal: 10 } });
    check('stepGoal 10 -> 400, nothing written', bad.status === 400 && (await hp(u.id)).version === v && (await api('GET', '/api/nutrition/lifestyle-goals', { token: u.token })).body?.stepGoal === 9100, `${bad.status}`);
    const empty = await api('PATCH', '/api/nutrition/lifestyle-goals', { token: u.token, body: {} });
    check('empty body -> 400', empty.status === 400, `${empty.status}`);
    await everywhere('end of M5', u);
}

async function m6WeeklyFitness(u) {
    const put = await api('PUT', '/api/exercise/goals', { token: u.token, body: { weeklyMinutesTarget: 175, weeklyCaloriesTarget: 2200, weeklyDistanceKmTarget: 12 } });
    const get = await api('GET', '/api/exercise/goals', { token: u.token });
    check('PUT 200, GET returns 175 min / 2200 kcal / 12 km', put.status === 200 && get.body?.goal?.weeklyMinutesTarget === 175 && get.body?.goal?.weeklyCaloriesTarget === 2200 && get.body?.goal?.weeklyDistanceKmTarget === 12, `${put.status} ${JSON.stringify(get.body?.goal)}`);
    const partial = await api('PUT', '/api/exercise/goals', { token: u.token, body: { weeklyMinutesTarget: 200 } });
    const get2 = await api('GET', '/api/exercise/goals', { token: u.token });
    check('partial update keeps the other targets', partial.status === 200 && get2.body?.goal?.weeklyMinutesTarget === 200 && get2.body?.goal?.weeklyDistanceKmTarget === 12, JSON.stringify(get2.body?.goal));
    if (FLAG) {
        const G = (await hp(u.id)).goals;
        check('switch on: saved in the profile goals', G.weeklyActiveMinutes === 200 && G.weeklyWorkoutCalories === 2200 && G.weeklyDistanceKm === 12, JSON.stringify(G));
    }
    await everywhere('end of M6', u);
}

async function m7WeightLog(u) {
    const p0 = await hp(u.id);
    const g0 = await goalDoc(u.id);
    const logs0 = g0?.weeklyWeightLogs?.length || 0;
    const w = r1(p0.body.weightKg - 0.7);
    const r = await api('POST', '/api/nutrition/log-weight', { token: u.token, body: { weight: w } });
    const p1 = await hp(u.id);
    const g1 = await goalDoc(u.id);
    check(`log ${w} kg -> 2xx, profile weight = ${w}`, r.status < 300 && p1.body.weightKg === w, `${r.status} ${p1.body.weightKg}`);
    check('goal current weight follows, one log entry added', g1?.currentWeight === w && (g1?.weeklyWeightLogs?.length || 0) === logs0 + 1, JSON.stringify({ gw: g1?.currentWeight, logs: [logs0, g1?.weeklyWeightLogs?.length] }));
    if (p1.targets) await targetsFollowFormula('after weight log', u);
    if (FLAG) check('switch on: goal calories = profile calories after the log', g1.dailyCalorieTarget === p1.targets?.calories, `${g1.dailyCalorieTarget} vs ${p1.targets?.calories}`);
    await everywhere('end of M7', u);
}

async function m8SignupAndProfileEdit(u, { fresh }) {
    if (fresh) {
        const p = await hp(u.id);
        const g = await goalDoc(u.id);
        check('signup: profile has the onboarding facts (age, diabetes, focus)', p.basic.age === 52 && (p.conditions?.items || []).some((c) => /diabet/i.test(c.name)) && (p.goals.primary || []).includes('Manage Diabetes'), JSON.stringify({ age: p.basic.age, primary: p.goals.primary }));
        check('signup: goal created with the picked pace 0.25', g?.weeklyGoal === 0.25 && g?.goalType === 'weight_loss', JSON.stringify({ pace: g?.weeklyGoal, type: g?.goalType }));
        if (FLAG) check('switch on: signup goal written to the profile, goal is its copy', p.goals.weightDirection === 'lose' && p.goals.paceKgPerWeek === 0.25 && g.dailyCalorieTarget === p.targets?.calories, JSON.stringify({ g: p.goals, kcal: [g?.dailyCalorieTarget, p.targets?.calories] }));
    }
    const p0 = await hp(u.id);
    const edit = await api('PUT', '/api/auth/profile', { token: u.token, body: { profile: { weight: r1(p0.body.weightKg + 1) } } });
    const p1 = await hp(u.id);
    check('PUT /auth/profile weight edit -> 200, profile weight updated', edit.status === 200 && p1.body.weightKg === r1(p0.body.weightKg + 1), `${edit.status} ${p1.body.weightKg}`);
    check('...response nutritionGoal = active goal', edit.body?.nutritionGoal?.calorieGoal === (await goalDoc(u.id))?.dailyCalorieTarget, `${edit.body?.nutritionGoal?.calorieGoal}`);
    const manualBefore = p1.goals.calorieTargetManual;
    const withGoal = await api('PUT', '/api/auth/profile', { token: u.token, body: { nutritionGoal: { goal: 'weight_gain', targetWeight: Math.round(p1.body.weightKg + 2), weeklyGoal: 0.1 } } });
    const p2 = await hp(u.id);
    const g2 = await goalDoc(u.id);
    check('PUT /auth/profile goal input -> 200, goal is weight gain at 0.1', withGoal.status === 200 && g2?.goalType === 'weight_gain' && g2?.weeklyGoal === 0.1, `${withGoal.status} ${g2?.goalType} ${g2?.weeklyGoal}`);
    if (FLAG) check('switch on: goal input written to the profile, typed calories untouched', p2.goals.weightDirection === 'gain' && p2.goals.paceKgPerWeek === 0.1 && p2.goals.calorieTargetManual === manualBefore && g2.dailyCalorieTarget === p2.targets?.calories,
        JSON.stringify({ g: p2.goals, kcal: [g2?.dailyCalorieTarget, p2.targets?.calories] }));
    await everywhere('end of M8', u);
}

async function m8NewAppUser(u) {
    const v0 = (await api('GET', '/api/health-profile', { token: u.token })).body;
    check('bare signup: no goal, no targets', !v0?.profile?.goals?.weightDirection && !v0?.profile?.targets, '');
    await profilePatch(u, 'basic', { age: 29, gender: 'male' });
    await profilePatch(u, 'body', { heightCm: 178, weightKg: 64 });
    await profilePatch(u, 'lifestyle', { activityLevel: 'moderately_active' });
    const g = await profilePatch(u, 'goals', { weightDirection: 'gain', targetWeightKg: 68, paceKgPerWeek: 0.15, fitnessFocus: ['muscle'], stepsPerDay: 10000, weeklyActiveMinutes: 150 });
    const expected = require('../models/HealthGoal').computeDraft({ goalType: 'muscle_gain', currentWeight: 64, targetWeight: 68, height: 178, age: 29, gender: 'male', activityLevel: 'moderately_active', weeklyGoal: 0.15 });
    check('goal via profile API -> targets = HealthGoal formula (lean bulk)', g.status === 200 && g.body?.profile?.targets?.calories === expected.dailyCalorieTarget, `${g.status} ${g.body?.profile?.targets?.calories} vs ${expected.dailyCalorieTarget}`);
    const copy = await goalDoc(u.id);
    if (FLAG) check('switch on: HealthGoal copy made for old readers, same numbers', copy?.dailyCalorieTarget === expected.dailyCalorieTarget, `${copy?.dailyCalorieTarget}`);
    else check('switch off: no HealthGoal needed (profile only)', !copy, `${copy?.dailyCalorieTarget}`);
    const dia = await api('POST', '/api/health-profile/conditions/items', { token: u.token, body: { item: { name: 'Type 2 Diabetes', status: 'active' } } });
    check('adding diabetes -> diabetic macro split', dia.status === 200 && dia.body?.profile?.targets?.carbs !== g.body?.profile?.targets?.carbs, `${dia.status}`);
    await targetsFollowFormula('new-app user', u);
    await everywhere('new-app user', u);
}

async function m9Migration(u) {
    const { migrateUser } = require('./migrateGoalsToProfile');
    // the state before this release: goal only in the old stores
    await mongoose.connection.db.collection('health_profiles').updateOne({ user: oid(u.id) }, {
        $unset: Object.fromEntries(['weightDirection', 'targetDate', 'paceKgPerWeek', 'unsafePaceAcknowledged', 'fitnessFocus', 'stepsPerDay', 'weeklyActiveMinutes',
            'weeklyWorkoutCalories', 'weeklyDistanceKm', 'sleepHoursPerNight', 'waterMlPerDay', 'calorieTargetManual'].map((k) => [`goals.${k}`, '']).concat([['targets', '']])),
    });
    await require('../modules/health-profile/services/profileWriteService').invalidateProfileCaches(u.id);
    const g = await goalDoc(u.id);
    const m = await migrateUser(u.id, { apply: true });
    const p = await hp(u.id);
    check('migration copies the goal back', m.action === 'copied' && Boolean(p.goals.weightDirection), JSON.stringify(m));
    check(`calories unchanged for the user (${g?.dailyCalorieTarget})`, !g || p.targets?.calories === g.dailyCalorieTarget, JSON.stringify({ goal: g?.dailyCalorieTarget, profile: p.targets?.calories, causes: m.causes }));
    if (g?.macroTargets) check('protein unchanged too', p.targets?.protein === g.macroTargets.protein, `${p.targets?.protein} vs ${g.macroTargets.protein}`);
    const again = await migrateUser(u.id, { apply: true });
    check('re-run copies nothing (idempotent)', again.action === 'nothing_to_copy' && (await hp(u.id)).version === p.version, JSON.stringify(again));
    await everywhere('end of M9', u);
}

// Today's nutrition summary (nutrition screen, diet score, nightly insight)
// follows a goal change at once, not only after the next food log.
async function m12TodaySummaryGoal(u) {
    const NutritionSummary = require('../models/NutritionSummary');
    const day = new Date(new Date().toISOString().split('T')[0]);
    const existed = await NutritionSummary.exists({ userId: oid(u.id), date: day });
    await require('../controllers/nutritionController').updateDailySummaryInternal(u.id, day); // what a meal log does
    const plan = await require('../models/PersonalizedDietPlan').findOne({ userId: oid(u.id), isActive: true, validUntil: { $gt: new Date() } })
        .sort({ generatedAt: -1 }).select('nutritionGoals dailyCalorieTarget').lean();
    const planKcal = plan?.nutritionGoals?.dailyCalorieTarget || plan?.dailyCalorieTarget || null;

    const p0 = await hp(u.id);
    const w = p0.body.weightKg;
    const t0 = Date.now();
    const r = await profilePatch(u, 'goals', { weightDirection: 'gain', targetWeightKg: Math.round(w + 3), paceKgPerWeek: 0.2, fitnessFocus: null, calorieTargetManual: null });
    const ms = Date.now() - t0;
    const p1 = await hp(u.id);
    const s = await NutritionSummary.findOne({ userId: oid(u.id), date: day }).lean();
    const want = planKcal || p1.targets?.calories;
    check(`goal change -> today's summary goal = ${planKcal ? `active diet plan ${planKcal} (plan first, as before)` : `profile ${p1.targets?.calories}`} at once`,
        r.status === 200 && s?.calorieGoal === want && (planKcal || s?.proteinGoal === p1.targets?.protein), JSON.stringify({ summary: [s?.calorieGoal, s?.proteinGoal], want, protein: p1.targets?.protein }));
    info(`goal PATCH with the summary refresh took ${ms} ms`);
    const before = s?.calorieGoal;
    const calm = await profilePatch(u, 'basic', { city: `E2E Town ${RUN}` });
    check('unrelated edit (city) leaves the summary goal as is', calm.status === 200 && (await NutritionSummary.findOne({ userId: oid(u.id), date: day }).lean())?.calorieGoal === before, '');
    if (!existed) await NutritionSummary.deleteOne({ userId: oid(u.id), date: day }); // leave no row this test created
}

async function m10ActivityGuard(u, { expectAlert }) {
    const p = await hp(u.id);
    const r = await api('PUT', '/api/nutrition/goals', { token: u.token, body: {
        currentWeight: p.body.weightKg, height: p.body.heightCm, age: p.basic.age || 30, gender: p.basic.gender,
        goalType: 'weight_loss', targetWeight: Math.round(p.body.weightKg - 8), targetWeeks: 10, acknowledgeUnsafe: true,
    } });
    const codes = (r.body?.profileAlerts || []).map((a) => a.code);
    check('goal save returns profileAlerts + coach keys', r.status === 200 && Array.isArray(r.body?.profileAlerts) && 'coach' in r.body, `${r.status}`);
    if (expectAlert) check(`profile clash flagged (${expectAlert.join(' / ')})`, expectAlert.some((c) => codes.includes(c)), JSON.stringify(codes));
    else info(`alerts: ${JSON.stringify(codes)}`);
}

// Step 6 tracker: readers moved to the profile must ignore the old copies.
// The copies are deliberately broken here; a moved reader must still show the
// profile's numbers. Readers not moved yet are listed as pending.
const MOVED_TO_PROFILE = new Set(['coach', 'diet generator', 'GET /nutrition/goals', 'GET /auth/profile', 'dashboard', 'dashboard daily goals', '/lifestyle-goals', '/exercise/goals']);
async function m11ReadersIndependent(u) {
    if (!FLAG) return info('switch off: skipped');
    const db = mongoose.connection.db;
    const p = await hp(u.id);
    if (!p?.targets) return info('no targets: skipped');
    await db.collection('healthgoals').updateMany({ userId: oid(u.id), isActive: true }, { $set: { dailyCalorieTarget: 9999, 'macroTargets.protein': 999 } });
    await db.collection('users').updateOne({ _id: oid(u.id) }, { $set: { 'profile.lifestyle.stepGoal': 1234, 'profile.lifestyle.waterGoalMl': 999 } });
    await db.collection('fitnessgoals').updateMany({ userId: oid(u.id), isActive: true }, { $set: { weeklyMinutesTarget: 9 } });
    const cache = require('../utils/cache');
    await Promise.all([cache.delete(`dashboard:${u.id}`), cache.delete(`health_goal:${u.id}`)]).catch(() => {});
    await require('../modules/health-profile/services/profileWriteService').invalidateProfileCaches(u.id).catch(() => {});
    // the invalidate above re-copies with the switch on: break the copies again after it
    await db.collection('healthgoals').updateMany({ userId: oid(u.id), isActive: true }, { $set: { dailyCalorieTarget: 9999, 'macroTargets.protein': 999 } });
    await db.collection('users').updateOne({ _id: oid(u.id) }, { $set: { 'profile.lifestyle.stepGoal': 1234, 'profile.lifestyle.waterGoalMl': 999 } });
    await db.collection('fitnessgoals').updateMany({ userId: oid(u.id), isActive: true }, { $set: { weeklyMinutesTarget: 9 } });
    await Promise.all([cache.delete(`dashboard:${u.id}`), cache.delete(`health_goal:${u.id}`)]).catch(() => {});

    const t = p.targets;
    const G = p.goals || {};
    const [goalsApi, me, dash, life, fit] = await Promise.all([
        api('GET', '/api/nutrition/goals', { token: u.token }),
        api('GET', '/api/auth/profile', { token: u.token }),
        api('GET', '/api/health/dashboard', { token: u.token }),
        api('GET', '/api/nutrition/lifestyle-goals', { token: u.token }),
        api('GET', '/api/exercise/goals', { token: u.token }),
    ]);
    const coach = await require('../modules/ai-coach/context/targets').getTargets(u.id);
    const diet = await require('../services/dietTargets').resolveDietTargets(await M().User.findById(u.id).lean());
    const readers = {
        coach: coach?.targets?.calories === t.calories && coach?.targets?.protein === t.protein
            && (!G.stepsPerDay || coach?.targets?.steps === G.stepsPerDay) && coach?.targets?.waterMl === (G.waterMlPerDay ?? 2000),
        'diet generator': diet?.calorieGoal === t.calories,
        'GET /nutrition/goals': goalsApi.body?.healthGoal?.dailyCalorieTarget === t.calories,
        'GET /auth/profile': me.body?.nutritionGoal?.calorieGoal === t.calories,
        dashboard: dash.body?.goals?.calories === t.calories,
        'dashboard daily goals': (!G.stepsPerDay || dash.body?.goals?.steps === G.stepsPerDay) && dash.body?.goals?.water === (G.waterMlPerDay ?? 2000) && (!G.sleepHoursPerNight || dash.body?.goals?.sleep === G.sleepHoursPerNight),
        '/lifestyle-goals': (!G.stepsPerDay || life.body?.stepGoal === G.stepsPerDay) && life.body?.waterGoalMl === (G.waterMlPerDay ?? 2000),
        '/exercise/goals': !G.weeklyActiveMinutes || fit.body?.goal?.weeklyMinutesTarget === G.weeklyActiveMinutes,
    };
    for (const [name, ok] of Object.entries(readers)) {
        if (MOVED_TO_PROFILE.has(name)) check(`${name}: reads the profile, broken copy ignored`, ok, JSON.stringify({ coach: coach?.targets, profile: t, G }));
        else info(`${name}: ${ok ? 'already shows the profile' : 'still reads the copy (pending shift)'}`);
    }
    // repair the copies from the profile
    await require('../modules/health-profile/services/goalProjection').projectGoals(u.id);
    const g = await goalDoc(u.id);
    check('copies repaired from the profile', g?.dailyCalorieTarget === t.calories, `${g?.dailyCalorieTarget}`);
}

// ── users ──────────────────────────────────────────────────────────────────

async function snapshot(id) {
    const db = mongoose.connection.db;
    return {
        at: new Date(),
        hp: await db.collection('health_profiles').findOne({ user: oid(id) }),
        goals: await db.collection('healthgoals').find({ userId: oid(id) }).toArray(),
        fitness: await db.collection('fitnessgoals').find({ userId: oid(id) }).toArray(),
        metrics: await db.collection('healthmetrics').find({ userId: oid(id), type: 'weight' }).project({ _id: 1 }).toArray(),
        coach: await db.collection('coach_states').findOne({ user: oid(id) }),
        user: await db.collection('users').findOne({ _id: oid(id) }, { projection: { password: 1, profile: 1, name: 1, phone: 1, healthMetrics: 1 } }),
    };
}
async function restore(id, s) {
    const db = mongoose.connection.db;
    const u = oid(id);
    if (s.hp) await db.collection('health_profiles').replaceOne({ _id: s.hp._id }, s.hp);
    await db.collection('healthgoals').deleteMany({ userId: u });
    if (s.goals.length) await db.collection('healthgoals').insertMany(s.goals);
    await db.collection('fitnessgoals').deleteMany({ userId: u });
    if (s.fitness.length) await db.collection('fitnessgoals').insertMany(s.fitness);
    await db.collection('healthmetrics').deleteMany({ userId: u, type: 'weight', _id: { $nin: s.metrics.map((m) => m._id) } });
    if (s.coach) await db.collection('coach_states').replaceOne({ _id: s.coach._id }, s.coach);
    await db.collection('users').updateOne({ _id: u }, { $set: { password: s.user.password, profile: s.user.profile, healthMetrics: s.user.healthMetrics } });
    await db.collection('profile_history').deleteMany({ user: u, createdAt: { $gte: s.at } });
    await require('../modules/health-profile/services/profileWriteService').invalidateProfileCaches(id);
}

async function otpRegister(email, body) {
    const code = String(100000 + Math.floor(Math.random() * 899999));
    await require('../models/Otp').create({ email, code });
    return api('POST', '/api/auth/register', { body: { ...body, email, password: PASSWORD, otp: code, privacyPolicyAccepted: true } });
}

async function cleanup() {
    const users = await M().User.find({ email: { $in: NEW_EMAILS } }).select('_id').lean();
    const ids = users.map((u) => u._id);
    if (!ids.length) return;
    const db = mongoose.connection.db;
    await Promise.all(['healthgoals', 'fitnessgoals', 'healthmetrics', 'nutritionsummaries', 'consentlogs', 'refreshtokens'].map((c) => db.collection(c).deleteMany({ userId: { $in: ids } }))
        .concat(['health_profiles', 'profile_history', 'coach_states'].map((c) => db.collection(c).deleteMany({ user: { $in: ids } })))
        .concat([db.collection('notificationpreferences').deleteMany({ $or: [{ user: { $in: ids } }, { userId: { $in: ids } }] }), db.collection('otps').deleteMany({ email: { $in: NEW_EMAILS } })]));
    await M().User.deleteMany({ _id: { $in: ids } });
    console.log(`\nCleanup: removed ${ids.length} e2e user(s).`);
}

const MODULES = [
    ['M1 Health profile API', m1ProfileApi],
    ['M2 Goals via profile API', m2GoalsProfileApi],
    ['M3 Old goal screen', m3OldGoalScreen],
    ['M4 Calorie override', m4CalorieOverride],
    ['M5 Daily goals', m5DailyGoals],
    ['M6 Weekly fitness goal', m6WeeklyFitness],
    ['M7 Weight log', m7WeightLog],
    ['M11 Readers ignore old copies (step 6)', m11ReadersIndependent],
    ['M12 Today summary follows the goal', m12TodaySummaryGoal],
];

async function runModules(u, extra) {
    for (const [name, fn] of MODULES) {
        current = { module: name, user: u.label };
        console.log(`\n── ${name} · ${u.label} ──`);
        try { await fn(u); } catch (err) { if (err instanceof AuthLimited) throw err; check('module ran without crashing', false, err.stack?.split('\n').slice(0, 3).join(' | ')); }
    }
    for (const [name, fn] of extra) {
        current = { module: name, user: u.label };
        console.log(`\n── ${name} · ${u.label} ──`);
        try { await fn(u); } catch (err) { if (err instanceof AuthLimited) throw err; check('module ran without crashing', false, err.stack?.split('\n').slice(0, 3).join(' | ')); }
    }
}

async function main() {
    const app = require('../server');
    for (let i = 0; i < 60 && mongoose.connection.readyState !== 1; i++) await new Promise((r) => setTimeout(r, 500));
    if (!/staging$/i.test(mongoose.connection.name)) { console.error(`Refusing: DB "${mongoose.connection.name}" is not staging.`); process.exit(1); }
    const server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    console.log(`App on ${base}, DB ${mongoose.connection.name}, goals in HealthProfile (always since step 7a)`);

    let persona = null;
    let snap = null;
    try {
        // OLD user
        for (const email of PERSONAS) { persona = await M().User.findOne({ email }).select('_id email').lean(); if (persona) break; }
        if (!persona) throw new Error('no coach test persona on staging');
        snap = await snapshot(persona._id);
        const doc = await M().User.findById(persona._id);
        doc.password = PASSWORD;
        await doc.save();
        const li = await api('POST', '/api/auth/login', { body: { email: persona.email, password: PASSWORD } });
        if (li.status !== 200) throw new Error(`persona login ${li.status}`);
        const old = { id: String(persona._id), token: li.body.token, label: 'old user' };
        await runModules(old, [
            ['M8 Signup + old profile edit', (u) => m8SignupAndProfileEdit(u, { fresh: false })],
            ['M9 Migration', m9Migration],
            ['M10 Activity guard on goals', (u) => m10ActivityGuard(u, { expectAlert: ['goal_older_loss', 'goal_hypo_meds', 'goal_fast_with_condition'] })],
        ]);

        // NEW user: onboarding form with a goal
        const reg = await otpRegister(NEW_EMAILS[0], {
            name: 'E2E Module New',
            profile: { age: 52, gender: 'female', height: 160, weight: 82, activityLevel: 'lightly_active', isDiabetic: 'yes', goals: ['Manage Diabetes'] },
            nutritionGoal: { goal: 'weight_loss', targetWeight: 72, weeklyGoal: 0.25 },
        });
        if (reg.status !== 201) throw new Error(`register ${reg.status} ${JSON.stringify(reg.body)?.slice(0, 200)}`);
        const nu = { id: String((await M().User.findOne({ email: NEW_EMAILS[0] }).lean())._id), token: reg.body.token, label: 'new user' };
        current = { module: 'M8 Signup + old profile edit', user: nu.label };
        console.log('\n── M8 Signup + old profile edit · new user (signup checked first) ──');
        await m8SignupAndProfileEdit(nu, { fresh: true });
        await runModules(nu, [
            ['M9 Migration', m9Migration],
            ['M10 Activity guard on goals', (u) => m10ActivityGuard(u, { expectAlert: ['goal_fast_with_condition', 'goal_very_low_calories'] })],
        ]);

        // NEW-APP user: bare signup, profile API only
        const reg2 = await otpRegister(NEW_EMAILS[1], { name: 'E2E Module App' });
        if (reg2.status !== 201) throw new Error(`bare register ${reg2.status}`);
        const app2 = { id: String((await M().User.findOne({ email: NEW_EMAILS[1] }).lean())._id), token: reg2.body.token, label: 'new-app user' };
        current = { module: 'M8 Signup (new app flow)', user: app2.label };
        console.log('\n── M8 Signup (new app flow) · new-app user ──');
        await m8NewAppUser(app2);
    } catch (err) {
        current = { module: 'run', user: '-' };
        check('run completed', false, err instanceof AuthLimited ? `${err.message}: wait 15 min and run again` : (err.stack || err.message));
    } finally {
        if (persona && snap) { await restore(persona._id, snap).catch((e) => console.error('restore failed:', e.message)); console.log('\n(persona restored)'); }
        await cleanup().catch((e) => console.error('cleanup failed:', e.message));
        server.close();
    }

    console.log(`\n══ RESULT (GOALS_IN_PROFILE=${FLAG}) ══`);
    const users = ['old user', 'new user', 'new-app user'];
    const mods = [...new Set([...results.keys()].map((k) => k.split('|')[0]))];
    console.log(['module'.padEnd(30), ...users.map((u) => u.padEnd(14))].join(''));
    for (const m of mods) {
        console.log([m.padEnd(30), ...users.map((u) => {
            const r = results.get(`${m}|${u}`);
            return (r ? (r.fail ? `✗ ${r.pass}/${r.pass + r.fail}` : `✓ ${r.pass}/${r.pass}`) : '-').padEnd(14);
        })].join(''));
    }
    const total = [...results.values()].reduce((a, r) => ({ pass: a.pass + r.pass, fail: a.fail + r.fail }), { pass: 0, fail: 0 });
    console.log(`\n${total.pass} passed, ${total.fail} failed`);
    if (failures.length) console.log(`\nFailures:\n${failures.map((f) => `  ${f.slice(0, 500)}`).join('\n')}`);
    await mongoose.disconnect().catch(() => {});
    process.exit(total.fail ? 1 : 0);
}

main();
