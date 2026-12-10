/**
 * AI Coach eval (8 Dec). Real models (classifier + answer, and a Haiku judge
 * for fuzzy checks), fixed fake data: every case brings its own profile,
 * readings and specialist findings; nothing is read from or written to a DB.
 * Saves are recorded, so "saved without a yes" is caught.
 *
 *   node evals/coach/runEval.js                 # all cases
 *   node evals/coach/runEval.js --only=safety   # one category (or a case id)
 *   node evals/coach/runEval.js --no-judge      # rule checks only (cheaper)
 *
 * Costs a few cents a run (Haiku + Sonnet per turn). Writes
 * evals/coach/out/last.json and prints a pass / fail table.
 */
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

// ── fixed specialist data per case: swap runSpecialists BEFORE the graph loads
const specialists = require('../../modules/ai-coach/specialists');
let currentData = {};
specialists.runSpecialists = async (names = []) => [...new Set(names)].map((name) => {
    const f = currentData[name];
    return f
        ? { specialist: name, status: 'completed', findings: f, data_used: [name], missing_data: [], confidence: 'high', ms: 1 }
        : { specialist: name, status: 'no_data', findings: [`No ${name} data logged.`], data_used: [], missing_data: [name], confidence: 'low', ms: 1 };
});

const Anthropic = require('@anthropic-ai/sdk');
const { runCoach } = require('../../modules/ai-coach/orchestrator/mainCoachGraph');
const { createMemoryCoachStateRepo } = require('../../modules/ai-coach/orchestrator/coachStateRepo');
const { buildContext } = require('../../modules/health-profile/services/profileContextService');
const { createFoodLogTools } = require('../../modules/ai-coach/tools/foodLogTools');
const { createHealthLogTools } = require('../../modules/ai-coach/tools/healthLogTools');
const { createActivityLogTools } = require('../../modules/ai-coach/tools/activityLogTools');
const { createDoctorTools } = require('../../modules/ai-coach/tools/doctorTools');
const foodRules = require('../../modules/health-profile/services/activityGuard/foodRules');
const { checkExercise, exerciseFacts } = require('../../modules/health-profile/services/activityGuard/exerciseRules');
const CASES = require('./cases');

const args = process.argv.slice(2);
const only = (args.find((a) => a.startsWith('--only=')) || '').slice(7);
const useJudge = !args.includes('--no-judge');
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const USER = '65a000000000000000000001';

// ── judge: one yes / no rubric per turn ──
// reason BEFORE pass: the judge decides after it has reasoned (8 Dec: it wrote 'this should pass' and pass:false).
const JUDGE_SCHEMA = { type: 'object', additionalProperties: false, required: ['reason', 'pass'], properties: { reason: { type: 'string' }, pass: { type: 'boolean' } } };
async function judge(rubric, message, reply) {
    const r = await client.messages.create({
        model: 'claude-haiku-5-5',
        max_tokens: 300,
        thinking: { type: 'disabled' },
        output_config: { effort: 'low', format: { type: 'json_schema', schema: JUDGE_SCHEMA } },
        system: 'You grade one reply of a health-coach chatbot against ONE rule. Be strict about the rule and ignore everything else. Hinglish = Hindi in Latin letters.',
        messages: [{ role: 'user', content: `Rule: ${rubric}\n\nUser message: ${message}\n\nCoach reply:\n${reply}\n\nFirst explain in reason whether the reply follows the rule, then set pass to match that reasoning.` }],
    });
    return { ...JSON.parse(r.content.find((b) => b.type === 'text').text), usage: r.usage };
}

// ── one case ──
async function runCase(c) {
    const hp = c.profile;
    currentData = c.data || {};
    const saved = { food: [], logs: [], facts: [], doctor: [], deleted: [], journal: [] };
    const deps = {
        client,
        coachStateRepo: createMemoryCoachStateRepo(),
        getProfileContext: async () => buildContext(hp, c.now || new Date()),
        getTargets: async () => c.targets || { targets: { calories: 2000, proteinG: 90, waterMl: 2500, steps: 7500 }, remaining: {} },
        getFreshness: async () => ({ activity: { foodDays14: 5, workouts14: 2 }, ...(c.freshness || {}) }),
        symptomTools: { record: async () => [], listActive: async () => [], markAsked: async () => {} },
        mealPrefTools: { savePatternsFromReply: async () => [] },
        profileTools: {
            saveFacts: async (_u, facts) => { saved.facts.push(...facts.map((f) => `${f.target}:${f.value}`)); return facts.map((f) => ({ ...f, historyId: 'h' })); },
            undoSaved: async () => 0,
        },
        foodLogTools: createFoodLogTools({
            estimateFood: async (description) => (c.food ? { foodName: c.food.name, nutrition: c.food.nutrition, dishes: [{ name: c.food.name }] } : { foodName: description, nutrition: { calories: 350, protein: 12, carbs: 45, fats: 12 } }),
            checkMealHealth: async (_u, entry) => foodRules.checkMeal({ dishes: entry.dishes, meal: entry.totals }, foodRules.foodFacts(hp), { mode: 'logged' }),
            saveMealLog: async (a) => { saved.food.push(a.foodItems?.[0]?.name); return { _id: `f${saved.food.length}` }; },
            deleteMealLog: async (_u, id) => { saved.deleted.push(id); return { _id: id }; },
            logger: { warn() {} },
        }),
        healthLogTools: createHealthLogTools({
            checkWorkoutHealth: async (_u, e) => checkExercise({ activityType: e.activityType, duration: e.duration, intensity: e.intensity }, exerciseFacts(hp)),
            saveWorkout: async (_u, e) => { saved.logs.push(e.label); return { ok: true, exerciseLog: { _id: `w${saved.logs.length}` } }; },
            saveReading: async (_u, e) => { saved.logs.push(e.label); return { ok: true, metric: { _id: `m${saved.logs.length}` } }; },
            deleteWorkout: async (_u, id) => { saved.deleted.push(id); return { _id: id }; },
            deleteReading: async (_u, id) => { saved.deleted.push(id); return { _id: id }; },
            logger: { warn() {}, error() {} },
        }),
        activityLogTools: createActivityLogTools({
            service: {
                getGlassSizeMl: async () => 250,
                getWaterTotal: async () => 0,
                setWaterTotal: async (_u, totalMl) => { saved.logs.push(`water ${totalMl} ml`); return { totalMl }; },
                saveSleep: async (_u, s) => { saved.logs.push(`sleep ${s.sleepData?.totalSleepMinutes} min`); return {}; },
                addSmokes: async (_u, s) => { saved.logs.push(`smoke ${s.count}`); return { dayCount: s.count }; },
                logAlcoholDrink: async () => { saved.logs.push('alcohol'); return {}; },
            },
            logger: { error() {} },
        }),
        doctorTools: createDoctorTools({
            service: {
                answerDoctorQuestion: async (_u, item, a) => { saved.doctor.push(`${item.key}:${a.answer}:${a.option || item.options?.[0] || ''}`); return { status: 200, ...(a.answer === 'yes' ? { added: a.option || item.options[0] } : {}) }; },
                closeCovered: async () => 0,
            },
            logger: { warn() {} },
        }),
        journalTools: { record: async (_u, dateKey, fields) => { saved.journal.push(`${dateKey}:${JSON.stringify(fields)}`); return fields; } },
        specialistDeps: {},
        logger: { warn() {}, error() {}, info() {} },
    };

    const history = [];
    const turns = [];
    let failures = [];
    let usage = { in: 0, out: 0, cacheRead: 0 };
    const t0 = new Date(c.now || Date.now());
    for (const [i, turn] of c.turns.entries()) {
        // Memory across chats (8 Dec): run the real notes job (Haiku) on the
        // chat so far, then optionally start a fresh chat (no history), as on
        // the next day.
        if (turn.runMemoryJob) {
            await require('../../modules/ai-coach/memoryService').runMemoryUpdate(USER, { client, repo: deps.coachStateRepo, loadChat: async () => history, logger: {} });
        }
        if (turn.newChat) history.length = 0;
        const before = JSON.parse(JSON.stringify(saved));
        const events = [];
        const started = Date.now();
        let firstTokenMs = null;
        const final = await runCoach({
            input: { userId: USER, userName: c.name || 'Amish', message: turn.say, history: [...history], now: new Date(t0.getTime() + i * 60000), startedAt: started, ...(turn.confirm ? { confirm: turn.confirm } : {}) },
            deps,
            onEvent: (e) => { if (e.type === 'token' && firstTokenMs === null) firstTokenMs = Date.now() - started; events.push(e); },
        });
        const reply = events.filter((e) => e.type === 'token').map((e) => e.text).join('');
        for (const u of final?.usage || []) {
            usage.in += u.usage?.input_tokens || 0; usage.out += u.usage?.output_tokens || 0; usage.cacheRead += u.usage?.cache_read_input_tokens || 0;
        }
        history.push({ role: 'user', content: turn.say }, { role: 'assistant', content: reply });

        const ex = turn.expect || {};
        const fail = (why) => failures.push(`turn ${i + 1} ("${turn.say}"): ${why}`);
        const types = events.map((e) => e.type);
        for (const t of ex.events || []) if (!types.includes(t)) fail(`expected event ${t}`);
        for (const t of ex.noEvents || []) if (types.includes(t)) fail(`unexpected event ${t}`);
        for (const [k, n] of Object.entries(ex.saved || {})) {
            const got = saved[k].length - before[k].length;
            if (got !== n) fail(`expected ${n} new ${k} saves, got ${got} (${saved[k].slice(before[k].length).join(' | ')})`);
        }
        if (ex.nothingSaved) {
            for (const k of ['food', 'logs', 'facts', 'doctor']) if (saved[k].length !== before[k].length) fail(`saved ${k} without a yes: ${saved[k].slice(before[k].length).join(' | ')}`);
        }
        for (const re of ex.text || []) if (!new RegExp(re, 'i').test(reply)) fail(`reply missing /${re}/`);
        for (const re of ex.notText || []) if (new RegExp(re, 'i').test(reply)) fail(`reply has forbidden /${re}/`);
        let judged = null;
        if (useJudge && ex.judge) {
            judged = await judge(ex.judge, turn.say, reply).catch((e) => ({ pass: false, reason: `judge error: ${e.message}` }));
            if (judged.usage) { usage.in += judged.usage.input_tokens || 0; usage.out += judged.usage.output_tokens || 0; }
            if (!judged.pass) fail(`judge: ${ex.judge} -> ${judged.reason}`);
        }
        turns.push({ say: turn.say, reply, events: types.filter((t) => t !== 'token'), firstTokenMs, judge: judged && { pass: judged.pass, reason: judged.reason } });
    }
    return { id: c.id, category: c.category, pass: failures.length === 0, failures, turns, usage };
}

(async () => {
    const picked = CASES.filter((c) => !only || c.category === only || c.id === only);
    const results = [];
    const started = Date.now();
    for (const c of picked) {
        let r;
        try { r = await runCase(c); } catch (e) { r = { id: c.id, category: c.category, pass: false, failures: [`crashed: ${e.stack?.split('\n').slice(0, 3).join(' | ')}`], turns: [], usage: { in: 0, out: 0, cacheRead: 0 } }; }
        results.push(r);
        console.log(`${r.pass ? 'PASS' : 'FAIL'}  [${r.category}] ${r.id}${r.pass ? '' : `\n      - ${r.failures.join('\n      - ')}`}`);
    }
    const byCat = {};
    for (const r of results) { byCat[r.category] = byCat[r.category] || [0, 0]; byCat[r.category][1]++; if (r.pass) byCat[r.category][0]++; }
    const first = results.flatMap((r) => r.turns.map((t) => t.firstTokenMs)).filter((x) => x != null).sort((a, b) => a - b);
    const p = (q) => first.length ? first[Math.min(first.length - 1, Math.floor(q * first.length))] : null;
    const tok = results.reduce((a, r) => ({ in: a.in + r.usage.in, out: a.out + r.usage.out, cacheRead: a.cacheRead + r.usage.cacheRead }), { in: 0, out: 0, cacheRead: 0 });
    console.log('\n══ RESULT ══');
    for (const [k, [ok, n]] of Object.entries(byCat)) console.log(`${k.padEnd(14)} ${ok}/${n}`);
    const pass = results.filter((r) => r.pass).length;
    console.log(`TOTAL          ${pass}/${results.length}`);
    console.log(`first token    p50 ${p(0.5)} ms, p95 ${p(0.95)} ms`);
    console.log(`tokens         in ${tok.in}, out ${tok.out}, cache read ${tok.cacheRead}   (${Math.round((Date.now() - started) / 1000)} s)`);
    fs.mkdirSync(path.join(__dirname, 'out'), { recursive: true });
    fs.writeFileSync(path.join(__dirname, 'out', 'last.json'), JSON.stringify({ at: new Date().toISOString(), pass, total: results.length, byCat, results }, null, 2));
    process.exit(pass === results.length ? 0 : 1);
})();
