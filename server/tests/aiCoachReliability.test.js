/**
 * Reliability pass (8 Dec): the backup model answers with the same request,
 * a fixed line when both fail, retries for coach-state load / save and for a
 * failed specialist read; never a retry for saves that create something.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { withRetry } = require('../modules/ai-coach/retry');
const { runCoach } = require('../modules/ai-coach/orchestrator/mainCoachGraph');
const { createMemoryCoachStateRepo } = require('../modules/ai-coach/orchestrator/coachStateRepo');
const { createHealthLogTools } = require('../modules/ai-coach/tools/healthLogTools');
const { sanitizeHealthLogs } = require('../modules/ai-coach/orchestrator/intentClassifier');

const quiet = { warn() {}, error() {}, info() {} };
const USER = String(new mongoose.Types.ObjectId());
const NOW = new Date('2026-12-08T09:00:00Z');
const CLS = (over = {}) => ({ intent: 'health_coaching', replyMode: 'coaching', askedMetrics: [], activityLogs: [], healthLogs: [], topics: ['general'], specialists: [], timeframe: 'today', lookbackDays: 0, symptoms: [], symptomUpdates: [], redFlag: false, distress: false, language: 'hinglish', recommendsFoodOrSupplement: false, facts: [], mealLog: { isLogging: false, mealType: 'unknown', description: '', statedCalories: -1, statedProtein: -1, statedCarbs: -1, statedFats: -1 }, ...over });

test('withRetry: retries a failing step, gives up after the attempts', async () => {
    let n = 0;
    assert.equal(await withRetry(async () => { n++; if (n < 3) throw new Error('blip'); return 'ok'; }, { delays: [1], logger: quiet }), 'ok');
    await assert.rejects(withRetry(async () => { throw new Error('down'); }, { attempts: 2, delays: [1], logger: quiet }), /down/);
});

function setup({ failModels = [], repo = createMemoryCoachStateRepo(), cls = CLS() } = {}) {
    const models = [];
    const saved = [];
    const deps = {
        client: {
            messages: { create: async () => ({ stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: JSON.stringify(cls) }] }) },
            beta: { messages: { stream: (p) => {
                models.push(p.model);
                if (failModels.includes(p.model)) throw Object.assign(new Error('overloaded'), { status: 529 });
                return { async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', delta: { type: 'text_delta', text: `answer from ${p.model}` } }; }, finalMessage: async () => ({ usage: {}, stop_reason: 'end_turn', model: p.model }) };
            } } },
        },
        coachStateRepo: repo,
        getProfileContext: async () => ({ basic: { age: 30 }, allergies: { state: 'none' }, medications: { state: 'none' }, conditions: { state: 'none', items: [] }, fitness: { limitations: ['none'] }, diet: {} }),
        getTargets: async () => ({ targets: {}, remaining: {} }),
        getFreshness: async () => ({ activity: {} }),
        healthLogTools: createHealthLogTools({ checkWorkoutHealth: async () => [], saveWorkout: async (_u, e) => { saved.push(e.label); return { ok: true, exerciseLog: { _id: 'w1' } }; } }),
        logger: quiet,
        specialistDeps: {},
    };
    const send = async (message, i = 0) => {
        const events = [];
        await runCoach({ input: { userId: USER, userName: 'Rahul', message, history: [], now: new Date(NOW.getTime() + i * 60000), startedAt: Date.now() }, deps, onEvent: (e) => events.push(e) });
        return events.filter((e) => e.type === 'token').map((e) => e.text).join('');
    };
    return { send, models, saved, deps };
}

test('main answer model fails before its first word -> the backup model answers the same request', async () => {
    const t = setup({ failModels: ['claude-sonnet-5-5'] });
    const text = await t.send('aaj kya khaun?');
    assert.deepEqual(t.models, ['claude-sonnet-5-5', 'claude-haiku-5-5']);
    assert.match(text, /answer from claude-haiku-5-5/);
});

test('both fail -> one fixed line in the user\'s language; the "save this?" card is still kept for the next "haan"', async () => {
    const L = sanitizeHealthLogs([{ kind: 'exercise', activity: 'running', minutes: 30, intensity: 'unknown', systolic: -1, diastolic: -1, value: -1, unit: 'none', sugarContext: 'unknown' }]);
    const t = setup({ failModels: ['claude-sonnet-5-5', 'claude-haiku-5-5'], cls: CLS({ healthLogs: L }) });
    const text = await t.send('aaj 30 min run kiya');
    assert.match(text, /thodi dikkat/);
    assert.ok((await t.deps.coachStateRepo.load(USER)).pendingLog?.entries?.length, 'card kept');
});

test('coach state load and save are retried on a DB blip; the card survives', async () => {
    const inner = createMemoryCoachStateRepo();
    let loads = 0; let saves = 0;
    const flaky = {
        ...inner,
        load: async (id) => { loads++; if (loads === 1) throw new Error('ECONNRESET'); return inner.load(id); },
        save: async (id, s) => { saves++; if (saves === 1) throw new Error('ECONNRESET'); return inner.save(id, s); },
        claimConfirm: inner.claimConfirm, setMemoryNotes: inner.setMemoryNotes,
    };
    const L = sanitizeHealthLogs([{ kind: 'exercise', activity: 'running', minutes: 30, intensity: 'unknown', systolic: -1, diastolic: -1, value: -1, unit: 'none', sugarContext: 'unknown' }]);
    const t = setup({ repo: flaky, cls: CLS({ healthLogs: L }) });
    await t.send('aaj 30 min run kiya');
    assert.equal(loads, 2);
    assert.equal(saves, 2);
    assert.ok((await inner.load(USER)).pendingLog?.entries?.length);
});

test('a specialist read that fails once is retried within its time limit', async () => {
    const specialists = require('../modules/ai-coach/specialists');
    let calls = 0;
    const out = await specialists.runSpecialists(['vitals'], { userId: 'u', deps: { vitals: { loadReadings: async () => { calls++; if (calls === 1) throw new Error('blip'); return { bp: [{ systolic: 130, diastolic: 85, recordedAt: NOW }] }; } } }, logger: quiet });
    assert.equal(calls, 2);
    assert.equal(out[0].status, 'completed');
});
