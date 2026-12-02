const mongoose = require('mongoose');

// Pricing per million tokens (USD) — update when Anthropic changes pricing
const MODEL_PRICING = {
    'claude-sonnet-4-6':       { input: 3.00,  output: 15.00, cacheRead: 0.30,  cacheWrite: 3.75 },
    'claude-haiku-4-5':        { input: 1.00,  output: 5.00,  cacheRead: 0.10,  cacheWrite: 1.25 },
    'claude-haiku-4-5-20251001': { input: 1.00, output: 5.00, cacheRead: 0.10,  cacheWrite: 1.25 },
    // Retired/never-valid IDs. Kept only so historical UsageLog rows still price
    // correctly — do not send either to the API.
    'claude-3-5-haiku-latest': { input: 1.00,  output: 5.00,  cacheRead: 0.10,  cacheWrite: 1.25 },
    'claude-4-haiku-latest':   { input: 1.00,  output: 5.00,  cacheRead: 0.10,  cacheWrite: 1.25 },
    'claude-opus-4-8':         { input: 5.00,  output: 25.00, cacheRead: 0.50,  cacheWrite: 6.25 },
    // AI Coach V2 (modules/ai-coach). Cache write = 1.25x input (5-min TTL).
    'claude-sonnet-5-5':       { input: 2.00,  output: 10.00, cacheRead: 0.10,  cacheWrite: 2.50 },
    'claude-haiku-5-5':        { input: 0.10,  output: 0.50,  cacheRead: 0.01,  cacheWrite: 0.125 },
    // OpenRouter models — verify against https://openrouter.ai/models before relying on cost totals
    'google/gemini-3-flash-preview': { input: 0.50, output: 3.00, cacheRead: 0.125, cacheWrite: 0 },
    'google/gemini-2.5-flash':      { input: 0.30, output: 2.50, cacheRead: 0.075, cacheWrite: 0 },
    'google/gemini-2.5-flash-lite': { input: 0.10, output: 0.40, cacheRead: 0.025, cacheWrite: 0 },
    // Insight model chain. Before these were listed, every call fell through
    // to the Sonnet default below and was recorded at ~10x its real cost.
    'nvidia/nemotron-3-super-120b-a12b': { input: 0.30, output: 2.40, cacheRead: 0, cacheWrite: 0 },
    'anthropic/claude-haiku-4.5':        { input: 1.00, output: 5.00, cacheRead: 0.10, cacheWrite: 1.25 },
    'anthropic/claude-haiku-5.5':        { input: 0.10, output: 0.50, cacheRead: 0.01, cacheWrite: 0.125 },
};

const FREE_PRICING = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

const calcCost = (model, inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0) => {
    // OpenRouter marks zero-cost variants with a ':free' suffix. Matching on the
    // suffix (instead of listing every slug) keeps cost totals honest when the
    // free-model chain in openrouterAI.js changes.
    if (typeof model === 'string' && model.endsWith(':free')) return 0;
    const pricing = MODEL_PRICING[model] || { input: 3.00, output: 15.00, cacheRead: 0.30, cacheWrite: 3.75 };
    return (
        (inputTokens      * pricing.input      / 1_000_000) +
        (outputTokens     * pricing.output     / 1_000_000) +
        (cacheReadTokens  * pricing.cacheRead  / 1_000_000) +
        (cacheWriteTokens * pricing.cacheWrite / 1_000_000)
    );
};

const usageLogSchema = new mongoose.Schema({
    userId:            { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    feature:           { type: String, required: true, enum: [
        'validate_report', 'analyze_report', 'reanalyze_report',
        'ai_chat', 'chat_about_report', 'metric_info',
        // AI Coach V2: the answer, and the classify/extract call
        'ai_coach_v2', 'ai_coach_classify',
        'compare_reports', 'health_dna', 'vitals_insights',
        'diet_plan', 'translate', 'nutrition_analysis',
        // Follow-up push nudge copy (nudgeService.js)
        'nudge_generation',
        // Current nightly insight categories
        'daily_insight_overall', 'daily_insight_sleep',
        'daily_insight_nutrition', 'daily_insight_fitness',
        'daily_insight_recovery', 'daily_insight_smoking',
        'daily_insight_alcohol', 'daily_insight_hydration',
        // the corrective rewrite of each (1 Dec: these failed validation, so repair calls went unlogged)
        'daily_insight_overall_repair', 'daily_insight_sleep_repair',
        'daily_insight_nutrition_repair', 'daily_insight_fitness_repair',
        'daily_insight_recovery_repair', 'daily_insight_smoking_repair',
        'daily_insight_alcohol_repair', 'daily_insight_hydration_repair',
        // Weekly/monthly Unified Health Score breakdown insights (rangeInsightService.js)
        'range_insight_overall', 'range_insight_sleep',
        'range_insight_nutrition', 'range_insight_fitness',
        'range_insight_recovery', 'range_insight_smoking',
        'range_insight_alcohol', 'range_insight_hydration',
        // Food DB meal scan: small "name + grams" call (services/foodDb/foodIdentifier.js)
        'food_identification',
        // Food DB meal scan: per-item estimate for foods not in the DB (services/foodDb/aiFoodFallback.js)
        'food_ai_fallback',
        // Retained for historical usage records
        'daily_insight_activity', 'daily_insight_medical', 'other'
    ]},
    model:             { type: String, required: true },
    inputTokens:       { type: Number, default: 0 },
    outputTokens:      { type: Number, default: 0 },
    cacheReadTokens:   { type: Number, default: 0 },
    cacheWriteTokens:  { type: Number, default: 0 },
    totalTokens:       { type: Number, default: 0 },
    costUsd:           { type: Number, default: 0 },
    durationMs:        { type: Number, default: 0 },
    status:            { type: String, enum: ['success', 'error'], default: 'success' },
    errorMessage:      { type: String, default: null },
    reportId:          { type: mongoose.Schema.Types.ObjectId, ref: 'HealthReport', default: null },
}, { timestamps: true });

// Auto-calc totalTokens + costUsd before save
usageLogSchema.pre('save', function (next) {
    this.totalTokens = this.inputTokens + this.outputTokens + this.cacheReadTokens + this.cacheWriteTokens;
    this.costUsd = calcCost(this.model, this.inputTokens, this.outputTokens, this.cacheReadTokens, this.cacheWriteTokens);
    next();
});

// Indexes for fast aggregation queries
usageLogSchema.index({ createdAt: -1 });
usageLogSchema.index({ userId: 1, createdAt: -1 });
usageLogSchema.index({ feature: 1, createdAt: -1 });
usageLogSchema.index({ model: 1 });
usageLogSchema.index({ status: 1 });

module.exports = mongoose.model('UsageLog', usageLogSchema);
module.exports.calcCost = calcCost;
module.exports.MODEL_PRICING = MODEL_PRICING;
