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
    let sentUser = null;
    ai.analyzeHealthReport = async (text, user) => { sentUser = user; return JSON.parse(JSON.stringify(next)); };
    // No real email or push from a test.
    require('../services/emailService').sendReportAnalysisComplete = async () => {};
    require('../services/lifecycleNotificationService').notifyReportReady = async () => {};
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
        assert.equal(sentUser.name, undefined, 'the name never goes to the AI');
        assert.deepEqual(sentUser.patientContext, { age: 30, gender: 'male', conditions: [], medicines: [] });
        assert.doesNotMatch(ai.reportUserContext(sentUser, 'Blood Test'), /Amish/);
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

        // Misread value: LDL "1600" (should be 160) is flagged and used nowhere until corrected.
        const misread = await upload({ patientName: 'Amish Kumar', patientAge: 30, patientGender: 'Male', reportDate: '2026-11-25', metrics: { 'LDL Cholesterol': { value: 1600, unit: 'mg/dL', status: 'high', normalRange: '0-100' } } });
        assert.equal(misread.status, 'completed');
        assert.deepEqual(misread.valueChecks.map((c) => [c.key, c.status, c.reasons]), [['LDL Cholesterol', 'suspect', ['impossible', 'far_outside_range']]]);
        assert.deepEqual(misread.profileSuggestions || [], [], 'no question from a suspect value');
        let hp3 = await HealthProfile.findOne({ user: userId }).lean();
        assert.equal(hp3.labFindings.items.some((i) => /ldl/i.test(i.key)), false, 'suspect value not in the profile');

        const vreq = (body) => ({ params: { id: String(misread._id), key: 'LDL Cholesterol' }, body, user: { _id: userId } });
        assert.equal((await call(ctrl.answerValueCheck, vreq({ action: 'correct', value: 'abc' }))).code, 400);
        const fixed = await call(ctrl.answerValueCheck, vreq({ action: 'correct', value: 160 }));
        assert.equal(fixed.code, 200);
        assert.equal(fixed.body.check.status, 'corrected');
        assert.deepEqual(fixed.body.profileSuggestions.map((s) => s.key), ['cholesterol'], 'question asked once the value is real');
        hp3 = await HealthProfile.findOne({ user: userId }).lean();
        assert.deepEqual(hp3.labFindings.items.filter((i) => /ldl/i.test(i.key)).map((i) => [i.value, i.status]), [[160, 'high']]);
        assert.equal((await call(ctrl.answerValueCheck, vreq({ action: 'confirm' }))).code, 409);

        // Compare API: test by test, no AI; HbA1c 7.1 (20 Nov) -> 6.5 (1 Dec), the LDL report in between is skipped.
        const later = await upload({ patientName: 'Amish Kumar', patientAge: 30, patientGender: 'Male', reportDate: '2026-12-01', metrics: { HbA1c: { value: 6.5, unit: '%', status: 'high', normalRange: '4-5.6' } } });
        const t0 = Date.now();
        const cmp = await call(ctrl.compareWithPrevious, { params: { id: String(later._id) }, user: { _id: userId } });
        const ms = Date.now() - t0;
        console.log(`compare API took ${ms} ms`);
        assert.equal(cmp.code, 200);
        assert.deepEqual(cmp.body.comparison.metricChanges.map((x) => [x.name, x.previousValue, x.currentValue, x.change]), [['HbA1c', 7.1, 6.5, 'better']]);
        assert.equal(String(cmp.body.previousReport._id), String(mine._id));
        assert.equal(later.comparison.data.overallTrend, 'improving', 'saved comparison says the same');
        const dadCmp = await call(ctrl.compareWithPrevious, { params: { id: String(dad._id) }, user: { _id: userId } });
        assert.equal(dadCmp.code, 409, "a family member's report is not compared with the user's");
    } finally {
        await HealthReport.deleteMany({ user: userId });
        await HealthProfile.deleteOne({ user: userId });
        await User.deleteOne({ _id: userId });
        await mongoose.connection.collection('profile_history').deleteMany({ user: userId }).catch(() => {});
        await mongoose.disconnect();
    }
});
