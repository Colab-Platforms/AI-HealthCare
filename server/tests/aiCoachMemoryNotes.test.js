/**
 * Coach memory across chats (8 Dec): routine notes only (never health facts),
 * refreshed off the request path every 4th message, shown and forgotten on
 * request, and given to the answer model.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { mergeNotes, forgetNotes, MAX_NOTES } = require('../modules/ai-coach/tools/memoryNotes');
const { runMemoryUpdate } = require('../modules/ai-coach/memoryService');
const { runCoach } = require('../modules/ai-coach/orchestrator/mainCoachGraph');
const { createMemoryCoachStateRepo } = require('../modules/ai-coach/orchestrator/coachStateRepo');

test('merge: newest first, duplicates and health facts refused, removed notes gone, at most 15', () => {
    const old = [{ text: 'Walks at 6 am', at: new Date(1) }, { text: 'Works night shifts', at: new Date(1) }];
    const out = mergeNotes(old, { add: ['Gym on Mon, Wed, Fri', 'walks at 6 AM', 'Takes metformin 500 mg', 'Has knee pain', 'Diabetic since 2019'], remove: ['Works night shifts'] });
    assert.deepEqual(out.map((n) => n.text), ['Gym on Mon, Wed, Fri', 'Walks at 6 am']);
    const many = mergeNotes([], { add: Array.from({ length: 20 }, (_, i) => `Routine number ${i}`) });
    assert.equal(many.length, MAX_NOTES);
});

test('forget: by a word, or nothing left for an empty request', () => {
    const notes = [{ text: 'Walks at 6 am' }, { text: 'Gym on Mon, Wed, Fri' }];
    assert.deepEqual(forgetNotes(notes, ' walk ').map((n) => n.text), ['Gym on Mon, Wed, Fri']);
    assert.deepEqual(forgetNotes(notes, ''), []);
});

test('runMemoryUpdate: reads the saved chat, merges what the model found, writes once', async () => {
    const repo = createMemoryCoachStateRepo();
    const calls = [];
    const client = { messages: { create: async (p) => { calls.push(p); return { stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: JSON.stringify({ add: ['Walks at 6 am before work', 'Has high BP'], remove: [] }) }] }; } } };
    const out = await runMemoryUpdate('u1', { client, repo, loadChat: async () => [{ role: 'user', content: 'main roz subah 6 baje walk karta hu' }], logger: {} });
    assert.equal(out.status, 'done');
    assert.deepEqual((await repo.load('u1')).memoryNotes.map((n) => n.text), ['Walks at 6 am before work']); // BP refused
    assert.equal((await runMemoryUpdate('u2', { client, repo, loadChat: async () => [], logger: {} })).status, 'no_chat');
});

// ── graph ──
const USER = String(new mongoose.Types.ObjectId());
const NOW = new Date('2026-12-08T09:00:00Z');
const CLS = (over = {}) => ({ intent: 'health_coaching', replyMode: 'coaching', askedMetrics: [], activityLogs: [], healthLogs: [], topics: ['general'], specialists: [], timeframe: 'today', lookbackDays: 0, symptoms: [], symptomUpdates: [], redFlag: false, distress: false, language: 'hinglish', recommendsFoodOrSupplement: false, facts: [], mealLog: { isLogging: false, mealType: 'unknown', description: '', statedCalories: -1, statedProtein: -1, statedCarbs: -1, statedFats: -1 }, ...over });

function setup() {
    const scheduled = [];
    const params = [];
    const repo = createMemoryCoachStateRepo();
    const deps = {
        client: {
            messages: { create: async () => ({ stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: JSON.stringify(CLS()) }] }) },
            beta: { messages: { stream: (p) => { params.push(p); return { async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok?' } }; }, finalMessage: async () => ({ usage: {}, stop_reason: 'end_turn' }) }; } } },
        },
        coachStateRepo: repo,
        getProfileContext: async () => ({ basic: { age: 30 }, allergies: { state: 'none' }, medications: { state: 'none' }, conditions: { state: 'none', items: [] }, fitness: { limitations: ['none'] }, diet: {} }),
        getTargets: async () => ({ targets: {}, remaining: {} }),
        getFreshness: async () => ({ activity: {} }),
        scheduleMemoryUpdate: async (id) => { scheduled.push(id); return 'queued'; },
        logger: { warn() {}, error() {}, info() {} },
        specialistDeps: {},
    };
    const send = async (message, i = 0) => {
        const events = [];
        await runCoach({ input: { userId: USER, userName: 'Amish', message, history: [], now: new Date(NOW.getTime() + i * 60000), startedAt: Date.now() }, deps, onEvent: (e) => events.push(e) });
        return { text: events.filter((e) => e.type === 'token').map((e) => e.text).join(''), data: params.at(-1)?.messages.at(-1).content || '' };
    };
    return { send, scheduled, repo };
}

test('every 4th real message schedules the notes job (yes / no / memory commands do not count)', async () => {
    const t = setup();
    for (let i = 0; i < 3; i++) await t.send(`subah walk ke baad kya khaun ${i}`, i);
    assert.deepEqual(t.scheduled, []);
    await t.send('aur raat ko?', 3);
    assert.deepEqual(t.scheduled, [USER]);
    for (let i = 4; i < 7; i++) await t.send(`ek aur sawaal ${i}`, i);
    assert.equal(t.scheduled.length, 1);
});

test('"tumhe kya yaad hai?" lists the notes; "walk wali baat bhool jao" drops it; notes reach the answer model', async () => {
    const t = setup();
    await t.repo.setMemoryNotes(USER, [{ text: 'Walks at 6 am', at: NOW }, { text: 'Works night shifts', at: NOW }]);
    const a = await t.send('tumhe mere baare mein kya yaad hai?');
    assert.match(a.text, /Walks at 6 am/);
    const b = await t.send('aaj kya khaun?', 1);
    assert.match(b.data, /What you remember about them from earlier chats.*Works night shifts/);
    const c = await t.send('walk wali baat bhool jao', 2);
    assert.match(c.text, /1 note hata diye/);
    assert.deepEqual((await t.repo.load(USER)).memoryNotes.map((n) => n.text), ['Works night shifts']);
    await t.send('sab bhool jao', 3);
    assert.deepEqual((await t.repo.load(USER)).memoryNotes, []);
    const d = await t.send('main kal dawai lena bhool gaya', 4); // a sentence, not an order
    assert.doesNotMatch(d.text, /bhool gaya \(|note hata/);
});
