/**
 * "Is this your report?" answer API against the staging DB (3 Dec).
 * Throwaway user + reports; everything is removed at the end.
 * Run: USE_STAGING_DB=true node --test --test-force-exit tests/reportOwner.staging.test.js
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

test('owner answer: self adds the comparison, family removes it, the score never changes, bad input refused', { skip: !shouldRun }, async () => {
    const mongoose = require('mongoose');
    await require('../config/db')();
    assert.match(mongoose.connection.name, /staging$/, 'refusing to run outside staging');
    const HealthReport = require('../models/HealthReport');
    const User = require('../models/User');
    const { setReportOwner } = require('../controllers/healthController');

    const userId = new mongoose.Types.ObjectId();
    await User.collection.insertOne({ _id: userId, name: 'Amish Kumar', email: `owner-test-${userId}@example.invalid`, healthMetrics: { healthScore: 70 } });
    const metrics = { hemoglobin: { value: 14, unit: 'g/dL' }, tsh: { value: 2, unit: 'mIU/L' } };
    const base = { user: userId, reportType: 'Blood Test', category: 'lab_report', status: 'completed' };
    try {
        const old = await HealthReport.create({ ...base, aiAnalysis: { healthScore: 70, metrics }, owner: { verdict: 'self', decidedBy: 'auto' } });
        const dad = await HealthReport.create({ ...base, patientName: 'Rajesh Kumar', aiAnalysis: { healthScore: 55, metrics: { hemoglobin: { value: 12, unit: 'g/dL' }, tsh: { value: 6, unit: 'mIU/L' } } }, owner: { verdict: 'needs_confirmation', reasons: ['name_differs'], decidedBy: 'auto' } });
        const req = (body, id = dad._id) => ({ params: { id: String(id) }, body, user: { _id: userId } });


        assert.equal((await call(setReportOwner, req({ owner: 'mine' }))).code, 400);
        assert.equal((await call(setReportOwner, req({ owner: 'family', relation: 'uncle' }))).code, 400);
        assert.equal((await call(setReportOwner, req({ owner: 'self' }, new mongoose.Types.ObjectId()))).code, 404);

        // "meri hai" -> comparison with his previous report, per marker
        let r = await call(setReportOwner, req({ owner: 'self' }));
        assert.equal(r.code, 200);
        assert.equal(r.body.owner.verdict, 'self');
        assert.equal(String(r.body.comparison.previousReportId), String(old._id));
        assert.equal(r.body.comparison.data.overallTrend, 'stable');
        assert.equal(r.body.comparison.data.scoreDiff, undefined, 'no score in a comparison');
        assert.equal((await User.findById(userId).lean()).healthMetrics.healthScore, 70, 'a report never changes the score');

        // changed mind: "papa ki hai" -> comparison gone
        r = await call(setReportOwner, req({ owner: 'family', relation: 'father', memberName: '  Rajesh Kumar ' }));
        assert.equal(r.code, 200);
        assert.deepEqual([r.body.owner.verdict, r.body.owner.relation, r.body.owner.memberName], ['family', 'father', 'Rajesh Kumar']);
        assert.equal(r.body.comparison, null);
        assert.equal((await User.findById(userId).lean()).healthMetrics.healthScore, 70);

        // a later own report must not compare against the father's report
        const later = await HealthReport.create({ ...base, aiAnalysis: { healthScore: 72, metrics }, owner: { verdict: 'needs_confirmation', decidedBy: 'auto' } });
        r = await call(setReportOwner, req({ owner: 'self' }, later._id));
        assert.equal(String(r.body.comparison.previousReportId), String(old._id));

        // HealthProfile.labFindings: only his own out-of-range markers
        const HealthProfile = require('../modules/health-profile/models/HealthProfile');
        const labs = async () => (await HealthProfile.findOne({ user: userId }).lean())?.labFindings?.items || [];
        const ldl = { 'LDL Cholesterol': { value: 160, unit: 'mg/dL', status: 'high', normalRange: '0-100' } };
        const mine = await HealthReport.create({ ...base, reportDate: new Date('2026-11-01'), aiAnalysis: { metrics: ldl }, owner: { verdict: 'needs_confirmation', decidedBy: 'auto' } });
        await call(setReportOwner, req({ owner: 'self' }, mine._id));
        assert.deepEqual((await labs()).map((i) => [i.value, i.status, i.trend]), [[160, 'high', 'new']]);
        // father's high TSH (from earlier) never appears
        assert.equal((await labs()).some((i) => /tsh/i.test(i.key)), false);
        // "actually my father's": LDL leaves HealthProfile
        await call(setReportOwner, req({ owner: 'family', relation: 'father' }, mine._id));
        assert.deepEqual(await labs(), []);
    } finally {
        await HealthReport.deleteMany({ user: userId });
        await User.deleteOne({ _id: userId });
        await require('../modules/health-profile/models/HealthProfile').deleteOne({ user: userId });
        await mongoose.connection.collection('profile_history').deleteMany({ user: userId }).catch(() => {});
        await mongoose.disconnect();
    }
});
