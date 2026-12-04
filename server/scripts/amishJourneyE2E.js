/**
 * Real-user journey on STAGING (4 Dec): one new user "Amish" signs up and uses
 * every module like a person would, over real HTTP against the real app
 * (server.js in-process, staging DB). After each step the screens are checked
 * against HealthProfile: nothing missed, nothing contradicting.
 *
 * Only outside calls are stubbed: the report AI (returns a fixed analysis),
 * the diet-plan AI (captures what the plan was asked with), QStash, email, push.
 *
 * Run from server/:  USE_STAGING_DB=true node scripts/amishJourneyE2E.js
 * Writes the result to scripts/out/amishJourney.json (for the PDF). Cleans up after itself.
 */
process.env.VERCEL = '1';
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
if (process.env.USE_STAGING_DB !== 'true') { console.error('Staging only (USE_STAGING_DB=true).'); process.exit(1); }

const mongoose = require('mongoose');
const RUN = Date.now().toString(36);
const EMAIL = `amish-journey-${RUN}@example.invalid`;
const PASSWORD = `Aj-${RUN}-Pw9!`;

// ── stubs (before the app loads, so controllers take these references) ──
const ai = require('../services/aiService');
let nextReport = null;
let reportAiUser = null;
ai.analyzeHealthReport = async (text, user) => { reportAiUser = user; return JSON.parse(JSON.stringify(nextReport)); };
const dietAI = require('../services/dietRecommendationAI');
let dietAsked = null;
dietAI.generatePersonalizedDietPlan = async (userData) => {
    dietAsked = userData;
    const meal = (name) => ({ name, calories: 400, protein: 20, carbs: 50, fats: 12, foodItems: [{ name }] });
    const day = { breakfast: [meal('Poha')], lunch: [meal('Dal chawal')], dinner: [meal('Roti sabzi')], snacks: [meal('Fruit')] };
    return { mealPlan: day, dailyMealPlans: Array.from({ length: 7 }, () => day), recommendations: [], dietaryDo: [], dietaryDont: [] };
};
const queue = require('../services/queueService');
const queued = [];
queue.enqueueTask = async (type, payload) => {
    queued.push(type);
    if (type === 'process-diet') {
        setImmediate(() => require('../controllers/dietRecommendationController').processDietBG(
            { body: payload }, { status() { return this; }, json() {}, end() {}, headersSent: false }));
    }
    return { messageId: 'stub' };
};
require('../services/emailService').sendReportAnalysisComplete = async () => {};
require('../services/lifecycleNotificationService').notifyReportReady = async () => {};

// ── reporting ──
const results = []; // { module, step, ok, detail }
let mod = '-';
const failures = [];
function check(step, ok, detail = '') {
    results.push({ module: mod, step, ok: Boolean(ok), detail: ok ? '' : String(detail).slice(0, 300) });
    if (!ok) failures.push(`[${mod}] ${step} -> ${detail}`);
    console.log(`  ${ok ? '✓' : '✗'} ${step}${!ok && detail ? `  -> ${String(detail).slice(0, 300)}` : ''}`);
}
const info = (s) => console.log(`  · ${s}`);

let base;
let token;
async function api(method, url, body) {
    const res = await fetch(`${base}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch { /* empty */ }
    if (res.status === 429) { info(`429 on ${method} ${url}, waiting 61 s`); await new Promise((r) => setTimeout(r, 61000)); return api(method, url, body); }
    return { status: res.status, body: json };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const codes = (r) => (r?.body?.profileAlerts || []).map((a) => a.code);
let userId;
const HP = () => require('../modules/health-profile/models/HealthProfile').findOne({ user: userId }).lean();
async function profileView() { return (await api('GET', '/api/health-profile')).body; }

// ── modules ──
async function m1Signup() {
    const code = String(100000 + Math.floor(Math.random() * 899999));
    await require('../models/Otp').create({ email: EMAIL, code });
    const reg = await api('POST', '/api/auth/register', { name: 'Amish Kumar', email: EMAIL, password: PASSWORD, otp: code, privacyPolicyAccepted: true });
    check('signup works', reg.status === 201, `${reg.status} ${JSON.stringify(reg.body)?.slice(0, 200)}`);
    token = reg.body.token;
    userId = (await require('../models/User').findOne({ email: EMAIL }).lean())._id;

    const steps = [
        ['basic', { dateOfBirth: '1996-05-10', gender: 'male', city: 'Mumbai' }],
        ['body', { heightCm: 175, weightKg: 82 }],
        ['diet', { preference: 'non-vegetarian' }],
        ['lifestyle', { smoking: 'never', alcohol: 'never' }],
    ];
    for (const [s, data] of steps) {
        const r = await api('PATCH', `/api/health-profile/${s}`, { data });
        check(`profile: save ${s}`, r.status === 200, `${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`);
    }
    const al = await api('POST', '/api/health-profile/allergies/items', { item: { allergen: 'Peanut', type: 'food', severity: 'severe' } });
    check('profile: add peanut allergy', al.status === 200 || al.status === 201, `${al.status} ${JSON.stringify(al.body)?.slice(0, 200)}`);
    await api('POST', '/api/health-profile/conditions/none', {});
    await api('POST', '/api/health-profile/medications/none', {});

    const hp = await HP();
    check('HealthProfile has age 30, male, 175 cm, 82 kg, non-veg, peanut', hp.basic.gender === 'male' && hp.body.heightCm === 175 && hp.body.weightKg === 82 && hp.diet.preference === 'non-vegetarian' && hp.allergies.items.some((a) => a.allergen === 'Peanut'), JSON.stringify({ b: hp.basic, body: hp.body, d: hp.diet?.preference }));
    const me = (await api('GET', '/api/auth/profile')).body;
    const p = me?.profile || me?.user?.profile || {};
    check('old profile screen (/auth/profile) shows the same weight, height, allergy', p.weight === 82 && p.height === 175 && (p.allergies || []).some((a) => /peanut/i.test(a)), JSON.stringify({ w: p.weight, h: p.height, a: p.allergies }));
    check('targets calculated from the profile (calories set)', Number(hp.targets?.calories) > 0, JSON.stringify(hp.targets));
}

async function m2Food() {
    const meal = (name, nutrition = {}, ingredients = []) => api('POST', '/api/nutrition/log-meal', {
        mealType: 'snack', timestamp: new Date().toISOString(),
        foodItems: [{ name, quantity: '1 serving', nutrition: { calories: 250, protein: 6, carbs: 30, fats: 10, sugar: 8, sodium: 300, ...nutrition }, ingredients: ingredients.map((n) => ({ name: n })) }],
    });
    const peanut = await meal('Chikki', {}, ['peanut', 'jaggery']);
    check('meal with peanut (as ingredient) -> allergy alert', peanut.status === 200 && codes(peanut).some((c) => /allerg/.test(c)), `${peanut.status} ${codes(peanut)}`);
    const dal = await meal('Moong dal');
    check('plain moong dal -> no alerts', dal.status === 200 && codes(dal).length === 0, codes(dal));
    const chicken = await meal('Chicken curry', { protein: 30 });
    check('chicken for a non-veg user -> no diet alert', chicken.status === 200 && !codes(chicken).some((c) => /diet/.test(c)), codes(chicken));
    const sum = await api('GET', '/api/nutrition/summary/daily');
    const hp = await HP();
    const goal = sum.body?.goals?.calories ?? sum.body?.summary?.calorieGoal ?? sum.body?.calorieGoal ?? sum.body?.data?.goals?.calories;
    info(`daily summary calorie goal ${goal}, profile target ${hp.targets?.calories}`);
    check('today\'s food summary goal = HealthProfile calories', Number(goal) === Number(hp.targets?.calories), JSON.stringify(sum.body)?.slice(0, 300));
}

async function m3ExerciseBaseline() {
    const r = await api('POST', '/api/exercise/check', { activityType: 'running', intensity: 'medium', duration: 30 });
    check('healthy user, 30 min run -> no warnings', r.status === 200 && (r.body.alerts || r.body.profileAlerts || []).length === 0, JSON.stringify(r.body)?.slice(0, 300));
    const log = await api('POST', '/api/exercise/log', { activityType: 'walking', duration: 30, intensity: 'low' });
    check('walk logged', log.status === 200 || log.status === 201, `${log.status} ${JSON.stringify(log.body)?.slice(0, 200)}`);
    const kcal = log.body?.exerciseLog?.caloriesBurned ?? log.body?.log?.caloriesBurned ?? log.body?.data?.caloriesBurned;
    info(`walk calories ${kcal} (weight 82 kg from profile)`);
    check('walk calories use the profile weight (about 3.5 MET x 82 kg x 0.5 h = 100-180 kcal)', kcal >= 100 && kcal <= 180, kcal);
}

async function m4WaterSleepGoals() {
    const set = await api('PATCH', '/api/nutrition/lifestyle-goals', { stepGoal: 9000, sleepGoalHours: 7.5, waterGoalMl: 3000 });
    check('daily goals saved', set.status === 200, `${set.status} ${JSON.stringify(set.body)?.slice(0, 200)}`);
    const hp = await HP();
    check('goals stored in HealthProfile goals', hp.goals?.waterMlPerDay === 3000 && Number(hp.goals?.sleepHoursPerNight) === 7.5, JSON.stringify(hp.goals));
    const w = await api('POST', '/api/nutrition/log-water', { waterIntake: 1500 });
    check('water logged 1500 ml', w.status === 200 && w.body.totalMl === 1500, JSON.stringify(w.body)?.slice(0, 200));
    const sl = await api('POST', '/api/wearables/sleep', { deviceType: 'manual', sleepData: { date: new Date().toISOString().slice(0, 10), totalSleepMinutes: 360 } });
    check('sleep logged (6 h)', sl.status === 200, `${sl.status} ${JSON.stringify(sl.body)?.slice(0, 200)}`);
    const lg = (await api('GET', '/api/nutrition/lifestyle-goals')).body;
    check('goals screen reads back 7.5 h sleep / 3000 ml / 9000 steps', JSON.stringify(lg).includes('7.5') && JSON.stringify(lg).includes('3000') && JSON.stringify(lg).includes('9000'), JSON.stringify(lg)?.slice(0, 300));
    const bad = await api('PATCH', '/api/nutrition/lifestyle-goals', { waterGoalMl: 50 });
    check('impossible water goal refused', bad.status === 400, bad.status);
}

async function m5Weight() {
    const a = await api('POST', '/api/metrics', { type: 'weight', value: 80, unit: 'kg' });
    check('weight 80 via /api/metrics saved', a.status === 201, `${a.status} ${JSON.stringify(a.body)?.slice(0, 200)}`);
    let hp = await HP();
    check('profile weight follows (80)', hp.body.weightKg === 80, hp.body.weightKg);
    const b = await api('POST', '/api/nutrition/log-weight', { weight: 79.5 });
    check('weight 79.5 via weight screen saved', b.status === 200 || b.status === 201, `${b.status} ${JSON.stringify(b.body)?.slice(0, 200)}`);
    hp = await HP();
    check('profile weight follows (79.5)', hp.body.weightKg === 79.5, hp.body.weightKg);
    const typo = await api('POST', '/api/metrics', { type: 'weight', value: 795, unit: 'kg' });
    check('typo 795 kg refused, profile untouched', typo.status === 400 && (await HP()).body.weightKg === 79.5, typo.status);
    const lb = await api('POST', '/api/metrics', { type: 'weight', value: 175, unit: 'lbs' });
    hp = await HP();
    check('175 lbs saved as 79.38 kg in profile', lb.status === 201 && Math.abs(hp.body.weightKg - 79.38) < 0.01, `${lb.status} ${hp.body.weightKg}`);
    const me = (await api('GET', '/api/auth/profile')).body;
    const p = me?.profile || me?.user?.profile || {};
    check('old profile screen shows the new weight', Math.abs(p.weight - 79.38) < 0.01, p.weight);
}

async function m6Supplements() {
    const make = (name) => api('POST', '/api/supplements', { name, form: 'capsule', schedule: { frequency: 'once', times: ['08:00'] }, timezone: 'Asia/Kolkata' });
    const d = await make('Vitamin D3');
    check('Vitamin D3 added, no warnings', (d.status === 201 || d.status === 200) && (d.body.profileAlerts || []).length === 0, `${d.status} ${JSON.stringify(d.body)?.slice(0, 250)}`);
    const pw = await make('C4 Pre-workout');
    info(`pre-workout alerts before any BP: ${codes(pw)}`);
    check('pre-workout for a healthy user -> no BP warning yet', !codes(pw).includes('sup_vital_bp'), codes(pw));
    m6Supplements.ids = [d.body?.data?._id || d.body?._id || d.body?.supplement?._id, pw.body?.data?._id || pw.body?._id || pw.body?.supplement?._id].filter(Boolean);
}

async function m7Reports() {
    const ctrl = require('../controllers/healthController');
    const HealthReport = require('../models/HealthReport');
    const upload = async (analysis, reportDate) => {
        nextReport = { documentCategory: 'lab_report', documentType: 'Blood Test', reportDate, summary: 's', ...analysis };
        const r = await HealthReport.create({ user: userId, reportType: 'Blood Test', status: 'processing' });
        await ctrl._processReportInternal(userId, r._id, 'application/pdf', 'HbA1c 7.1 % LDL Cholesterol 170 mg/dL', Buffer.from('x'));
        return HealthReport.findById(r._id).lean();
    };
    const mine = await upload({ patientName: 'Amish Kumar', patientAge: 30, patientGender: 'Male', metrics: {
        HbA1c: { value: 7.1, unit: '%', status: 'high', normalRange: '4-5.6' },
        'LDL Cholesterol': { value: 170, unit: 'mg/dL', status: 'high', normalRange: '0-100' },
        'Vitamin D': { value: 14, unit: 'ng/mL', status: 'low', normalRange: '30-100' },
    } }, '2026-11-20');
    check('own report analysed, owner = self', mine.status === 'completed' && mine.owner?.verdict === 'self', `${mine.status} ${mine.owner?.verdict}`);
    check('no name sent to the report AI', reportAiUser && reportAiUser.name === undefined, JSON.stringify(reportAiUser)?.slice(0, 120));
    check('no score on the report', mine.aiAnalysis?.healthScore === undefined, mine.aiAnalysis?.healthScore);
    let hp = await HP();
    check('labFindings: HbA1c, LDL, Vitamin D', ['HbA1c', 'LDL Cholesterol', 'Vitamin D'].every((k) => hp.labFindings.items.some((i) => i.key === k)), JSON.stringify(hp.labFindings.items.map((i) => i.key)));
    check('report asks "doctor told you diabetes? / cholesterol?" (no condition added yet)', (mine.profileSuggestions || []).map((s) => s.key).sort().join() === 'cholesterol,diabetes' && hp.conditions.items.length === 0, JSON.stringify(mine.profileSuggestions?.map((s) => s.key)));

    const no = await api('POST', `/api/health/reports/${mine._id}/profile-suggestions/diabetes`, { answer: 'no' });
    check('user says "no" to diabetes -> nothing added', no.status === 200 && (await HP()).conditions.items.length === 0, `${no.status}`);

    const sweet = await api('POST', '/api/nutrition/log-meal', { mealType: 'snack', timestamp: new Date().toISOString(), foodItems: [{ name: 'Gulab jamun', nutrition: { calories: 300, sugar: 30, fats: 12, sodium: 50 } }] });
    check('gulab jamun -> warning naming the HbA1c 7.1 report', codes(sweet).includes('meal_lab') && JSON.stringify(sweet.body.profileAlerts).includes('7.1'), JSON.stringify(sweet.body.profileAlerts)?.slice(0, 300));
    const fried = await api('POST', '/api/nutrition/log-meal', { mealType: 'snack', timestamp: new Date().toISOString(), foodItems: [{ name: 'Samosa', nutrition: { calories: 300, fats: 18, sodium: 400 } }] });
    check('samosa -> cholesterol warning (LDL 170)', JSON.stringify(fried.body.profileAlerts || []).includes('LDL'), JSON.stringify(fried.body.profileAlerts)?.slice(0, 300));

    const dad = await upload({ patientName: 'Rajesh Kumar', patientAge: 60, patientGender: 'Male', metrics: { 'Uric Acid': { value: 9.5, unit: 'mg/dL', status: 'high', normalRange: '3.5-7.2' } } }, '2026-11-22');
    hp = await HP();
    check("father's report: asked whose it is; his uric acid not in Amish's profile", dad.owner?.verdict === 'needs_confirmation' && !hp.labFindings.items.some((i) => /uric/i.test(i.key)), `${dad.owner?.verdict} ${hp.labFindings.items.map((i) => i.key)}`);
    const mutton = await api('POST', '/api/nutrition/log-meal', { mealType: 'dinner', timestamp: new Date().toISOString(), foodItems: [{ name: 'Mutton curry', nutrition: { calories: 500, protein: 35, fats: 25 } }] });
    check("mutton -> no uric acid warning from father's report", !JSON.stringify(mutton.body.profileAlerts || []).toLowerCase().includes('uric'), JSON.stringify(mutton.body.profileAlerts)?.slice(0, 200));

    const misread = await upload({ patientName: 'Amish Kumar', patientAge: 30, patientGender: 'Male', metrics: { HbA1c: { value: 65, unit: '%', status: 'high', normalRange: '4-5.6' } } }, '2026-11-28');
    hp = await HP();
    check('HbA1c "65" (misread 6.5) flagged, profile keeps 7.1', (misread.valueChecks || []).some((c) => c.key === 'HbA1c' && c.status === 'suspect') && hp.labFindings.items.find((i) => i.key === 'HbA1c')?.value === 7.1, JSON.stringify(misread.valueChecks));
    const fix = await api('POST', `/api/health/reports/${misread._id}/value-checks/HbA1c`, { action: 'correct', value: 6.5 });
    hp = await HP();
    const a1c = hp.labFindings.items.find((i) => i.key === 'HbA1c');
    check('user corrects to 6.5 -> profile HbA1c 6.5, trend improving', fix.status === 200 && a1c?.value === 6.5 && a1c?.trend === 'improving', JSON.stringify(a1c));
    const cmp = await api('GET', `/api/health/reports/${misread._id}/compare`);
    const ch = cmp.body?.comparison?.metricChanges?.find((m) => m.name === 'HbA1c');
    check('compare: HbA1c 7.1 -> 6.5 = better', cmp.status === 200 && ch?.change === 'better' && ch.previousValue === 7.1, `${cmp.status} ${JSON.stringify(ch)}`);
    const dadCmp = await api('GET', `/api/health/reports/${dad._id}/compare`);
    check("father's report not compared with Amish's", dadCmp.status === 409, dadCmp.status);
    m7Reports.mine = mine;
}

async function m8DietPlan() {
    await require('../models/User').updateOne({ _id: userId }, { $set: { subscription: { plan: m8DietPlan.planKey, billingCycle: 'monthly', status: 'active', currentPeriodEnd: new Date(Date.now() + 30 * 86400000) } } });
    require('../utils/userCache').invalidate?.(userId);
    const g = await api('POST', '/api/diet-recommendations/diet-plan/generate', {});
    check('diet plan generation starts', g.status === 200, `${g.status} ${JSON.stringify(g.body)?.slice(0, 200)}`);
    for (let i = 0; i < 40 && !dietAsked; i++) await sleep(250);
    for (let i = 0; i < 40; i++) { const a = await api('GET', '/api/diet-recommendations/diet-plan/active'); if (a.body?.dietPlan?.status === 'completed') break; await sleep(250); }
    const u = dietAsked || {};
    info(`plan asked with: conditions=${JSON.stringify(u.medicalConditions)} allergies=${JSON.stringify(u.allergies)} deficiencies=${JSON.stringify((u.deficiencies || []).map((d) => d.nutrient))}`);
    check('plan gets the peanut allergy from HealthProfile', (u.allergies || []).includes('Peanut'), JSON.stringify(u.allergies));
    check('plan gets lab results (sugar, cholesterol) as conditions', (u.medicalConditions || []).some((c) => /blood sugar/i.test(c)) && (u.medicalConditions || []).some((c) => /cholesterol/i.test(c)), JSON.stringify(u.medicalConditions));
    check('plan gets Vitamin D low as a deficiency (from labFindings)', (u.deficiencies || []).some((d) => /vitamin d/i.test(d.nutrient)), JSON.stringify(u.deficiencies));
    check("father's uric acid not in the plan", !JSON.stringify(u).toLowerCase().includes('uric'), '');
    check('plan calories = HealthProfile calories', Number(u.nutritionGoals?.dailyCalories) === Number((await HP()).targets?.calories), `${u.nutritionGoals?.dailyCalories} vs ${(await HP()).targets?.calories}`);
    check('plan diet type non-veg', u.dietaryPreference === 'non-vegetarian', u.dietaryPreference);
    const a = await api('GET', '/api/diet-recommendations/diet-plan/active');
    check('fresh plan is not stale', a.body?.dietPlan?.status === 'completed' && a.body?.staleness?.isStale === false, JSON.stringify(a.body?.staleness));
    await api('POST', '/api/health-profile/allergies/items', { item: { allergen: 'Shellfish', type: 'food', severity: 'moderate' } });
    await sleep(300);
    const b = await api('GET', '/api/diet-recommendations/diet-plan/active');
    const hc = (b.body?.staleness?.reasons || []).find((r) => r.code === 'HEALTH_CHANGED');
    check('new allergy -> plan flagged HEALTH_CHANGED (shellfish added)', hc && JSON.stringify(hc).includes('shellfish'), JSON.stringify(b.body?.staleness));
}

async function m9Vitals() {
    const bp = (s, d) => api('POST', '/api/metrics/blood-pressure', { systolic: s, diastolic: d });
    const typo = await bp(1500, 95);
    check('BP typo 1500/95 refused', typo.status === 400, typo.status);
    await bp(152, 96);
    let hp = await HP();
    check('one high BP reading -> no finding yet', !hp.vitalFindings?.bp?.status, JSON.stringify(hp.vitalFindings));
    const achaar1 = await api('POST', '/api/nutrition/log-meal', { mealType: 'lunch', timestamp: new Date().toISOString(), foodItems: [{ name: 'Paratha with achaar', nutrition: { calories: 400, sodium: 600 } }] });
    check('achaar after 1 reading -> no BP warning', !codes(achaar1).includes('meal_vital_bp'), codes(achaar1));
    await bp(148, 94);
    await bp(155, 98);
    hp = await HP();
    check('3 high readings -> vitalFindings.bp high (avg 152/96)', hp.vitalFindings?.bp?.status === 'high' && hp.vitalFindings.bp.avgSystolic === 152 && hp.vitalFindings.bp.avgDiastolic === 96, JSON.stringify(hp.vitalFindings?.bp));
    check('no condition added by itself', !hp.conditions.items.some((c) => /pressure|hypert/i.test(c.name)), JSON.stringify(hp.conditions.items.map((c) => c.name)));

    const achaar = await api('POST', '/api/nutrition/log-meal', { mealType: 'lunch', timestamp: new Date().toISOString(), foodItems: [{ name: 'Paratha with achaar', nutrition: { calories: 400, sodium: 600 } }] });
    check('achaar -> BP warning with the readings', codes(achaar).includes('meal_vital_bp') && JSON.stringify(achaar.body.profileAlerts).includes('152/96'), JSON.stringify(achaar.body.profileAlerts)?.slice(0, 300));
    const lift = await api('POST', '/api/exercise/check', { activityType: 'weightlifting', intensity: 'high', duration: 45 });
    const liftAlerts = lift.body.alerts || lift.body.profileAlerts || [];
    check('heavy weightlifting -> BP caution', liftAlerts.some((a) => a.code === 'exercise_vital_bp'), JSON.stringify(lift.body)?.slice(0, 300));
    const walk = await api('POST', '/api/exercise/check', { activityType: 'walking', intensity: 'low', duration: 30 });
    check('walking -> no BP warning', !(walk.body.alerts || walk.body.profileAlerts || []).some((a) => /bp/.test(a.code)), JSON.stringify(walk.body)?.slice(0, 200));
    const pw = await api('POST', '/api/supplements', { name: 'Pre-workout booster', form: 'powder', schedule: { frequency: 'once', times: ['07:00'] }, timezone: 'Asia/Kolkata' });
    check('adding a pre-workout now -> BP warning', codes(pw).includes('sup_vital_bp'), JSON.stringify(pw.body?.profileAlerts)?.slice(0, 200));
    const plan = await api('GET', '/api/diet-recommendations/diet-plan/active');
    check('diet plan flagged NEW_VITAL_READING', (plan.body?.staleness?.reasons || []).some((r) => r.code === 'NEW_VITAL_READING'), JSON.stringify(plan.body?.staleness?.reasons)?.slice(0, 300));

    const q = await api('GET', '/api/metrics/profile-questions');
    const qs = q.body?.questions || [];
    check('app asks "doctor told you high BP?"', qs.some((x) => x.key === 'hypertension'), JSON.stringify(qs)?.slice(0, 300));
    info(`open questions: ${qs.map((x) => x.key)}`);
    check('diabetes NOT asked again (user said "no" on the report)', !qs.some((x) => x.key === 'diabetes'), JSON.stringify(qs.map((x) => x.key)));

    const yes = await api('POST', '/api/metrics/profile-questions/hypertension', { answer: 'yes' });
    hp = await HP();
    check('"yes" -> High blood pressure in the profile', yes.status === 200 && hp.conditions.items.some((c) => c.name === 'High blood pressure'), `${yes.status} ${hp.conditions.items.map((c) => c.name)}`);
    const again = await api('POST', '/api/metrics/profile-questions/hypertension', { answer: 'yes' });
    check('second tap -> 409, condition added once', again.status === 409 && hp.conditions.items.filter((c) => c.name === 'High blood pressure').length === 1, again.status);
    const lift2 = await api('POST', '/api/exercise/check', { activityType: 'weightlifting', intensity: 'high', duration: 45 });
    const l2 = (lift2.body.alerts || []).map((a) => a.code);
    check('after "yes": one BP warning on lifting (condition rule), not two', l2.filter((c) => /bp/.test(c)).length === 1, JSON.stringify(l2));
    const me = (await api('GET', '/api/auth/profile')).body;
    const p = me?.profile || me?.user?.profile || {};
    check('old profile screen shows the new condition', JSON.stringify(p).toLowerCase().includes('high blood pressure'), JSON.stringify(p.chronicConditions || p.healthConditions));

    const h = await api('POST', '/api/metrics/hba1c', { value: 72 });
    check('HbA1c 72 (typo) refused', h.status === 400, h.status);
    const g = await api('POST', '/api/metrics/glucose', { value: 7.1, unit: 'mg/dL', type: 'fasting' });
    check('sugar 7.1 mg/dL (wrong unit) refused', g.status === 400, g.status);
}

async function m10Consistency() {
    const hp = await HP();
    const view = await profileView();
    check('GET /api/health-profile shows labFindings + vitalFindings', view && JSON.stringify(view).includes('vitalFindings') && JSON.stringify(view).includes('labFindings'), JSON.stringify(view)?.slice(0, 200));
    const goals = (await api('GET', '/api/nutrition/goals')).body;
    const kcal = goals?.healthGoal?.dailyCalorieTarget ?? goals?.goals?.calories ?? goals?.calorieGoal;
    check('goal screen calories = HealthProfile calories', Number(kcal) === Number(hp.targets?.calories), `${kcal} vs ${hp.targets?.calories}`);
    const dash = await api('GET', '/api/health/dashboard');
    check('dashboard loads', dash.status === 200, `${dash.status} ${JSON.stringify(dash.body)?.slice(0, 300)}`);
    const latest = (await api('GET', '/api/metrics/summary/latest?types=weight,blood_pressure')).body;
    check('latest weight on vitals screen = profile weight', Math.abs(Number(latest?.weight?.value) - hp.body.weightKg) < 0.01, `${latest?.weight?.value} vs ${hp.body.weightKg}`);
}

async function cleanup() {
    if (!userId) return;
    const db = mongoose.connection.db;
    const u = userId;
    await Promise.all([
        ...['healthgoals', 'fitnessgoals', 'healthmetrics', 'nutritionsummaries', 'consentlogs', 'refreshtokens', 'foodlogs', 'exerciselogs', 'personalizeddietplans', 'usersupplements', 'doselogs', 'activitylogs'].map((c) => db.collection(c).deleteMany({ userId: u })),
        ...['health_profiles', 'profile_history', 'coach_states', 'vital_questions', 'healthreports', 'wearabledatas', 'gamifications'].map((c) => db.collection(c).deleteMany({ user: u })),
        db.collection('otps').deleteMany({ email: EMAIL }),
    ]);
    await require('../models/User').deleteOne({ _id: u });
    console.log('\nCleanup: Amish test user and all his data removed.');
}

async function main() {
    const app = require('../server');
    for (let i = 0; i < 60 && mongoose.connection.readyState !== 1; i++) await sleep(500);
    if (!/staging$/i.test(mongoose.connection.name)) { console.error(`Refusing: DB "${mongoose.connection.name}" is not staging.`); process.exit(1); }
    const plan = await require('../models/Plan').findOne({ isActive: true, 'features.mealRecommendations': true, billingCycle: 'monthly' }).select('key').lean();
    m8DietPlan.planKey = plan?.key;
    const server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    console.log(`App on ${base}, DB ${mongoose.connection.name}, plan for diet: ${plan?.key}`);
    const MODULES = [
        ['1 Signup + Health Profile', m1Signup],
        ['2 Food log', m2Food],
        ['3 Exercise', m3ExerciseBaseline],
        ['4 Water, sleep, daily goals', m4WaterSleepGoals],
        ['5 Weight', m5Weight],
        ['6 Supplements', m6Supplements],
        ['7 Reports', m7Reports],
        ['8 Diet plan', m8DietPlan],
        ['9 Vitals (BP / sugar)', m9Vitals],
        ['10 All screens agree', m10Consistency],
    ];
    const started = Date.now();
    try {
        for (const [name, fn] of MODULES) {
            mod = name;
            console.log(`\n── ${name} ──`);
            try { await fn(); } catch (err) { check('module ran without crashing', false, err.stack?.split('\n').slice(0, 3).join(' | ')); if (!userId) break; }
        }
    } finally {
        await cleanup().catch((e) => console.error('cleanup failed:', e.message));
        server.close();
    }
    const out = { at: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000), results, queued };
    fs.mkdirSync(path.join(__dirname, 'out'), { recursive: true });
    fs.writeFileSync(path.join(__dirname, 'out', 'amishJourney.json'), JSON.stringify(out, null, 2));
    const pass = results.filter((r) => r.ok).length;
    console.log(`\n══ RESULT: ${pass}/${results.length} passed ══`);
    for (const f of failures) console.log(`✗ ${f}`);
    await mongoose.disconnect();
    process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
