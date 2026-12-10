// "Has a doctor told you ...?" from the AI coach chat (8 Dec). Thin wrapper on
// health-profile/services/doctorQuestions so the graph can be tested without a DB.

function createDoctorTools({
    service = require('../../health-profile/services/doctorQuestions'),
    logger = console,
} = {}) {
    // pending = CoachState.pendingDoctor -> { ok, added?, code? }
    async function answer(userId, pending, { answer: a, option } = {}) {
        const out = await service.answerDoctorQuestion(userId, { key: pending.key, options: pending.options || [], sources: pending.sources || [] }, { answer: a, option });
        if (out.status === 200 && a === 'yes') await service.closeCovered(userId);
        if (out.status !== 200) logger.warn(`[AICoach] doctor question ${pending.key} not saved: ${out.code || out.status}`);
        return { ok: out.status === 200, added: out.added || null, code: out.code || null };
    }
    // A condition was added another way (the user told the chat): close its questions.
    const closeCovered = (userId) => service.closeCovered(userId);
    return { answer, closeCovered };
}

module.exports = { createDoctorTools };
