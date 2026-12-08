/**
 * /api/chat glue for Coach V2: flag off = old chat, typed events only for
 * opt-in apps, fallback when V2 fails before sending text, usage logging.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const mongoose = require('mongoose');

const { handleCoachV2, cleanHistory } = require('../modules/ai-coach/chatHandler');
const { createMemoryCoachStateRepo } = require('../modules/ai-coach/orchestrator/coachStateRepo');

const USER = new mongoose.Types.ObjectId();

function fakeDeps({ answerError = null, facts = [] } = {}) {
    return {
        client: {
            messages: {
                create: async () => ({
                    stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 },
                    content: [{ type: 'text', text: JSON.stringify({ intent: 'profile_update', topics: [], specialists: [], timeframe: 'unspecified', symptoms: [], redFlag: false, distress: false, language: 'english', recommendsFoodOrSupplement: false, facts }) }],
                }),
            },
            beta: {
                messages: {
                    stream: () => {
                        if (answerError) throw answerError;
                        return {
                            async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Noted.' } }; },
                            finalMessage: async () => ({ stop_reason: 'end_turn', model: 'claude-sonnet-5-5', usage: {} }),
                        };
                    },
                },
            },
        },
        getProfileContext: async () => ({ summary: '', completeness: { percent: 50 }, allergies: { state: 'none' }, medications: { state: 'none' }, conditions: { state: 'none' } }),
        coachStateRepo: createMemoryCoachStateRepo(),
        profileTools: { saveFacts: async (u, f) => f.map((x) => ({ ...x, historyId: 'h1' })), undoSaved: async () => 0 },
        logger: { warn: () => {}, error: () => {} },
        specialistDeps: {
            sleep: { getSleepAnalytics: async () => ({ entries: [] }) },
            recovery: { getRecoveryAnalytics: async () => ({ entries: [] }) },
        },
    };
}

function harness(body) {
    const res = new EventEmitter();
    res.writableEnded = false;
    const req = { user: { _id: USER, name: 'Coach Test' }, body, res };
    const out = { tokens: [], events: [], finished: 0 };
    return {
        req,
        out,
        io: {
            sendToken: (t) => out.tokens.push(t),
            sendEvent: (e) => out.events.push(e),
            finishStream: () => { out.finished++; },
        },
    };
}

async function withEnv(env, fn) {
    const old = { AI_COACH_V2: process.env.AI_COACH_V2, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
    Object.assign(process.env, env);
    try { return await fn(); } finally {
        for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
}

const ON = { AI_COACH_V2: 'true', ANTHROPIC_API_KEY: 'sk-ant-test' };
const NOTE = { target: 'allergies', value: 'Dust', none: false, statedAs: 'volunteered', aboutSelf: true };

test('flag off: returns false, sends nothing (old chat runs)', async () => {
    await withEnv({ AI_COACH_V2: 'false', ANTHROPIC_API_KEY: 'sk-ant-test' }, async () => {
        const h = harness({ query: 'hello there' });
        assert.equal(await handleCoachV2({ req: h.req, ...h.io, deps: fakeDeps() }), false);
        assert.equal(h.out.tokens.length + h.out.finished, 0);
    });
});

test('old app (no opt-in): only token events, never typed events', async () => {
    await withEnv(ON, async () => {
        const h = harness({ query: 'I am allergic to dust' });
        assert.equal(await handleCoachV2({ req: h.req, ...h.io, deps: fakeDeps({ facts: [NOTE] }) }), true);
        // 8 Dec: the model's "Noted." asked nothing, so the server adds the card's question.
        assert.deepEqual(h.out.tokens, ['Noted.', '\n\nShall I save to your profile? (yes / no)']);
        assert.deepEqual(h.out.events, []);
        assert.equal(h.out.finished, 1);
    });
});

test('new app (coachEvents: true): typed profile events too', async () => {
    await withEnv(ON, async () => {
        const h = harness({ query: 'I am allergic to dust', coachEvents: true });
        await handleCoachV2({ req: h.req, ...h.io, deps: fakeDeps({ facts: [NOTE] }) });
        assert.equal(h.out.events[0].type, 'profile_confirm');
        assert.equal(h.out.events[0].facts[0].value, 'Dust');
    });
});

test('8 Dec: both answer models failing -> one fixed line, stream finished, never the old chat', async () => {
    await withEnv(ON, async () => {
        const h = harness({ query: 'how did I sleep' });
        const silenced = [console.error, console.warn];
        console.error = () => {}; console.warn = () => {};
        try {
            assert.equal(await handleCoachV2({ req: h.req, ...h.io, deps: fakeDeps({ answerError: new Error('overloaded') }) }), true);
        } finally { [console.error, console.warn] = silenced; }
        assert.match(h.out.tokens.join(''), /trouble answering right now/);
        assert.equal(h.out.finished, 1);
    });
});

test('history: roles normalised, empty dropped, last turns only', () => {
    const h = cleanHistory([{ role: 'bot', content: 'x' }, { role: 'user', content: ' ' }, { role: 'user', content: 'hi' }, null]);
    assert.deepEqual(h, [{ role: 'assistant', content: 'x' }, { role: 'user', content: 'hi' }]);
    assert.equal(cleanHistory(Array.from({ length: 60 }, (_, i) => ({ role: 'user', content: `m${i}` }))).length, 40); // 20 turns (8 Dec)
    assert.deepEqual(cleanHistory('nope'), []);
});

test('8 Dec: loadHistory uses the longer of the app and the saved chat, never doubles the current message, and never waits long', async () => {
    const { loadHistory } = require('../modules/ai-coach/chatHandler');
    const saved = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `s${i}` }));
    const withCurrent = [...saved, { role: 'user', content: 'aaj kya khaun?' }];
    const h = await loadHistory('u', [{ role: 'user', content: 'a' }], 'aaj kya khaun?', { loadSaved: async () => ({ messages: withCurrent }) });
    assert.equal(h.length, 30); // saved was longer; the current message dropped
    assert.equal(h[0].content, 's0');
    const app = await loadHistory('u', saved.slice(0, 4), 'x', { loadSaved: async () => { throw new Error('redis down'); } });
    assert.equal(app.length, 4); // read failed: app history
    const slow = await loadHistory('u', saved.slice(0, 2), 'x', { loadSaved: () => new Promise((r) => setTimeout(() => r({ messages: saved }), 2000)), budgetMs: 50 });
    assert.equal(slow.length, 2); // too slow: did not wait
});
