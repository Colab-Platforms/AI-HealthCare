/**
 * Real BP route -> HealthProfile.vitalFindings on the staging DB (4 Dec).
 * Run: USE_STAGING_DB=true node --test --test-force-exit tests/vitalFindings.staging.test.js
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dotenv').config();
const shouldRun = process.env.USE_STAGING_DB === 'true';

test('3 high BP readings -> vitalFindings.bp high; typo refused; delete -> finding gone; no condition added', { skip: !shouldRun }, async () => {
    const mongoose = require('mongoose');
    await require('../config/db')();
    assert.match(mongoose.connection.name, /staging$/, 'refusing to run outside staging');

    const router = require('../routes/metricRoutes');
    const HealthMetric = require('../models/HealthMetric');
    const User = require('../models/User');
    const HealthProfile = require('../modules/health-profile/models/HealthProfile');
    const handler = (method, path) => router.stack.find((l) => l.route?.path === path && l.route.methods[method]).route.stack.at(-1).handle;
    const call = (h, req) => new Promise((resolve) => {
        const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { resolve({ code: this.code, body: b }); } };
        h(req, res);
    });

    const userId = new mongoose.Types.ObjectId();
    await User.collection.insertOne({ _id: userId, name: 'Amish Kumar', email: `vitals-test-${userId}@example.invalid` });
    await HealthProfile.create({ user: userId, basic: { dateOfBirth: new Date('1996-05-10'), gender: 'male' } });
    const user = { _id: userId };
    try {
        const postBp = handler('post', '/blood-pressure');
        assert.equal((await call(postBp, { body: { systolic: 1600, diastolic: 90 }, user })).code, 400);
        const ids = [];
        for (const [s, d] of [[150, 95], [155, 98], [148, 92]]) {
            const t0 = Date.now();
            const r = await call(postBp, { body: { systolic: s, diastolic: d }, user });
            console.log(`BP save + vitalFindings took ${Date.now() - t0} ms`);
            assert.equal(r.code, 201);
            ids.push(String(r.body._id));
        }
        let hp = await HealthProfile.findOne({ user: userId }).lean();
        assert.deepEqual([hp.vitalFindings.bp.status, hp.vitalFindings.bp.avgSystolic, hp.vitalFindings.bp.avgDiastolic], ['high', 151, 95]);
        assert.equal((hp.conditions?.items || []).length, 0, 'never adds a condition by itself');

        // "Has a doctor told you that you have high BP?" -> only "yes" adds it.
        const list = await call(handler('get', '/profile-questions'), { user });
        assert.deepEqual(list.body.questions.map((q) => [q.key, q.basedOn.avgSystolic, q.basedOn.highReadings]), [['hypertension', 151, 3]]);
        const answer = handler('post', '/profile-questions/:key');
        const areq = (body) => ({ params: { key: 'hypertension' }, body, user });
        assert.equal((await call(answer, areq({ answer: 'maybe' }))).code, 400);
        assert.equal((await call(answer, areq({ answer: 'yes', option: 'Diabetes' }))).code, 400);
        const yes = await call(answer, areq({ answer: 'yes' }));
        assert.equal(yes.code, 200);
        assert.equal(yes.body.question.status, 'added');
        assert.equal((await call(answer, areq({ answer: 'no' }))).code, 409);
        hp = await HealthProfile.findOne({ user: userId }).lean();
        assert.deepEqual(hp.conditions.items.map((c) => c.name), ['High blood pressure']);
        assert.deepEqual((await call(handler('get', '/profile-questions'), { user })).body.questions, [], 'not asked again');

        const del = await call(handler('delete', '/:id'), { params: { id: ids[0] }, user });
        assert.equal(del.code, 200);
        hp = await HealthProfile.findOne({ user: userId }).lean();
        assert.equal(hp.vitalFindings?.bp?.status, undefined, 'two readings left: no finding');
    } finally {
        await HealthMetric.deleteMany({ userId });
        await require('../models/VitalQuestion').deleteMany({ user: userId });
        await HealthProfile.deleteOne({ user: userId });
        await User.deleteOne({ _id: userId });
        await mongoose.connection.collection('profile_history').deleteMany({ user: userId }).catch(() => {});
        await mongoose.disconnect();
    }
});
