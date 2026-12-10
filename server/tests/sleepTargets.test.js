/**
 * Sleep targets from HealthProfile (2 Dec). Amish: 30, sleeps 6 h now.
 * The goal number must equal getSleepGoal's (every other reader); the
 * profile adds the shift and safety notes. The coach writes the GOAL to
 * goals.sleepHoursPerNight, not lifestyle.sleepHours.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { sleepTargets } = require('../modules/health-profile/services/sleepTargets');
const { getSleepGoal } = require('../utils/sleepGoal');
const { computeTargets, formatTargets } = require('../modules/ai-coach/context/targets');

const NOW = new Date('2026-12-02T06:00:00Z');
const list = (items) => ({ state: 'present', items });
const amish = (extra = {}) => ({ basic: { age: 30 }, lifestyle: { sleepHours: 6 }, goals: {}, ...extra });

test('goal: age default, own goal wins; same number as getSleepGoal', () => {
    const d = sleepTargets(amish(), NOW);
    assert.deepEqual([d.goalHours, d.isCustom, d.usualHours], [8, false, 6]);
    assert.equal(d.goalHours, getSleepGoal({ profile: { age: 30 } }).goalHours);
    const own = sleepTargets(amish({ goals: { sleepHoursPerNight: 7 } }), NOW);
    assert.deepEqual([own.goalHours, own.isCustom], [7, true]);
    assert.equal(own.goalHours, getSleepGoal({ profile: { age: 30, lifestyle: { sleepGoalHours: 7 } } }).goalHours);
    assert.equal(sleepTargets(amish({ basic: { age: 15 } }), NOW).goalHours, 9);
    assert.equal(sleepTargets(amish({ basic: { age: 70 } }), NOW).goalHours, 7.5);
    assert.equal(sleepTargets(null, NOW).goalHours, 8); // no profile: adult band
});

test('"usual sleep" is not the goal', () => {
    const t = sleepTargets(amish({ lifestyle: { sleepHours: 5 } }), NOW);
    assert.equal(t.goalHours, 8);
    assert.equal(t.usualHours, 5);
});

test('notes: apnea, insomnia, sleep medicine, night shift; resolved / stopped are left out', () => {
    const t = sleepTargets(amish({
        conditions: list([{ name: 'Obstructive sleep apnea', status: 'active' }, { name: 'Insomnia', status: 'resolved' }]),
        mentalHealth: list([{ name: 'Insomnia', status: 'active' }]),
        medications: list([{ name: 'Zolpidem 5mg', active: true }, { name: 'Melatonin', active: false }]),
        lifestyle: { workShift: 'night' },
    }), NOW);
    assert.deepEqual(t.notes.map((n) => n.code), ['sleep_apnea', 'insomnia', 'sleep_medicine', 'shift_sleep']);
    assert.match(t.notes[2].english, /Zolpidem/);
    assert.equal(t.daytimeSleeper, true);
    assert.deepEqual(sleepTargets(amish(), NOW).notes, []);
    assert.equal(sleepTargets(amish({ lifestyle: { workShift: 'day' } }), NOW).daytimeSleeper, false);
});

test('coach context carries the sleep notes', () => {
    const ctx = computeTargets({ user: { profile: { age: 30 } }, healthGoal: null, dietPlan: null, today: null,
        sleepNotes: sleepTargets(amish({ conditions: list([{ name: 'Sleep apnea' }]) }), NOW).notes });
    assert.match(formatTargets(ctx), /App sleep note: You have sleep apnea/);
});

test('coach: "make my sleep goal 7" writes goals.sleepHoursPerNight; out of range is skipped', async () => {
    const { createProfileTools } = require('../modules/ai-coach/tools/profileTools');
    const calls = [];
    const service = { updateSection: async (...a) => { calls.push(a); return { changed: true, changes: [] }; } };
    const repo = { findLatestHistory: async () => null, latestHistory: async () => null };
    const tools = createProfileTools({ service, repo, sideEffects: { afterProfileChange: async () => {} }, logger: { warn() {}, error() {} } });
    await tools.saveFacts('u1', [{ target: 'goals.sleepHoursPerNight', value: '7 hours' }, { target: 'goals.sleepHoursPerNight', value: '20' }]);
    assert.equal(calls.length, 1); // 20 h is out of range: not saved
    assert.deepEqual(calls[0].slice(1, 3), ['goals', { sleepHoursPerNight: 7 }]);
});

test('classifier offers the sleep goal as its own fact target', () => {
    const src = require('fs').readFileSync(require.resolve('../modules/ai-coach/orchestrator/intentClassifier'), 'utf8');
    assert.match(src, /'goals\.sleepHoursPerNight'/);
    assert.match(src, /sleep goal \(goals\.sleepHoursPerNight/);
});

test('night shift: insight text never says "last night" / "tonight"; the plain card uses shift words', () => {
    const { findLabelProblems, findTextProblems } = require('../services/insightTextRules');
    const { fallbackInsight } = require('../services/insightFallback');
    const c = { lastNightVsGoal: 'within', sleepScore: 'good' };
    const bad = { title: 'Good rest', description: 'You met your sleep goal last night. Keep the same bedtime tonight.', summary: 'Good rest' };
    assert.ok(findLabelProblems(bad, c, 'sleep', { daytimeSleeper: true }).some((p) => /night or rotating shifts/.test(p)));
    assert.deepEqual(findLabelProblems(bad, c, 'sleep', { daytimeSleeper: false }).filter((p) => /shifts/.test(p)), []);
    for (const vs of ['within', 'below']) {
        const lab = { lastNightVsGoal: vs, shortBy: 'moderately_short', sleepScore: 'good' };
        const card = fallbackInsight('sleep', lab, { daytimeSleeper: true });
        assert.doesNotMatch(`${card.title} ${card.description}`, /last night|tonight/i);
        assert.deepEqual([...findLabelProblems(card, lab, 'sleep', { daytimeSleeper: true }), ...findTextProblems(card, { dayIsOver: false })], []);
    }
    // day shift: unchanged
    assert.match(fallbackInsight('sleep', c).description, /last night/);
});
