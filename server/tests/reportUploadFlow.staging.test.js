/**
 * The real report background flow on the staging DB (4 Dec): owner check,
 * labFindings, "has a doctor told you ...?" question and its answer. Only the
 * AI call is stubbed. Written after a wrong require in the owner check made
 * every analysis fail and no test ran this path.
 * Run: USE_STAGING_DB=true node --test --test-force-exit tests/reportUploadFlow.staging.test.js
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dotenv').config();
const shouldRun = process.env.USE_STAGING_DB === 'true';

function call(handler, req) {
    return new Promise((resolve) => {
        const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { resolve({ code: this.code, body: b }); } };
        handler(req, res);
    });
}

test('own report -> labFindings + question -> "yes" adds the condition; father\'s report -> asked, no question', { skip: !shouldRun }, async () => {
    const mongoose = require('mongoose');
    await require('../config/db')();
    assert.match(mongoose.connection.name, /staging$/, 'refusing to run outside staging');

    // Stub the AI before the controller takes its reference.
    const ai = require('../services/aiService');
    let next = null;
    ai.analyzeHealthReport = async () => JSON.parse(JSON.stringify(next));
    const ctrl = require('../controllers/healthController');
    const HealthReport = require('../models/HealthReport');
    const User = require('../models/User');
    const HealthProfile = require('../modules/health-profile/models/HealthProfile');

    const userId = new mongoose.Types.ObjectId();
    await User.collection.insertOne({ _id: userId, name: 'Amish Kumar', email: `flow-test-${userId}@example.invalid` });
    await HealthProfile.create({ user: userId, basic: { dateOfBirth: new Date('1996-05-10'), gender: 'male' } });
    const upload = async (analysis) => {
        next = { documentCategory: 'lab_report', documentType: 'Blood Test', reportDate: '2026-11-20', summary: 's', ...analysis };
        const r = await HealthReport.create({ user: userId, reportType: 'Blood Test', status: 'processing' });
        await ctrl._processReportInternal(userId, r._id, 'application/pdf', 'text', Buffer.from('x'));
        return HealthReport.findById(r._id).lean();
    };
    try {
        const mine = await upload({ patientName: 'Amish Kumar', patientAge: 30, patientGender: 'Male', metrics: { HbA1c: { value: 7.1, unit: '%', status: 'high', normalRange: '4-5.6' } } });
        assert.equal(mine.status, 'completed', 'analysis must not fail');
        assert.equal(mine.owner.verdict, 'self');
        assert.equal(mine.aiAnalysis.healthScore, undefined);
        const hp = await HealthProfile.findOne({ user: userId }).lean();
        assert.deepEqual(hp.labFindings.items.map((i) => [i.key, i.status]), [['HbA1c', 'high']]);
        assert.deepEqual(mine.profileSuggestions.map((s) => [s.key, s.status]), [['diabetes', 'pending']]);

        const req = (body) => ({ params: { id: String(mine._id), key: 'diabetes' }, body, user: { _id: userId } });
        assert.equal((await call(ctrl.answerProfileSuggestion, req({ answer: 'maybe' }))).code, 400);
        assert.equal((await call(ctrl.answerProfileSuggestion, req({ answer: 'yes', option: 'Type 1' }))).code, 400);
        const yes = await call(ctrl.answerProfileSuggestion, req({ answer: 'yes', option: 'Prediabetes' }));
        assert.equal(yes.code, 200);
        assert.equal(yes.body.suggestion.status, 'added');
        assert.equal((await call(ctrl.answerProfileSuggestion, req({ answer: 'no' }))).code, 409);
        const after = await HealthProfile.findOne({ user: userId }).lean();
        assert.ok(after.conditions.items.some((c) => c.name === 'Prediabetes'), 'condition added on "yes"');

        const dad = await upload({ patientName: 'Rajesh Kumar', patientAge: 58, patientGender: 'Male', metrics: { 'LDL Cholesterol': { value: 190, unit: 'mg/dL', status: 'high', normalRange: '0-100' } } });
        assert.equal(dad.status, 'completed');
        assert.equal(dad.owner.verdict, 'needs_confirmation');
        assert.deepEqual(dad.profileSuggestions || [], []);
        const hp2 = await HealthProfile.findOne({ user: userId }).lean();
        assert.equal(hp2.labFindings.items.some((i) => /ldl/i.test(i.key)), false, "father's LDL never in the profile");
    } finally {
        await HealthReport.deleteMany({ user: userId });
        await HealthProfile.deleteOne({ user: userId });
        await User.deleteOne({ _id: userId });
        await mongoose.connection.collection('profile_history').deleteMany({ user: userId }).catch(() => {});
        await mongoose.disconnect();
    }
});
