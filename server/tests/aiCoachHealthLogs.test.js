/**
 * Workouts and readings logged from the AI coach chat (7 Dec): asked when a
 * required detail is missing, refused when impossible, checked against the
 * HealthProfile, saved only on "yes" through the app's own save code.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { createHealthLogTools, toEntry, needQuestion } = require('../modules/ai-coach/tools/healthLogTools');
const { sanitizeHealthLogs } = require('../modules/ai-coach/orchestrator/intentClassifier');
const { runCoach } = require('../modules/ai-coach/orchestrator/mainCoachGraph');
const { createMemoryCoachStateRepo } = require('../modules/ai-coach/orchestrator/coachStateRepo');
const { createActivityLogTools } = require('../modules/ai-coach/tools/activityLogTools');

const L = (over) => sanitizeHealthLogs([{ kind: 'exercise', activity: 'unknown', minutes: -1, intensity: 'unknown', systolic: -1, diastolic: -1, value: -1, unit: 'none', sugarContext: 'unknown', ...over }])[0];

test('workout: activity and minutes are required; intensity defaults to medium and says so on the card', () => {
    assert.deepEqual(toEntry(L({ kind: 'exercise' })).need, { kind: 'exercise', ask: 'activity' });
    assert.deepEqual(toEntry(L({ kind: 'exercise', activity: 'running' })).need, { kind: 'exercise', ask: 'minutes', activity: 'running' });
    const e = toEntry(L({ kind: 'exercise', activity: 'running', minutes: 30 })).entry;
    assert.equal(e.intensity, 'medium');
    assert.match(e.label, /Running 30 min \(medium, change if needed\)/);
    assert.equal(toEntry(L({ kind: 'exercise', activity: 'yoga', minutes: 900 })).need.ask, 'minutes_wrong');
});

test('BP: both numbers needed; 1600/90 refused; sugar needs fasting / after meal (never defaulted); weight lb -> kg', () => {
    assert.equal(toEntry(L({ kind: 'bp', systolic: 140 })).need.ask, 'both');
    assert.equal(toEntry(L({ kind: 'bp', systolic: 1600, diastolic: 90 })).need.ask, 'wrong');
    assert.equal(toEntry(L({ kind: 'bp', systolic: 140, diastolic: 90 })).entry.label, 'BP 140/90 mmHg');
    assert.deepEqual(toEntry(L({ kind: 'sugar', value: 130, unit: 'mg/dl' })).need, { kind: 'sugar', ask: 'context', value: 130, unit: 'mg/dL' });
    assert.equal(toEntry(L({ kind: 'sugar', value: 130, unit: 'mg/dl', sugarContext: 'fasting' })).entry.label, 'Sugar 130 mg/dL (fasting)');
    assert.equal(toEntry(L({ kind: 'sugar', value: 7.1, unit: 'mg/dl', sugarContext: 'fasting' })).need.ask, 'wrong');
    assert.equal(toEntry(L({ kind: 'hba1c', value: 71, unit: '%' })).need.ask, 'wrong');
    assert.equal(toEntry(L({ kind: 'weight', value: 154, unit: 'lb' })).entry.label, 'Weight 69.85 kg');
    assert.match(needQuestion({ kind: 'sugar', ask: 'context', value: 130 }), /fasting .* or after a meal/);
});

test('prepare: workout checked against the profile; a very high BP reading gets a safety note; save routes to the right writer', async () => {
    const saved = [];
    const tools = createHealthLogTools({
        checkWorkoutHealth: async () => [{ code: 'exercise_vital_bp', level: 'important', text: { english: 'Your home BP readings: average 184/112. Skip workouts today except a slow walk.' } }],
        saveWorkout: async (_u, e) => { saved.push(['workout', e.activityType, e.duration]); return { ok: true }; },
        saveReading: async (_u, e) => { saved.push(['reading', e.type, e.value]); return e.value > 200 ? { ok: false, message: 'x' } : { ok: true }; },
        logger: { warn() {}, error() {} },
    });
    const p = await tools.prepare('u', [L({ kind: 'exercise', activity: 'running', minutes: 30 }), L({ kind: 'bp', systolic: 185, diastolic: 110 }), L({ kind: 'sugar', value: 140 })]);
    assert.equal(p.entries.length, 2);
    assert.equal(p.entries[0].warnings[0].code, 'exercise_vital_bp');
    assert.equal(p.entries[1].warnings[0].code, 'bp_reading_very_high');
    assert.deepEqual(p.needs.map((n) => n.ask), ['context']);
    const r = await tools.save('u', p.entries);
    assert.deepEqual(saved, [['workout', 'running', 30], ['reading', 'blood_pressure', 185]]);
    assert.deepEqual(r.map((x) => x.ok), [true, true]);
});

// ── graph ──
const USER = String(new mongoose.Types.ObjectId());
const NOW = new Date('2026-12-07T09:00:00Z');
const CLS = (over = {}) => ({ intent: 'health_coaching', replyMode: 'chat', askedMetrics: [], activityLogs: [], healthLogs: [], topics: ['general'], specialists: [], timeframe: 'today', lookbackDays: 0, symptoms: [], symptomUpdates: [], redFlag: false, distress: false, language: 'hinglish', recommendsFoodOrSupplement: false, facts: [], mealLog: { isLogging: false, mealType: 'unknown', description: '', statedCalories: -1, statedProtein: -1, statedCarbs: -1, statedFats: -1 }, ...over });

function setup() {
    const params = [];
    let next = CLS();
    const saved = [];
    const memory = createMemoryCoachStateRepo();
    const deps = {
        client: {
            messages: { create: async () => ({ stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: JSON.stringify(next) }] }) },
            beta: { messages: { stream: (p) => { params.push(p); return { async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } }; }, finalMessage: async () => ({ usage: {}, stop_reason: 'end_turn' }) }; } } },
        },
        coachStateRepo: memory,
        getProfileContext: async () => ({ basic: { age: 30 }, allergies: { state: 'none' }, medications: { state: 'none' }, conditions: { state: 'none', items: [] }, fitness: { limitations: ['none'] }, diet: {} }),
        getTargets: async () => ({ targets: {}, remaining: {} }),
        getFreshness: async () => ({ activity: {} }),
        activityLogTools: createActivityLogTools({ service: { logWater: async () => ({}) }, logger: { error() {} } }),
        healthLogTools: createHealthLogTools({
            checkWorkoutHealth: async () => [],
            saveWorkout: async (_u, e) => { saved.push(e.label); return { ok: true }; },
            saveReading: async (_u, e) => { saved.push(e.label); return { ok: true }; },
        }),
        logger: { warn() {}, error() {} },
        specialistDeps: {},
    };
    const send = async (message, cls) => {
        if (cls) next = cls;
        const events = [];
        await runCoach({ input: { userId: USER, userName: 'Amish', message, history: [], now: NOW, startedAt: Date.now() }, deps, onEvent: (e) => events.push(e) });
        return { events, data: params.at(-1)?.messages.at(-1).content || '' };
    };
    return { send, saved };
}

test('graph: "gym gaya tha" -> asks what and how long, logs nothing; "30 min run" -> card; "haan" -> saved through the app path', async () => {
    const t = setup();
    const a = await t.send('aaj gym gaya tha', CLS({ healthLogs: [L({ kind: 'exercise' })] }));
    assert.match(a.data, /ask for which workout they did/);
    assert.equal(a.events.some((e) => e.type === 'activity_log_confirm'), false);

    const b = await t.send('30 min run kiya', CLS({ healthLogs: [L({ kind: 'exercise', activity: 'running', minutes: 30 })] }));
    assert.deepEqual(b.events.find((e) => e.type === 'activity_log_confirm').entries.map((e) => e.label), ['Running 30 min (medium, change if needed)']);
    assert.deepEqual(t.saved, []);

    const c = await t.send('haan', CLS());
    assert.deepEqual(t.saved, ['Running 30 min (medium, change if needed)']);
    assert.ok(c.events.some((e) => e.type === 'activity_logged' && e.entries[0].ok));
});

test('graph: "sugar 130 aaya" -> asks fasting or after a meal; BP with a warning shows it before the yes / no', async () => {
    const t = setup();
    const a = await t.send('sugar 130 aaya', CLS({ healthLogs: [L({ kind: 'sugar', value: 130, unit: 'mg/dl' })] }));
    assert.match(a.data, /whether the sugar 130 was fasting/);
    const b = await t.send('BP 185/110 aaya', CLS({ healthLogs: [L({ kind: 'bp', systolic: 185, diastolic: 110 })] }));
    assert.match(b.data, /Health check of what they want to log.*185\/110 is a very high reading/);
});
