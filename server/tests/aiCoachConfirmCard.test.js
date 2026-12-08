/**
 * The "save this? yes / no" card, production pass (8 Dec): strict answers, one
 * card per reply, claimed once (no double save), never lost silently, the
 * question always asked, and "undo" for logs saved from chat.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { answerOf, replyAsks } = require('../modules/ai-coach/tools/confirmCard');
const { parseConfirm } = require('../modules/ai-coach/chatHandler');
const { createHealthLogTools } = require('../modules/ai-coach/tools/healthLogTools');
const { sanitizeHealthLogs } = require('../modules/ai-coach/orchestrator/intentClassifier');
const { runCoach } = require('../modules/ai-coach/orchestrator/mainCoachGraph');
const { createMemoryCoachStateRepo } = require('../modules/ai-coach/orchestrator/coachStateRepo');

test('answerOf: only a whole yes / no counts; numbers are an edit; chatter is not an answer', () => {
    for (const m of ['haan', 'Haaan bhai!', 'yes please', 'save karo', 'ok', 'theek hai 👍', 'ji', 'log kar do']) assert.equal(answerOf(m), 'yes', m);
    for (const m of ['nahi', 'Nahiii', 'mat karo', 'no thanks', 'rehne do']) assert.equal(answerOf(m), 'no', m);
    for (const m of ['haan par 40 min tha', '45 min', 'nahi 2 glass tha', 'haan galat hai']) assert.equal(answerOf(m), 'edit', m);
    for (const m of ['haan acha tha', 'ok so what should I eat?', 'session acha tha', 'kya khaun?']) assert.equal(answerOf(m), null, m);
});

test('replyAsks + parseConfirm (the button body is validated)', () => {
    assert.equal(replyAsks('Running 30 min. Log kar doon? (haan / nahi)'), true);
    assert.equal(replyAsks('Mast run tha!'), false);
    assert.deepEqual(parseConfirm({ confirm: { id: 'abc12345-xyz', answer: 'yes' } }), { ok: true, confirm: { id: 'abc12345-xyz', answer: 'yes' } });
    assert.equal(parseConfirm({ confirm: { id: 'x', answer: 'yes' } }).ok, false);
    assert.equal(parseConfirm({ confirm: { id: 'abc12345-xyz', answer: 'maybe' } }).ok, false);
    assert.deepEqual(parseConfirm({}), { ok: true, confirm: null });
});

// ── graph ──
const USER = String(new mongoose.Types.ObjectId());
const NOW = new Date('2026-12-08T09:00:00Z');
const later = (min) => new Date(NOW.getTime() + min * 60000);
const L = (over) => sanitizeHealthLogs([{ kind: 'exercise', activity: 'running', minutes: 30, intensity: 'unknown', systolic: -1, diastolic: -1, value: -1, unit: 'none', sugarContext: 'unknown', ...over }])[0];
const CLS = (over = {}) => ({ intent: 'health_coaching', replyMode: 'chat', askedMetrics: [], activityLogs: [], healthLogs: [], topics: ['general'], specialists: [], timeframe: 'today', lookbackDays: 0, symptoms: [], symptomUpdates: [], redFlag: false, distress: false, language: 'hinglish', recommendsFoodOrSupplement: false, facts: [], mealLog: { isLogging: false, mealType: 'unknown', description: '', statedCalories: -1, statedProtein: -1, statedCarbs: -1, statedFats: -1 }, ...over });
const NOTE = { target: 'allergies', value: 'Dust', none: false, statedAs: 'volunteered', aboutSelf: true };

function setup({ reply = 'ok' } = {}) {
    let next = CLS();
    const saved = [];
    const deleted = [];
    const facts = [];
    const memory = createMemoryCoachStateRepo();
    let n = 0;
    const deps = {
        client: {
            messages: { create: async () => ({ stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: JSON.stringify(next) }] }) },
            beta: { messages: { stream: () => ({ async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', delta: { type: 'text_delta', text: reply } }; }, finalMessage: async () => ({ usage: {}, stop_reason: 'end_turn' }) }) } },
        },
        coachStateRepo: memory,
        getProfileContext: async () => ({ basic: { age: 30 }, allergies: { state: 'missing' }, medications: { state: 'none' }, conditions: { state: 'none', items: [] }, fitness: { limitations: ['none'] }, diet: {} }),
        getTargets: async () => ({ targets: {}, remaining: {} }),
        getFreshness: async () => ({ activity: {} }),
        profileTools: {
            saveFacts: async (_u, list) => { facts.push(...list.map((f) => f.value)); return list.map((f) => ({ ...f, historyId: 'h1' })); },
            undoSaved: async () => 0,
        },
        healthLogTools: createHealthLogTools({
            checkWorkoutHealth: async () => [],
            saveWorkout: async (_u, e) => { saved.push(e.label); n++; return { ok: true, exerciseLog: { _id: `w${n}` } }; },
            saveReading: async (_u, e) => { saved.push(e.label); n++; return { ok: true, metric: { _id: `m${n}` } }; },
            deleteWorkout: async (_u, id) => { deleted.push(id); return { _id: id }; },
            deleteReading: async (_u, id) => { deleted.push(id); return { _id: id }; },
        }),
        logger: { warn() {}, error() {}, info() {} },
        specialistDeps: {},
    };
    const send = async (message, cls, now = NOW, confirm) => {
        next = cls || CLS();
        const events = [];
        const final = await runCoach({ input: { userId: USER, userName: 'Amish', message, history: [], now, startedAt: Date.now(), ...(confirm ? { confirm } : {}) }, deps, onEvent: (e) => events.push(e) });
        return { final, events, text: events.filter((e) => e.type === 'token').map((e) => e.text).join('') };
    };
    return { send, saved, deleted, facts, memory };
}
const cardId = (r) => r.events.find((e) => e.type === 'confirm_required')?.confirmId;

test('"haan acha tha" after a workout card saves nothing; the card is asked again; "haan" then saves once', async () => {
    const t = setup();
    const a = await t.send('30 min run kiya', CLS({ healthLogs: [L()] }));
    assert.ok(cardId(a));
    assert.match(a.text, /\(haan \/ nahi\)$/); // the model said only "ok": the server asked
    const b = await t.send('haan acha tha', CLS(), later(1));
    assert.deepEqual(t.saved, []);
    assert.match(b.text, /\(haan \/ nahi\)$/);
    assert.equal(cardId(b), cardId(a)); // same card, same id
    await t.send('haan', CLS(), later(2));
    assert.deepEqual(t.saved, ['Running 30 min (medium, change if needed)']);
});

test('a card ignored twice is dropped (not saved) and the user is told', async () => {
    const t = setup();
    await t.send('30 min run kiya', CLS({ healthLogs: [L()] }));
    await t.send('kal kya khaun?', CLS(), later(1));
    const c = await t.send('aur protein?', CLS(), later(2));
    assert.equal(cardId(c), undefined);
    await t.send('haan', CLS(), later(3));
    assert.deepEqual(t.saved, []);
});

test('double tap: the same button twice saves once; a stale id is refused and the card stays', async () => {
    const t = setup();
    const a = await t.send('BP 140/90 aaya', CLS({ healthLogs: [L({ kind: 'bp', systolic: 140, diastolic: 90 })] }));
    const id = cardId(a);
    const stale = await t.send('Yes', CLS(), later(1), { id: 'not-this-card-1', answer: 'yes' });
    assert.match(stale.text, /pehle hi handle|purana/);
    assert.deepEqual(t.saved, []);
    await t.send('Yes', CLS(), later(2), { id, answer: 'yes' });
    const again = await t.send('Yes', CLS(), later(2), { id, answer: 'yes' });
    assert.deepEqual(t.saved, ['BP 140/90 mmHg']);
    assert.match(again.text, /pehle hi handle|purana/);
});

test('a fact and a workout asked in one reply: one "haan" saves both', async () => {
    const t = setup();
    const a = await t.send('mujhe dust se allergy hai, aaj 30 min run kiya', CLS({ facts: [NOTE], healthLogs: [L()] }));
    const ids = new Set(a.events.filter((e) => e.type === 'confirm_required').map((e) => e.confirmId));
    assert.equal(ids.size, 1);
    await t.send('haan', CLS(), later(1));
    assert.deepEqual(t.facts, ['Dust']);
    assert.deepEqual(t.saved, ['Running 30 min (medium, change if needed)']);
});

test('"haan par 40 min tha" rebuilds the card with 40 min; nothing saved until the next yes', async () => {
    const t = setup();
    await t.send('30 min run kiya', CLS({ healthLogs: [L()] }));
    const b = await t.send('haan par 40 min tha', CLS({ healthLogs: [L({ minutes: 40 })] }), later(1));
    assert.deepEqual(t.saved, []);
    const labels = b.events.find((e) => e.type === 'confirm_required').items;
    assert.deepEqual(labels, ['Running 40 min (medium, change if needed)']); // the 30 min twin is replaced, not kept
});

test('real staging 8 Dec: the classifier re-reads the walk from history -> still ONE walk saved; a saved BP is not offered again', async () => {
    const t = setup();
    await t.send('aaj 25 min walk kiya', CLS({ healthLogs: [L({ activity: 'walking', minutes: 25 })] }));
    // "haan acha tha" is not an answer, and the classifier echoed the walk (now with intensity medium).
    const b = await t.send('haan acha tha', CLS({ healthLogs: [L({ activity: 'walking', minutes: 25, intensity: 'medium' })] }), later(1));
    assert.equal(b.events.find((e) => e.type === 'confirm_required').items.length, 1);
    await t.send('haan', CLS(), later(2));
    assert.equal(t.saved.length, 1);

    await t.send('BP 138/88 aaya', CLS({ healthLogs: [L({ kind: 'bp', systolic: 138, diastolic: 88 })] }), later(3));
    await t.send('haan', CLS(), later(4));
    const echo = await t.send('haan', CLS({ healthLogs: [L({ kind: 'bp', systolic: 138, diastolic: 88 })] }), later(5));
    assert.equal(echo.events.some((e) => e.type === 'confirm_required'), false);
    assert.deepEqual(t.saved.filter((s) => /BP/.test(s)), ['BP 138/88 mmHg']);
});

test('"undo" right after a chat log deletes it through the app delete code; after 10 min it does not', async () => {
    const t = setup();
    await t.send('30 min run kiya', CLS({ healthLogs: [L()] }));
    await t.send('haan', CLS(), later(1));
    const u = await t.send('undo', CLS(), later(2));
    assert.deepEqual(t.deleted, ['w1']);
    assert.match(u.text, /Hata diya: Running 30 min/);

    const t2 = setup();
    await t2.send('30 min run kiya', CLS({ healthLogs: [L()] }));
    await t2.send('haan', CLS(), later(1));
    await t2.send('undo', CLS(), later(15));
    assert.deepEqual(t2.deleted, []);
});
