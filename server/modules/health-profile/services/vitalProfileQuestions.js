// "Has a doctor told you that you have high BP?" from home readings (4 Dec).
// Same rule as report questions: we never diagnose and never add a condition
// on our own; only the user's "yes" adds it (ProfileWriteService, source manual).
//
//   questionsFor(hp, { declinedKeys, openKeys }) -> [{ key, options, question, basedOn }]   (pure)
//   syncVitalQuestions(userId)  -> opens new questions, closes ones no longer true
//   answerVitalQuestion(userId, key, { answer, option }) -> { code, question }
//
// When to ask
// - BP: the 14-day finding is high / very high AND 3+ readings were themselves
//   high (an average pulled up by one reading does not ask).
// - Sugar: fasting average high (3+ readings) or newest HbA1c >= 6.5.
// - Not when the profile already has the condition, a question for it is open
//   (here or on a report), or the user said "no" in the last 180 days.

const { buildSafetyConstraints } = require('./safetyConstraints');
const { vitalFacts } = require('./activityGuard/vitalRules');

const DECLINE_SNOOZE_DAYS = 180;
const DAY = 86400000;

const ASK = {
    hypertension: {
        options: ['High blood pressure'],
        question: {
            english: 'Your recent BP readings are high. Has a doctor told you that you have high blood pressure?',
            hinglish: 'Aapki haal ki BP readings high hain. Kya doctor ne kaha hai ki aapko high BP hai?',
        },
    },
    diabetes: {
        options: ['Type 2 Diabetes', 'Prediabetes'],
        question: {
            english: 'Your logged sugar readings are high. Has a doctor told you that you have diabetes or prediabetes?',
            hinglish: 'Aapki log ki hui sugar readings high hain. Kya doctor ne kaha hai ki aapko diabetes ya prediabetes hai?',
        },
    },
};

// Which questions the current findings call for (before conditions / declines).
function wanted(hp, now = new Date()) {
    const v = vitalFacts(hp, now);
    const out = [];
    const bp = v.get('bp');
    const rawBp = hp?.vitalFindings?.bp;
    if (bp && (rawBp?.highReadings || 0) >= 3) {
        out.push({ key: 'hypertension', basedOn: { avgSystolic: bp.sys, avgDiastolic: bp.dia, readings: bp.readings, highReadings: rawBp.highReadings, status: bp.status } });
    }
    const s = v.get('sugar');
    if (s) {
        out.push({ key: 'diabetes', basedOn: {
            ...(s.fasting ? { fastingAvg: s.fasting.avg, fastingReadings: s.fasting.readings } : {}),
            ...(s.hba1c ? { hba1c: s.hba1c.value } : {}),
        } });
    }
    return out;
}

function questionsFor(hp, { declinedKeys = [], openKeys = [] } = {}, now = new Date()) {
    const have = new Set(buildSafetyConstraints(hp || {}).conditionKeys);
    const skip = new Set([...declinedKeys, ...openKeys]);
    return wanted(hp, now)
        .filter((w) => !have.has(w.key) && !skip.has(w.key))
        .map((w) => ({ ...w, options: ASK[w.key].options, question: ASK[w.key].question }));
}

async function syncVitalQuestions(userId, {
    VitalQuestion = require('../../../models/VitalQuestion'),
    HealthReport = require('../../../models/HealthReport'),
    loadProfile = (id) => require('./profileReadService').loadProfile(id, { noCache: true }),
    now = new Date(),
} = {}) {
    const hp = await loadProfile(userId);
    const stillTrue = new Set(wanted(hp, now).map((w) => w.key));
    const have = new Set(buildSafetyConstraints(hp || {}).conditionKeys);

    // An open question that is no longer true (readings back to normal, or the
    // user added the condition elsewhere) is closed, not left hanging.
    const open = await VitalQuestion.find({ user: userId, status: 'pending' }).select('key').lean();
    const stale = open.filter((q) => !stillTrue.has(q.key) || have.has(q.key)).map((q) => q.key);
    if (stale.length) await VitalQuestion.updateMany({ user: userId, status: 'pending', key: { $in: stale } }, { $set: { status: 'expired' } });

    const since = new Date(now.getTime() - DECLINE_SNOOZE_DAYS * DAY);
    const [declined, reportOpen] = await Promise.all([
        VitalQuestion.find({ user: userId, status: 'declined', answeredAt: { $gte: since } }).select('key').lean(),
        HealthReport.find({ user: userId, profileSuggestions: { $elemMatch: { status: 'pending' } } }).select('profileSuggestions').lean(),
    ]);
    const openKeys = [
        ...open.filter((q) => !stale.includes(q.key)).map((q) => q.key),
        ...reportOpen.flatMap((r) => r.profileSuggestions.filter((s) => s.status === 'pending').map((s) => s.key)),
    ];
    const asks = questionsFor(hp, { declinedKeys: declined.map((d) => d.key), openKeys }, now);
    for (const q of asks) {
        try {
            await VitalQuestion.create({ user: userId, ...q });
        } catch (err) {
            if (err.code !== 11000) throw err; // another request opened it first
        }
    }
    return asks.map((q) => q.key);
}

// Never throws: a question error must not fail saving the reading.
async function syncVitalQuestionsSafe(userId, deps) {
    try {
        return await syncVitalQuestions(userId, deps);
    } catch (err) {
        console.error(`[vitalQuestions] sync failed for ${userId}:`, err.message);
        return [];
    }
}

async function answerVitalQuestion(userId, key, { answer, option } = {}, {
    VitalQuestion = require('../../../models/VitalQuestion'),
    writer = require('./profileWriteService'),
} = {}) {
    if (!['yes', 'no'].includes(answer)) return { status: 400, code: 'INVALID_ANSWER', message: "answer must be 'yes' or 'no'" };
    const q = await VitalQuestion.findOne({ user: userId, key, status: 'pending' }).lean();
    if (!q) {
        const last = await VitalQuestion.findOne({ user: userId, key }).sort({ updatedAt: -1 }).lean();
        return last
            ? { status: 409, code: 'ALREADY_ANSWERED', message: 'Already answered', question: last }
            : { status: 404, code: 'QUESTION_NOT_FOUND', message: 'No such question' };
    }
    let picked;
    if (answer === 'yes') {
        picked = option || q.options[0];
        if (!q.options.includes(picked)) return { status: 400, code: 'INVALID_OPTION', message: `option must be one of: ${q.options.join(', ')}` };
    }
    // Claim first (pending -> answered) so two taps never add the condition twice.
    const claimed = await VitalQuestion.findOneAndUpdate(
        { _id: q._id, status: 'pending' },
        { $set: { status: answer === 'yes' ? 'added' : 'declined', answer: picked, answeredAt: new Date() } },
        { new: true },
    ).lean();
    if (!claimed) return { status: 409, code: 'ALREADY_ANSWERED', message: 'Already answered' };
    if (answer === 'yes') {
        try {
            await writer.addItem(userId, 'conditions', { name: picked, status: 'active' }, { source: 'manual', verified: true });
        } catch (err) {
            await VitalQuestion.updateOne({ _id: q._id }, { $set: { status: 'pending' }, $unset: { answer: 1, answeredAt: 1 } });
            throw err;
        }
    }
    return { status: 200, question: claimed };
}

module.exports = { questionsFor, syncVitalQuestions, syncVitalQuestionsSafe, answerVitalQuestion, DECLINE_SNOOZE_DAYS, ASK };
