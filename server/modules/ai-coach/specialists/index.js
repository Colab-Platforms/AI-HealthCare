const { TIMEOUTS } = require('../config');
const { recoverySpecialist } = require('./recovery');
const { sleepSpecialist } = require('./sleep');
const { fitnessSpecialist } = require('./fitness');
const { nutritionSpecialist } = require('./nutrition');
const { medicalLabSpecialist } = require('./medicalLab');
const { progressSpecialist } = require('./progress');
const { habitsSpecialist } = require('./habits');
const { vitalsSpecialist } = require('./vitals');
const { patternsSpecialist } = require('./patterns');

const REGISTRY = {
    recovery: recoverySpecialist,
    sleep: sleepSpecialist,
    fitness: fitnessSpecialist,
    nutrition: nutritionSpecialist,
    medical_lab: medicalLabSpecialist,
    progress: progressSpecialist,
    habits: habitsSpecialist,
    vitals: vitalsSpecialist, // home BP / sugar / HbA1c readings (8 Dec)
    patterns: patternsSpecialist, // habit -> sleep / recovery patterns (8 Dec)
};

const timeoutAfter = (ms) => new Promise((resolve) => {
    const t = setTimeout(() => resolve({ timedOut: true }), ms);
    if (t.unref) t.unref();
});

// Runs the named specialists in parallel. Each one gets its own time limit;
// a slow or failing one comes back as status 'timeout' / 'error' and the
// answer is built from the rest. Never throws.
async function runSpecialists(names, { userId, now = new Date(), deps = {}, lookbackDays = 0, timeoutMs, logger = console } = {}) {
    const { LONG_RANGE_DAYS } = require('../context/lookback');
    const limit = timeoutMs ?? (lookbackDays > LONG_RANGE_DAYS ? TIMEOUTS.specialistLong : TIMEOUTS.specialist);
    const unique = [...new Set(names)].filter((n) => REGISTRY[n]);
    return Promise.all(unique.map(async (name) => {
        const started = Date.now();
        const timeoutMs = limit;
        // A failed read (DB hiccup) is tried once more inside the same time
        // limit (8 Dec); a timeout is not (the user would wait longer).
        const call = () => REGISTRY[name]({ userId, now, deps: { cache: deps.cache, ...(deps[name] || {}) }, lookbackDays });
        const once = () => call().catch(async (err) => {
            logger.warn(`[AICoach] specialist ${name} failed, retrying once: ${err.message}`);
            return call();
        });
        try {
            const out = await Promise.race([once(), timeoutAfter(timeoutMs)]);
            if (out?.timedOut) {
                logger.warn(`[AICoach] specialist ${name} timed out after ${timeoutMs}ms`);
                return { specialist: name, status: 'timeout', findings: [], data_used: [], missing_data: [name], confidence: 'low', ms: Date.now() - started };
            }
            return { ...out, ms: Date.now() - started };
        } catch (err) {
            // Message only: never log the user's data.
            logger.error(`[AICoach] specialist ${name} failed: ${err.message}`);
            return { specialist: name, status: 'error', findings: [], data_used: [], missing_data: [name], confidence: 'low', ms: Date.now() - started };
        }
    }));
}

module.exports = { runSpecialists, SPECIALIST_NAMES: Object.keys(REGISTRY) };
