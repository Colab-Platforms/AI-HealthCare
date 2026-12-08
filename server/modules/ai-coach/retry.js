// Retry for the coach's side-effect-free steps (8 Dec, reliability pass):
// loading / saving CoachState ($set, safe to repeat) and specialist reads.
// Never for saves that create something (a meal, a workout, a profile fact) or
// for the streamed answer: a repeat there would save twice or say it twice.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// withRetry(fn, { attempts: 3, delays: [150, 400], label, logger })
async function withRetry(fn, { attempts = 3, delays = [150, 400], label = 'step', logger = console } = {}) {
    let last;
    for (let i = 0; i < attempts; i++) {
        try {
            return await fn();
        } catch (err) {
            last = err;
            if (i < attempts - 1) {
                (logger.warn || logger.log || (() => {})).call(logger, `[AICoach] retry ${label} (${i + 1}/${attempts - 1}): ${err.message}`);
                await sleep(delays[Math.min(i, delays.length - 1)]);
            }
        }
    }
    throw last;
}

module.exports = { withRetry };
