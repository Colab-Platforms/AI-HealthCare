/**
 * "Has a doctor told you ...?" in the AI coach chat (8 Dec): one question per
 * condition across report + home readings, asked only when the chat is about
 * it, answered with the same code as the screens, only "yes" adds a condition.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const dq = require('../modules/health-profile/services/doctorQuestions');
const { runCoach } = require('../modules/ai-coach/orchestrator/mainCoachGraph');
const { createMemoryCoachStateRepo } = require('../modules/ai-coach/orchestrator/coachStateRepo');
const { createDoctorTools } = require('../modules/ai-coach/tools/doctorTools');

// ── service (fake models) ──
const lean = (v) => ({ lean: async () => v, sort() { return this; }, select() { return this; }, limit() { return this; } });
const Q = (over) => ({ key: 'diabetes', status: 'pending', options: ['Type 2 Diabetes', 'Prediabetes'], question: { english: 'Has a doctor told you that you have diabetes or prediabetes?', hinglish: 'Kya doctor ne kaha...' }, ...over });

test('listOpen: diabetes from a report AND home readings is ONE question with both sources; a condition already in the profile is not asked', async () => {
    const VitalQuestion = { find: () => lean([Q({ basedOn: { value: 7.2 } }), Q({ key: 'hypertension', options: ['Hypertension'] })]) };
    const HealthReport = { find: () => lean([{ _id: 'r1', createdAt: new Date(), profileSuggestions: [{ key: 'diabetes', status: 'pending', options: ['Type 2 Diabetes', 'Prediabetes'], question: { english: 'q' }, marker: 'HbA1c', value: 7.1 }] }]) };
    const list = await dq.listOpen('u1', { VitalQuestion, HealthReport, loadProfile: async () => ({ conditions: { items: [{ name: 'Hypertension', status: 'active' }] } }) });
    assert.deepEqual(list.map((q) => [q.key, q.sources.map((s) => s.type)]), [['diabetes', ['vital', 'report']]]);
});

test('answerDoctorQuestion: "yes" adds the condition once even with two sources; the second source is only marked', async () => {
    const added = [];
    const marked = [];
    const vitalDeps = {
        VitalQuestion: {
            findOne: () => lean(Q()),
            findOneAndUpdate: () => lean({ ...Q(), status: 'added' }),
            updateOne: async () => ({}),
        },
        writer: { addItem: async (_u, _s, item) => { added.push(item.name); } },
    };
    const report = { HealthReport: {
        findOne: () => lean({ _id: 'r1', profileSuggestions: [{ key: 'diabetes', status: 'pending', options: ['Type 2 Diabetes', 'Prediabetes'] }] }),
        updateOne: async (q, u) => { marked.push(u.$set['profileSuggestions.$.status']); return { modifiedCount: 1 }; },
        findById: () => lean({ profileSuggestions: [{ key: 'diabetes', status: 'added' }] }),
    }, writer: { addItem: async (_u, _s, item) => { added.push(`report:${item.name}`); } } };
    const out = await dq.answerDoctorQuestion('u1', { key: 'diabetes', options: ['Type 2 Diabetes', 'Prediabetes'], sources: [{ type: 'vital' }, { type: 'report', reportId: 'r1' }] }, { answer: 'yes', option: 'Prediabetes' }, { vital: vitalDeps, report });
    assert.equal(out.status, 200);
    assert.equal(out.added, 'Prediabetes');
    assert.deepEqual(added, ['Prediabetes']);
    assert.deepEqual(marked, ['added']);
    const bad = await dq.answerDoctorQuestion('u1', { key: 'diabetes', options: ['Type 2 Diabetes'], sources: [{ type: 'vital' }] }, { answer: 'yes', option: 'Cancer' });
    assert.equal(bad.code, 'INVALID_OPTION');
});

// ── chat ──
const USER = String(new mongoose.Types.ObjectId());
const NOW = new Date('2026-12-08T09:00:00Z');
const later = (min) => new Date(NOW.getTime() + min * 60000);
const CLS = (over = {}) => ({ intent: 'health_coaching', replyMode: 'specific', askedMetrics: [], activityLogs: [], healthLogs: [], topics: ['medical_lab'], specialists: [], timeframe: 'today', lookbackDays: 0, symptoms: [], symptomUpdates: [], redFlag: false, distress: false, language: 'hinglish', recommendsFoodOrSupplement: false, facts: [], mealLog: { isLogging: false, mealType: 'unknown', description: '', statedCalories: -1, statedProtein: -1, statedCarbs: -1, statedFats: -1 }, ...over });
const HTN = { key: 'hypertension', options: ['Hypertension'], question: { english: 'Has a doctor told you that you have high blood pressure (hypertension)?', hinglish: 'Kya doctor ne kaha hai ki aapka BP high hai?' }, basedOn: { from: 'home readings', avgSystolic: 151, avgDiastolic: 95, readings: 3 }, sources: [{ type: 'vital' }] };
const DIAB = { key: 'diabetes', options: ['Type 2 Diabetes', 'Prediabetes'], question: { english: 'Has a doctor told you that you have diabetes or prediabetes?', hinglish: 'Kya doctor ne kaha hai ki aapko diabetes ya prediabetes hai?' }, basedOn: { from: 'lab report', marker: 'HbA1c', value: 7.1, unit: '%' }, sources: [{ type: 'report', reportId: 'r1' }] };

function setup(open = [HTN]) {
    let next = CLS();
    const answers = [];
    let closed = 0;
    const deps = {
        client: {
            messages: { create: async () => ({ stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: JSON.stringify(next) }] }) },
            beta: { messages: { stream: () => ({ async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Teri readings thodi high hain.' } }; }, finalMessage: async () => ({ usage: {}, stop_reason: 'end_turn' }) }) } },
        },
        coachStateRepo: createMemoryCoachStateRepo(),
        getProfileContext: async () => ({ basic: { age: 40 }, allergies: { state: 'none' }, medications: { state: 'none' }, conditions: { state: 'none', items: [] }, fitness: { limitations: ['none'] }, diet: {} }),
        getTargets: async () => ({ targets: {}, remaining: {} }),
        getFreshness: async () => ({ activity: {}, doctorQuestions: open }),
        profileTools: { saveFacts: async (_u, l) => l.map((f) => ({ ...f, historyId: 'h' })), undoSaved: async () => 0 },
        doctorTools: createDoctorTools({
            service: {
                answerDoctorQuestion: async (_u, item, a) => { answers.push([item.key, a.answer, a.option || null]); return { status: 200, ...(a.answer === 'yes' ? { added: a.option || item.options[0] } : {}) }; },
                closeCovered: async () => { closed++; return 0; },
            },
            logger: { warn() {} },
        }),
        logger: { warn() {}, error() {}, info() {} },
        specialistDeps: {},
    };
    const send = async (message, cls, now = NOW) => {
        next = cls || CLS({ replyMode: 'chat', topics: ['general'] });
        const events = [];
        await runCoach({ input: { userId: USER, userName: 'Amish', message, history: [], now, startedAt: Date.now() }, deps, onEvent: (e) => events.push(e) });
        return { events, text: events.filter((e) => e.type === 'token').map((e) => e.text).join('') };
    };
    return { send, answers, closed: () => closed };
}
const asked = (r) => r.events.some((e) => e.type === 'confirm_required' && e.kind === 'doctor');

test('"mera BP kaisa hai?" -> the BP doctor question is asked (server makes sure it ends the reply); "haan" adds Hypertension', async () => {
    const t = setup();
    const a = await t.send('mera bp kaisa hai?', CLS({ askedMetrics: ['bp'] }));
    assert.ok(asked(a));
    assert.match(a.text, /BP high hai\? \(haan \/ nahi\)$/);
    const b = await t.send('haan', null, later(1));
    assert.deepEqual(t.answers, [['hypertension', 'yes', null]]);
    assert.match(b.text, /profile mein jod diya: Hypertension/);
    assert.equal(t.closed(), 1); // a "yes" closes the same question in its other source
});

test('diabetes (two options): "haan" -> which one?; "prediabetes" -> saved as Prediabetes; "nahi" adds nothing', async () => {
    const t = setup([DIAB]);
    const a = await t.send('meri sugar report ka kya matlab hai? hba1c', CLS({ askedMetrics: ['sugar'] }));
    assert.ok(asked(a), JSON.stringify(a.events.map((e) => e.type)));
    const b = await t.send('haan', null, later(1));
    assert.match(b.text, /Kaunsa bataya tha: Type 2 Diabetes ya Prediabetes\?/);
    assert.deepEqual(t.answers, []);
    await t.send('prediabetes', null, later(2));
    assert.deepEqual(t.answers, [['diabetes', 'yes', 'Prediabetes']]);

    const t2 = setup([DIAB]);
    await t2.send('sugar report?', CLS({ askedMetrics: ['sugar'] }));
    const n = await t2.send('nahi', null, later(1));
    assert.deepEqual(t2.answers, [['diabetes', 'no', null]]);
    assert.match(n.text, /kuch nahi joda|nothing added/); // reply language follows the chat
});

test('never out of nowhere: casual chat or an unrelated topic gets no doctor question; asked once a day at most', async () => {
    const t = setup();
    assert.equal(asked(await t.send('kya haal hai', CLS({ replyMode: 'chat', topics: ['general'], intent: 'small_talk' }))), false);
    assert.equal(asked(await t.send('neend nahi aati', CLS({ replyMode: 'coaching', topics: ['sleep'] }))), false);
    assert.equal(asked(await t.send('mera bp kaisa hai?', CLS({ askedMetrics: ['bp'] }))), true);
    await t.send('baad mein bataunga', CLS({ replyMode: 'coaching', topics: ['general'] }), later(1));
    assert.equal(asked(await t.send('bp ke liye kya khaun?', CLS({ askedMetrics: ['bp'], topics: ['nutrition'] }), later(60))), false);
    assert.equal(asked(await t.send('bp ke liye kya khaun?', CLS({ askedMetrics: ['bp'], topics: ['nutrition'] }), later(26 * 60))), true);
});

test('the user tells the chat "doctor ne BP bataya hai" and confirms -> the open question is closed', async () => {
    const t = setup();
    const fact = { target: 'conditions', value: 'Hypertension', none: false, statedAs: 'volunteered', aboutSelf: true };
    await t.send('doctor ne mujhe BP bataya hai', CLS({ replyMode: 'coaching', topics: ['general'], facts: [fact] }));
    await t.send('haan', null, later(1));
    assert.equal(t.closed(), 1);
});
