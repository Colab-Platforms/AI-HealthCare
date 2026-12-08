// "Has a doctor told you that you have ...?" from every source, in one place (8 Dec).
//
// Two places raise this question today:
//   - home readings  -> VitalQuestion (hypertension, diabetes)        vitalProfileQuestions.js
//   - a lab report   -> HealthReport.profileSuggestions (diabetes,    labProfileSuggestions.js
//                       cholesterol, thyroid, anaemia, gout, kidney, fatty liver)
// The app's screens answer each one where it lives; the AI coach chat asks
// and answers through here, so:
//   - one condition is asked ONCE even when a report and the readings both point to it
//   - an answer in chat closes the screen's question and vice versa (same DB rows)
//   - a condition already in the profile (added any way, e.g. the user told the
//     chat "doctor ne BP bataya hai") closes the open questions for it
// Only a "yes" adds a condition (ProfileWriteService); "no" snoozes it 180 days
// (the declined row is what the sources check). Nothing here diagnoses.

const { buildSafetyConstraints } = require('./safetyConstraints');
const { OWN_REPORT_FILTER } = require('./reportOwnership');

const covered = (hp) => new Set(buildSafetyConstraints(hp || {}).conditionKeys);

// Answer one report's suggestion (the logic POST /reports/:id/profile-suggestions/:key
// had inline). -> { status, code?, message?, suggestion? }
async function answerReportSuggestion(userId, reportId, key, { answer, option } = {}, {
    HealthReport = require('../../../models/HealthReport'),
    writer = require('./profileWriteService'),
    addCondition = true,
} = {}) {
    if (!['yes', 'no'].includes(answer)) return { status: 400, code: 'INVALID_ANSWER', message: "answer must be 'yes' or 'no'" };
    const report = await HealthReport.findOne({ _id: reportId, user: userId }).select('profileSuggestions owner').lean();
    if (!report) return { status: 404, code: 'REPORT_NOT_FOUND', message: 'Report not found' };
    const s = (report.profileSuggestions || []).find((x) => x.key === key);
    if (!s) return { status: 404, code: 'SUGGESTION_NOT_FOUND', message: 'No such question on this report' };
    if (s.status !== 'pending') return { status: 409, code: 'ALREADY_ANSWERED', message: 'Already answered', suggestion: s };
    let picked;
    if (answer === 'yes') {
        picked = option || (s.options || [])[0];
        if (!(s.options || []).includes(picked)) return { status: 400, code: 'INVALID_OPTION', message: `option must be one of: ${(s.options || []).join(', ')}` };
    }
    // Claim first (pending -> answered) so two taps never add twice.
    const claimed = await HealthReport.updateOne(
        { _id: report._id, profileSuggestions: { $elemMatch: { key: s.key, status: 'pending' } } },
        { $set: { 'profileSuggestions.$.status': answer === 'yes' ? 'added' : 'declined', 'profileSuggestions.$.answer': picked, 'profileSuggestions.$.answeredAt': new Date() } },
    );
    if (!claimed.modifiedCount) return { status: 409, code: 'ALREADY_ANSWERED', message: 'Already answered' };
    if (answer === 'yes' && addCondition) {
        try {
            await writer.addItem(userId, 'conditions', { name: picked, status: 'active' }, { source: 'report', verified: true });
        } catch (err) {
            // Put the question back so the user can try again.
            await HealthReport.updateOne(
                { _id: report._id, 'profileSuggestions.key': s.key },
                { $set: { 'profileSuggestions.$.status': 'pending' }, $unset: { 'profileSuggestions.$.answer': 1, 'profileSuggestions.$.answeredAt': 1 } },
            );
            throw err;
        }
    }
    require('../../../utils/cache').delete(`reports:${userId}`);
    const fresh = await HealthReport.findById(report._id).select('profileSuggestions').lean();
    return { status: 200, suggestion: fresh.profileSuggestions.find((x) => x.key === s.key) };
}

// Open questions for this user, one per condition key, newest source first.
//   -> [{ key, question: { english, hinglish }, options, basedOn, sources: [{ type: 'vital' } | { type: 'report', reportId }] }]
async function listOpen(userId, {
    VitalQuestion = require('../../../models/VitalQuestion'),
    HealthReport = require('../../../models/HealthReport'),
    loadProfile = (id) => require('./profileReadService').loadProfile(id),
} = {}) {
    const [hp, vitals, reports] = await Promise.all([
        loadProfile(userId),
        VitalQuestion.find({ user: userId, status: 'pending' }).sort({ createdAt: -1 }).lean(),
        HealthReport.find({ user: userId, ...OWN_REPORT_FILTER, 'profileSuggestions.status': 'pending' })
            .select('profileSuggestions createdAt reportType').sort({ createdAt: -1 }).limit(5).lean(),
    ]);
    const have = covered(hp);
    const byKey = new Map();
    const add = (key, item, source) => {
        if (have.has(key)) return;
        const cur = byKey.get(key);
        if (cur) cur.sources.push(source);
        else byKey.set(key, { key, ...item, sources: [source] });
    };
    for (const v of vitals) {
        add(v.key, { question: v.question, options: v.options || [], basedOn: { from: 'home readings', ...(v.basedOn || {}) } }, { type: 'vital' });
    }
    for (const r of reports) {
        for (const s of (r.profileSuggestions || []).filter((x) => x.status === 'pending')) {
            add(s.key, { question: s.question, options: s.options || [], basedOn: { from: 'lab report', marker: s.marker, value: s.value, unit: s.unit, reportDate: r.createdAt } }, { type: 'report', reportId: String(r._id) });
        }
    }
    return [...byKey.values()];
}

// Answer a question from listOpen in every source it came from. The first
// source adds the condition; the rest are only marked, so it is added once.
//   -> { status: 200, added?: option } | { status: 4xx, code, message }
async function answerDoctorQuestion(userId, item, { answer, option } = {}, deps = {}) {
    if (!item?.key || !item.sources?.length) return { status: 404, code: 'QUESTION_NOT_FOUND', message: 'No such question' };
    if (!['yes', 'no'].includes(answer)) return { status: 400, code: 'INVALID_ANSWER', message: "answer must be 'yes' or 'no'" };
    const picked = answer === 'yes' ? (option || item.options?.[0]) : undefined;
    if (answer === 'yes' && item.options?.length && !item.options.includes(picked)) {
        return { status: 400, code: 'INVALID_OPTION', message: `option must be one of: ${item.options.join(', ')}` };
    }
    const { answerVitalQuestion } = require('./vitalProfileQuestions');
    let first = null;
    for (const src of item.sources) {
        const addCondition = first === null || first.status !== 200;
        const out = src.type === 'vital'
            ? await (addCondition ? answerVitalQuestion(userId, item.key, { answer, option: picked }, deps.vital)
                : markVital(userId, item.key, answer, picked, deps))
            : await answerReportSuggestion(userId, src.reportId, item.key, { answer, option: picked }, { ...(deps.report || {}), addCondition });
        if (first === null || (first.status !== 200 && out.status === 200)) first = out;
    }
    return first.status === 200 ? { status: 200, ...(answer === 'yes' ? { added: picked } : {}) } : first;
}

// Mark a vital question answered without adding the condition again.
async function markVital(userId, key, answer, picked, { VitalQuestion = require('../../../models/VitalQuestion') } = {}) {
    const r = await VitalQuestion.updateOne(
        { user: userId, key, status: 'pending' },
        { $set: { status: answer === 'yes' ? 'added' : 'declined', answer: picked, answeredAt: new Date() } },
    );
    return r.modifiedCount ? { status: 200 } : { status: 409, code: 'ALREADY_ANSWERED' };
}

// The profile now has the condition (added any way): close its open questions
// so neither the screen nor the chat asks it again. Never throws.
async function closeCovered(userId, {
    VitalQuestion = require('../../../models/VitalQuestion'),
    HealthReport = require('../../../models/HealthReport'),
    loadProfile = (id) => require('./profileReadService').loadProfile(id),
} = {}) {
    try {
        const have = [...covered(await loadProfile(userId))];
        if (!have.length) return 0;
        const now = new Date();
        const v = await VitalQuestion.updateMany(
            { user: userId, status: 'pending', key: { $in: have } },
            { $set: { status: 'added', answer: 'already in profile', answeredAt: now } },
        );
        const reports = await HealthReport.find({ user: userId, profileSuggestions: { $elemMatch: { status: 'pending', key: { $in: have } } } }).select('_id').lean();
        for (const r of reports) {
            await HealthReport.updateOne(
                { _id: r._id },
                { $set: { 'profileSuggestions.$[s].status': 'added', 'profileSuggestions.$[s].answer': 'already in profile', 'profileSuggestions.$[s].answeredAt': now } },
                { arrayFilters: [{ 's.status': 'pending', 's.key': { $in: have } }] },
            );
        }
        return (v.modifiedCount || 0) + reports.length;
    } catch (err) {
        console.error(`[DoctorQuestions] closeCovered failed for ${userId}: ${err.message}`);
        return 0;
    }
}

module.exports = { listOpen, answerDoctorQuestion, answerReportSuggestion, closeCovered };
