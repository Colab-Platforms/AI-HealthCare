/**
 * Step 5 (30 Nov): old goal APIs write HealthProfile only; HealthGoal,
 * FitnessGoal and the User daily goals are COPIES of it (goalProjection).
 * The copy must carry exactly the profile's numbers (no second formula), and
 * nothing may write the old stores outside the GOALS_IN_PROFILE switch.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const RealHealthGoal = require('../models/HealthGoal');
const { computeTargets } = require('../modules/health-profile/services/goalTargets');
const { projectHealthGoal, projectFitnessGoal, projectDailyGoals, projectGoals } = require('../modules/health-profile/services/goalProjection');
const { goalFormSections } = require('../modules/health-profile/services/goalAdapter');

const USER = String(new mongoose.Types.ObjectId());
const NOW = new Date('2026-11-30T10:00:00Z');

function fakeCollection() {
    const calls = [];
    return {
        calls,
        updateOne: async (filter, update, opts) => { calls.push({ op: 'update', filter, update, opts }); return {}; },
        insertOne: async (doc) => { calls.push({ op: 'insert', doc }); return { insertedId: 'new-id' }; },
    };
}
// HealthGoal with the real constructor (progress maths) but no DB.
function fakeHealthGoal(existing) {
    class FakeGoal extends RealHealthGoal {}
    const coll = fakeCollection();
    Object.defineProperty(FakeGoal, 'collection', { value: coll });
    FakeGoal.findOne = () => ({ sort: () => ({ lean: async () => existing }) });
    return { FakeGoal, coll };
}

const profileWith = (goals, extra = {}) => {
    const p = {
        basic: { age: 33, gender: 'male' },
        body: { heightCm: 176, weightKg: 58 },
        lifestyle: { activityLevel: 'moderately_active' },
        goals,
        ...extra,
    };
    p.targets = computeTargets(p, NOW);
    return p;
};

// ── HealthGoal copy = profile targets ──────────────────────────────────────

test('HealthGoal copy carries exactly the profile numbers, for every goal shape', async () => {
    const shapes = [
        { weightDirection: 'lose', targetWeightKg: 52, paceKgPerWeek: 0.5 },
        { weightDirection: 'gain', targetWeightKg: 66, paceKgPerWeek: 0.25 },
        { weightDirection: 'gain', targetWeightKg: 66, fitnessFocus: ['muscle'], paceKgPerWeek: 0.1 },
        { weightDirection: 'maintain', fitnessFocus: ['muscle'] }, // recomp: no HealthGoal formula gives this
        { weightDirection: 'maintain', calorieTargetManual: 2600 },
    ];
    for (const goals of shapes) {
        const p = profileWith(goals);
        const { FakeGoal, coll } = fakeHealthGoal({ _id: 'g1', startWeight: 60 });
        await projectHealthGoal(USER, p, { HealthGoal: FakeGoal, now: NOW });
        const set = coll.calls[0].update.$set;
        assert.equal(set.dailyCalorieTarget, p.targets.calories, JSON.stringify(goals));
        assert.deepEqual(set.macroTargets, { protein: p.targets.protein, carbs: p.targets.carbs, fats: p.targets.fats, fiber: p.targets.fiber });
        assert.equal(set.goalType, p.targets.goalType);
        assert.equal(set.weeklyRateKg, p.targets.weeklyRateKg);
        assert.equal(set.calorieSource, p.targets.calorieSource);
        assert.equal(set.currentWeight, 58);
    }
});

test('HealthGoal copy: pace OR date (the other is unset), manual calories, progress from the kept start weight', async () => {
    const p = profileWith({ weightDirection: 'lose', targetWeightKg: 52, paceKgPerWeek: 0.5 });
    const { FakeGoal, coll } = fakeHealthGoal({ _id: 'g1', startWeight: 62 });
    await projectHealthGoal(USER, p, { HealthGoal: FakeGoal, now: NOW });
    const { $set, $unset } = coll.calls[0].update;
    assert.equal($set.weeklyGoal, 0.5);
    assert.ok('targetDate' in $unset && 'manualCalorieTarget' in $unset);
    assert.equal($set.progressPercent, 40); // 62 -> 58 of 62 -> 52
    assert.equal($set.startWeight, undefined); // start weight is history: never overwritten
});

test('no HealthGoal yet -> one is inserted from the profile; no targets -> nothing written', async () => {
    const p = profileWith({ weightDirection: 'gain', targetWeightKg: 66, paceKgPerWeek: 0.25 });
    const { FakeGoal, coll } = fakeHealthGoal(null);
    await projectHealthGoal(USER, p, { HealthGoal: FakeGoal, now: NOW });
    assert.equal(coll.calls[0].op, 'insert');
    assert.equal(coll.calls[0].doc.dailyCalorieTarget, p.targets.calories);
    assert.equal(coll.calls[0].doc.startWeight, 58);
    assert.equal(coll.calls[0].doc.isActive, true);

    const none = fakeHealthGoal({ _id: 'g1' });
    // no targets (body facts missing): nothing to copy
    assert.equal(await projectHealthGoal(USER, { goals: { primary: ['Better Sleep'] } }, { HealthGoal: none.FakeGoal, now: NOW }), null);
    assert.equal(none.coll.calls.length, 0);
});

test('FitnessGoal copy only once a weekly goal exists; the daily goals mirror exactly (unset when absent)', async () => {
    const fit = { collection: fakeCollection() };
    assert.equal(await projectFitnessGoal(USER, profileWith({ stepsPerDay: 9000 }), { FitnessGoal: fit }), null);
    await projectFitnessGoal(USER, profileWith({ weeklyActiveMinutes: 200 }), { FitnessGoal: fit, now: NOW });
    const up = fit.collection.calls[0];
    assert.deepEqual([up.update.$set.weeklyMinutesTarget, up.update.$set.weeklyCaloriesTarget, up.update.$set.weeklyDistanceKmTarget], [200, 2000, 10]);
    assert.equal(up.opts.upsert, true);

    const user = { collection: fakeCollection() };
    await projectDailyGoals(USER, profileWith({ stepsPerDay: 9000, waterMlPerDay: 2500 }), { User: user });
    const { $set, $unset } = user.collection.calls[0].update;
    assert.deepEqual($set, { 'profile.lifestyle.stepGoal': 9000, 'profile.lifestyle.waterGoalMl': 2500 });
    assert.deepEqual(Object.keys($unset), ['profile.lifestyle.sleepGoalHours']);
});

// Goals step 7a: the switch is gone. Whatever GOALS_IN_PROFILE says, the profile path is on.
test('GOALS_IN_PROFILE is ignored: the profile path is always on', () => {
    const { goalsInProfile } = require('../modules/health-profile/services/goalProjection');
    const prev = process.env.GOALS_IN_PROFILE;
    try {
        for (const v of [undefined, 'false', 'true', '0']) {
            if (v === undefined) delete process.env.GOALS_IN_PROFILE; else process.env.GOALS_IN_PROFILE = v;
            assert.equal(goalsInProfile(), true, String(v));
        }
    } finally {
        if (prev === undefined) delete process.env.GOALS_IN_PROFILE; else process.env.GOALS_IN_PROFILE = prev;
    }
});

// ── old goal form -> profile sections ──────────────────────────────────────

test('goal screen body -> profile sections (direction, focus, weeks -> date, facts, reset typed calories)', () => {
    const s = goalFormSections({ goalType: 'muscle_gain', currentWeight: 58, targetWeight: 66, targetWeeks: 24, height: 176, age: 33, gender: 'male', activityLevel: 'moderate' }, ['endurance']);
    assert.equal(s.goals.weightDirection, 'gain');
    assert.deepEqual(s.goals.fitnessFocus, ['muscle', 'endurance']);
    assert.equal(s.goals.targetWeightKg, 66);
    assert.ok(s.goals.targetDate instanceof Date && s.goals.paceKgPerWeek === undefined);
    assert.equal(s.goals.calorieTargetManual, null);
    assert.deepEqual(s.body, { weightKg: 58, heightCm: 176 });
    assert.deepEqual(s.basic, { age: 33, gender: 'male' });
    assert.deepEqual(s.lifestyle, { activityLevel: 'moderate' });
});

test('goal screen: weight_gain drops only "muscle" from the focus; maintain has no target weight; pace when no date', () => {
    assert.deepEqual(goalFormSections({ goalType: 'weight_gain', targetWeight: 70, weeklyGoal: 0.25 }, ['muscle', 'endurance']).goals.fitnessFocus, ['endurance']);
    assert.equal(goalFormSections({ goalType: 'weight_gain' }, ['muscle']).goals.fitnessFocus, null);
    const m = goalFormSections({ goalType: 'maintenance', targetWeight: 70, weeklyGoal: 0.25 });
    assert.equal(m.goals.weightDirection, 'maintain');
    assert.equal(m.goals.targetWeightKg, undefined);
    assert.equal(goalFormSections({ goalType: 'weight_loss', weeklyGoal: 0.5 }).goals.paceKgPerWeek, 0.5);
    assert.equal(goalFormSections({ goal: 'weight_loss' }, [], { resetManual: false }).goals.calorieTargetManual, undefined); // onboarding keeps typed calories
    assert.equal(goalFormSections({ gender: 'robot', age: -1, currentWeight: 'abc' }).basic, undefined); // junk dropped, not sent
});

// ── guard: the old stores are written only behind the switch ───────────────

test('old goal stores are written only by goalProjection (copies), healthGoalService and the weight-history log (goals step 7a)', () => {
    const ROOT = path.join(__dirname, '..');
    const WRITES = [
        /healthGoal\.save\(|goal\.save\(/,
        /FitnessGoal\.findOneAndUpdate\(/,
        /['"`]profile\.lifestyle\.(stepGoal|sleepGoalHours|waterGoalMl)['"`]\]?\s*[:=]/,
        /syncGoal\(\w+/,
    ];
    // where an old-store write may still appear: the old store's own service (scripts / migration),
    // and nutritionController only as the response keys of PATCH /lifestyle-goals (written through goalAdapter).
    const ALLOWED = new Set(['controllers/nutritionController.js', 'services/healthGoalService.js']);
    const hits = [];
    const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, e.name);
            const rel = path.relative(ROOT, full).split(path.sep).join('/');
            if (e.isDirectory()) {
                if (['node_modules', 'tests', 'scripts'].includes(e.name) || rel === 'modules/health-profile/services/goalProjection.js') continue;
                walk(full);
            } else if (e.name.endsWith('.js') && rel !== 'modules/health-profile/services/goalProjection.js') {
                const src = fs.readFileSync(full, 'utf8');
                if (WRITES.some((re) => re.test(src))) hits.push(rel);
            }
        }
    };
    for (const d of ['controllers', 'services', 'modules', 'utils', 'routes', 'jobs', 'workers']) if (fs.existsSync(path.join(ROOT, d))) walk(path.join(ROOT, d));
    assert.ok(hits.includes('services/healthGoalService.js'), `scan found the known writer: ${hits.join(', ')}`);
    const unexpected = hits.filter((f) => !ALLOWED.has(f));
    assert.deepEqual(unexpected, [], `new write to an old goal store: send it through goalAdapter instead (${unexpected.join(', ')})`);
});

// ── today's nutrition summary follows a goal change (1 Dec) ────────────────

test('refreshTodaySummary: recalculates today (UTC day) only when the summary exists; never throws', async () => {
    const { refreshTodaySummary } = require('../modules/health-profile/services/goalProjection');
    const calls = [];
    const now = new Date('2026-12-01T18:30:00Z');
    const recompute = async (id, day) => { calls.push([id, day.toISOString()]); };

    const yes = await refreshTodaySummary(USER, { NutritionSummary: { exists: async (q) => { assert.equal(q.date.toISOString(), '2026-12-01T00:00:00.000Z'); return { _id: 1 }; } }, recompute, now });
    assert.equal(yes, true);
    assert.deepEqual(calls, [[USER, '2026-12-01T00:00:00.000Z']]);

    const no = await refreshTodaySummary(USER, { NutritionSummary: { exists: async () => null }, recompute, now });
    assert.equal(no, false);
    assert.equal(calls.length, 1); // nothing logged today: no empty summary created

    const errors = [];
    const broken = await refreshTodaySummary(USER, { NutritionSummary: { exists: async () => { throw new Error('db down'); } }, recompute, now, logger: { error: (m) => errors.push(m) } });
    assert.equal(broken, false);
    assert.match(errors[0], /db down/);
});
