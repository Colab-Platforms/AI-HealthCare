// AI Coach V2 settings. One place for models, effort and time limits so the
// speed / cost trade-offs are tuned here, not scattered across the graph.

const isEnabled = () => process.env.AI_COACH_V2 === 'true';

// The coach's name (8 Dec, user's choice). One place: the V2 prompt and the
// old chat both read it, so a rename is one line.
const COACH_NAME = 'Amish';

module.exports = {
    isEnabled,
    COACH_NAME,

    // Haiku 5.5: classify + fact extraction (one call). Sonnet 5.5: the answer.
    // Neither model accepts `temperature`; thinking depth is `effort`.
    // backupResponder (8 Dec): answers with the SAME prompt, rules and data
    // when the responder fails before its first word (no old-chat fallback).
    MODELS: {
        backupResponder: 'claude-haiku-5-5',
        classifier: 'claude-haiku-5-5',
        responder: 'claude-sonnet-5-5',
    },
    EFFORT: {
        classifier: 'low',
        responder: 'low',
    },
    MAX_TOKENS: {
        classifier: 1024,
        responder: 2000, // reply length is set by the prompt; this is only the ceiling
    },

    // Sonnet 5.5 can't take thinking "disabled"; "between_tools" turns thinking
    // off when no tools are used (our case) -> fastest first token. Switch to
    // { type: 'adaptive' } if answers need more reasoning (measure first).
    RESPONDER_THINKING: { type: 'between_tools' },

    // Haiku 5.5: thinking is on by default; "disabled" is accepted at effort
    // high or below. Classification doesn't need it.
    CLASSIFIER_THINKING: { type: 'disabled' },

    // Server-side fallback if Sonnet 5.5 declines a request (beta).
    RESPONDER_FALLBACK: { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' },

    // Time limits (ms). A slow step degrades the answer, never blocks it.
    TIMEOUTS: {
        classifier: 4000,    // fall back to keyword routing after this
        specialist: 2500,    // each specialist; a late one is reported as "data unavailable"
        specialistLong: 5000, // when the question goes months back (first read; then cached 6 h)
    },

    // How long a skipped coach question stays quiet before it may be asked again.
    GAP_SNOOZE_DAYS: 7,

    // Conversation turns sent to the answer model (each turn = user + assistant).
    // 20 (8 Dec, was 6): "what I said 15 messages ago" must be in the request
    // word for word. The old turns are a cached prefix (responseGenerator), so
    // the extra ~4-5k tokens are read from cache at a fraction of the price.
    // The classifier still reads only the last 2 turns.
    HISTORY_TURNS: 20,
};
