/**
 * Day journal + patterns in the coach (8 Dec): habits read from the logs,
 * stress said in chat saved for the right day, the evening question only when
 * it can help, and the patterns answer honest about missing data.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { buildSeries } = require('../modules/ai-coach/journal/journalService');
const { pickCheckIn } = require('../modules/ai-coach/orchestrator/checkIns');
const { patternsSpecialist } = require('../modules/ai-coach/specialists/patterns');
const { runCoach } = require('../modules/ai-coach/orchestrator/mainCoachGraph');
const { createMemoryCoachStateRepo } = require('../modules/ai-coach/orchestrator/coachStateRepo');

const NOW = new Date('2026-12-08T15:00:00Z'); // 20:30 IST

test('series: late meal from the meal time (IST), alcohol from its log, unknown when nothing was logged that day', () => {
    const { days, outcomes } = buildSeries({
        user: { alcoholLog: { '2026-12-06': { count: 2 } } },
        meals: [{ timestamp: new Date('2026-12-06T16:30:00Z') /* 22:00 IST */ }, { timestamp: new Date('2026-12-05T07:00:00Z') }],
        sleeps: [{ date: new Date('2026-12-07T00:00:00Z'), totalSleepMinutes: 340 }],
        recoveries: [{ date: '2026-12-07', recoveryScore: 41 }],
    }, NOW);
    const d6 = days.find((d) => d.dateKey === '2026-12-06');
    const d5 = days.find((d) => d.dateKey === '2026-12-05');
    const d4 = days.find((d) => d.dateKey === '2026-12-04');
    assert.deepEqual([d6.alcohol, d6.lateMeal], [true, true]);
    assert.deepEqual([d5.alcohol, d5.lateMeal], [false, false]);
    assert.deepEqual([d4.alcohol, d4.lateMeal], [null, null]); // nothing logged: unknown, not "no"
    assert.deepEqual(outcomes.get('2026-12-07'), { sleepMin: 340, recovery: 41 });
});

const CI = (over = {}) => pickCheckIn({
    classification: { intent: 'health_coaching', replyMode: 'coaching', topics: ['general'], language: 'hinglish', symptoms: [] },
    freshness: { activity: {}, journal: { todayStress: null, yesterdayStress: null, sleepNights14: 6 } },
    symptoms: [], askedLog: {}, now: NOW, ...over,
});

test('evening question: after 6 pm, once a day, not while unwell, not without sleep data, follows up a stressful yesterday', () => {
    assert.equal(CI().kind, 'journal');
    assert.equal(CI({ now: new Date('2026-12-08T09:00:00Z') }), null); // 14:30 IST
    assert.equal(CI({ askedLog: { 'checkin:journal': new Date(NOW.getTime() - 3600000) } }), null);
    assert.equal(CI({ symptoms: [{ key: 'headache', name: 'headache', startedAt: NOW, lastMentionedAt: NOW, lastAskedAt: NOW }] })?.kind === 'journal', false);
    assert.equal(CI({ freshness: { activity: {}, journal: { todayStress: null, sleepNights14: 1 } } }), null);
    assert.equal(CI({ freshness: { activity: {}, journal: { todayStress: 'low', sleepNights14: 6 } } }), null);
    assert.match(CI({ freshness: { activity: {}, journal: { todayStress: null, yesterdayStress: 'high', sleepNights14: 6 } } }).question.hi, /Kal stress zyada tha/);
});

test('patterns specialist: patterns as plain lines; too little data -> says so, invents nothing', async () => {
    const p = await patternsSpecialist({ userId: 'u', deps: { getPatterns: async () => ({ patterns: [{ habit: 'alcohol', metric: 'sleepMin', diff: -48, withDays: 7, sameSide: 6, withAvg: 380, withoutAvg: 428, withoutDays: 20, consistency: 0.86 }], nights: 30 }) } });
    assert.match(p.findings.join(' '), /On days you had alcohol, your sleep tended to be 48 min lower \(6 of 7 times\)/);
    const none = await patternsSpecialist({ userId: 'u', deps: { getPatterns: async () => ({ patterns: [], nights: 4, needMore: true }) } });
    assert.equal(none.status, 'no_data');
    assert.match(none.findings[0], /Not enough data .* 4 nights/);
});

test('chat: "aaj bahut stress tha" is saved for today; "kal raat phone chalaya" for yesterday; nothing for a question', async () => {
    const saved = [];
    let next;
    const base = { intent: 'health_coaching', replyMode: 'coaching', askedMetrics: [], activityLogs: [], healthLogs: [], topics: ['general'], specialists: [], timeframe: 'today', lookbackDays: 0, symptoms: [], symptomUpdates: [], redFlag: false, distress: false, language: 'hinglish', recommendsFoodOrSupplement: false, facts: [], mealLog: { isLogging: false, mealType: 'unknown', description: '', statedCalories: -1, statedProtein: -1, statedCarbs: -1, statedFats: -1 } };
    const deps = {
        client: {
            messages: { create: async () => ({ stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: JSON.stringify(next) }] }) },
            beta: { messages: { stream: () => ({ async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } }; }, finalMessage: async () => ({ usage: {}, stop_reason: 'end_turn' }) }) } },
        },
        coachStateRepo: createMemoryCoachStateRepo(),
        getProfileContext: async () => ({ basic: { age: 30 }, allergies: { state: 'none' }, medications: { state: 'none' }, conditions: { state: 'none', items: [] }, fitness: { limitations: ['none'] }, diet: {} }),
        getTargets: async () => ({ targets: {}, remaining: {} }),
        getFreshness: async () => ({ activity: {} }),
        journalTools: { record: async (_u, dateKey, fields) => { saved.push([dateKey, fields]); return fields; } },
        logger: { warn() {}, error() {}, info() {} },
        specialistDeps: {},
    };
    const send = async (message, journal) => {
        next = { ...base, journal: { stress: 'unknown', caffeineLate: 'unknown', screenLate: 'unknown', day: 'today', ...journal } };
        await runCoach({ input: { userId: String(new mongoose.Types.ObjectId()), userName: 'Rahul', message, history: [], now: NOW, startedAt: Date.now() }, deps, onEvent: () => {} });
    };
    await send('aaj office mein bahut stress tha', { stress: 'high' });
    await send('kal raat der tak phone chalaya', { screenLate: 'yes', day: 'yesterday' });
    await send('stress kam kaise karu?', {});
    assert.deepEqual(saved, [['2026-12-08', { stress: 'high' }], ['2026-12-07', { screenLate: true }]]);
});
