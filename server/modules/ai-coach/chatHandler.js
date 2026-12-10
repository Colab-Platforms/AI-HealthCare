// Glue between POST /api/chat (routes/chatRoutes.js) and the Coach V2 graph.
//
// Same endpoint, same SSE format: every client gets `data: {"token": ...}`
// chunks and `data: [DONE]`. Typed events (profile_saved / profile_undone /
// profile_confirm) are sent ONLY when the app opts in with
// `"coachEvents": true` in the request body: an older app that looks for
// `token` in every event would otherwise print "undefined".
//
// Returns true when V2 answered. Returns false when V2 is off or failed before
// sending anything, so the route runs the old chat as before (rollback = flag off).

const Anthropic = require('@anthropic-ai/sdk');
const { isEnabled, HISTORY_TURNS } = require('./config');
const { runCoach } = require('./orchestrator/mainCoachGraph');

const TYPED_EVENTS = new Set([
    'profile_saved', 'profile_undone', 'profile_confirm', 'meal_pref_saved', 'food_log_confirm', 'food_logged',
    'activity_log_confirm', 'activity_logged', // water / sleep / smoke / alcohol (25 Nov)
    'confirm_required', 'logs_undone',         // the yes / no card id + "undo" of chat logs (8 Dec)
    'doctor_answered',                         // "Has a doctor told you ...?" answered in chat (8 Dec)
    'journal_saved',                           // day journal: stress / evening caffeine / late screen (8 Dec)
]);

// The app's card button (8 Dec): { id, answer: 'yes' | 'no', option? } (option:
// the condition picked on a "Has a doctor told you ...?" card). Anything else
// is rejected by the route with 400 before the stream starts.
const CONFIRM_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
function parseConfirm(body) {
    const c = body?.confirm;
    if (c === undefined || c === null) return { ok: true, confirm: null };
    if (typeof c !== 'object' || !CONFIRM_ID_RE.test(String(c.id || '')) || !['yes', 'no'].includes(c.answer)) return { ok: false };
    if (c.option !== undefined && (typeof c.option !== 'string' || !c.option.trim() || c.option.length > 80)) return { ok: false };
    return { ok: true, confirm: { id: String(c.id), answer: c.answer, ...(c.option ? { option: c.option.trim() } : {}) } };
}

let sharedDeps;
function defaultDeps() {
    if (sharedDeps) return sharedDeps;
    const { getProfileContext } = require('../health-profile/services/profileContextService');
    const { mongoRepo } = require('./orchestrator/coachStateRepo');
    const { createProfileTools } = require('./tools/profileTools');
    const { getTargets } = require('./context/targets');
    const { getFreshness } = require('./context/freshness');
    const { createSymptomTools } = require('./tools/symptomTools');
    const { createMealPrefTools } = require('./tools/mealPrefTools');
    const { createFoodLogTools } = require('./tools/foodLogTools');
    const { createActivityLogTools } = require('./tools/activityLogTools');
    sharedDeps = {
        mealPrefTools: createMealPrefTools(),
        foodLogTools: createFoodLogTools(),
        activityLogTools: createActivityLogTools(),
        healthLogTools: require('./tools/healthLogTools').createHealthLogTools(),
        doctorTools: require('./tools/doctorTools').createDoctorTools(),
        scheduleMemoryUpdate: (userId) => require('./memoryService').scheduleMemoryUpdate(userId),
        journalTools: { record: (userId, dateKey, fields) => require('./journal/journalService').recordJournal(userId, dateKey, fields) },
        client: new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }),
        getProfileContext,
        getTargets,
        getFreshness,
        symptomTools: createSymptomTools(),
        coachStateRepo: mongoRepo,
        profileTools: createProfileTools(),
        specialistDeps: {},
        logger: console,
    };
    return sharedDeps;
}

function cleanHistory(conversationHistory) {
    if (!Array.isArray(conversationHistory)) return [];
    return conversationHistory
        .filter((m) => m && typeof m.content === 'string' && m.content.trim())
        .map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.content }))
        .slice(-HISTORY_TURNS * 2);
}

// The chat so far (8 Dec, memory pass A). The app sends its history, but it
// can be short or empty (app restarted); the saved copy (ChatHistory, Redis
// first) is read too and the longer one is used, so "what I said 15 messages
// ago" is in the request word for word. The current message is never doubled.
// A slow or failed read never blocks the answer (300 ms budget).
async function loadHistory(userId, appHistory, currentMessage, {
    loadSaved = (id) => require('../../services/chatHistoryService').getHistory(id),
    budgetMs = 300,
} = {}) {
    const fromApp = cleanHistory(appHistory);
    let saved = [];
    try {
        const h = await Promise.race([loadSaved(userId), new Promise((r) => setTimeout(() => r(null), budgetMs))]);
        saved = cleanHistory(h?.messages);
    } catch { /* app history only */ }
    const best = saved.length > fromApp.length ? saved : fromApp;
    const out = [...best];
    const last = out[out.length - 1];
    if (last && last.role === 'user' && last.content.trim() === String(currentMessage || '').trim()) out.pop();
    return out;
}

function logUsage(userId, entries, durationMs) {
    const UsageLog = require('../../models/UsageLog');
    for (const e of entries || []) {
        UsageLog.create({
            userId,
            feature: e.feature,
            model: e.model,
            inputTokens: e.usage?.input_tokens || 0,
            outputTokens: e.usage?.output_tokens || 0,
            cacheReadTokens: e.usage?.cache_read_input_tokens || 0,
            cacheWriteTokens: e.usage?.cache_creation_input_tokens || 0,
            durationMs,
            status: 'success',
        }).catch((err) => console.error('[AICoach] UsageLog save failed:', err.message));
    }
}

/**
 * @param req          Express request (after protect + consent + limiter + feature checks)
 * @param sendToken    (text) => void      writes { token }
 * @param sendEvent    (object) => void    writes a raw JSON event
 * @param finishStream () => void          writes [DONE] and ends
 */
async function handleCoachV2({ req, sendToken, sendEvent, finishStream, deps }) {
    if (!isEnabled() || !process.env.ANTHROPIC_API_KEY?.startsWith('sk-ant')) return false;

    const user = req.user;
    const wantsEvents = req.body?.coachEvents === true;
    const abort = new AbortController();
    // `res` close = the client went away (on current Node, `req` close fires
    // once the request body is read, not on disconnect).
    const res = req.res;
    if (res?.on) res.on('close', () => { if (!res.writableEnded) abort.abort(); });

    let sentText = false;
    const started = Date.now();
    try {
        const final = await runCoach({
            input: {
                userId: user._id,
                userName: user.name,
                message: String(req.body.query),
                confirm: parseConfirm(req.body).confirm,
                history: await loadHistory(user._id, req.body.conversationHistory, req.body.query, deps?.historyOptions),
                now: new Date(),
                startedAt: started,
            },
            deps: { ...(deps || defaultDeps()), signal: abort.signal },
            onEvent: (event) => {
                if (event.type === 'token') {
                    sentText = true;
                    sendToken(event.text);
                } else if (wantsEvents && TYPED_EVENTS.has(event.type)) {
                    sendEvent(event);
                }
            },
        });
        logUsage(user._id, final?.usage, Date.now() - started);
        finishStream();
        return true;
    } catch (err) {
        if (abort.signal.aborted) return true; // client left; nothing to send
        console.error(`[AICoach] V2 failed for user ${user._id}: ${err.message}`);
        // 8 Dec: no fall back to the old chat (other model, other rules, no
        // "save this?" card); one fixed line in the user's language instead.
        if (!sentText) {
            const hi = /\b(hai|kya|kaise|mera|mujhe|aaj|nahi|haan|karu|khaun|kitna)\b/i.test(String(req.body?.query || ''));
            sendToken(hi ? 'Abhi mujhe jawab dene mein thodi dikkat aa rahi hai. Ek minute mein dobara poochho.' : "I'm having trouble answering right now. Please ask again in a minute.");
            finishStream();
            return true;
        }
        sendToken('\n\nSorry, I lost my train of thought there. Please ask again.');
        finishStream();
        return true;
    }
}

module.exports = { handleCoachV2, cleanHistory, loadHistory, parseConfirm, TYPED_EVENTS };
