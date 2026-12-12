const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const Shareholder = require('../models/Shareholder');
const User = require('../models/User');
const svc = require('../services/shareholderOfferService');
const { hashIdentifier } = require('../utils/shopifyOrder');

const SECRET = 'test-secret';
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2027-01-10T10:00:00Z');
const FUTURE = new Date(Date.now() + 30 * DAY); // isEntitled() reads the wall clock

// Mongoose query stand-in: every chain method returns itself, lean() resolves.
const q = (val) => ({ sort() { return this; }, limit() { return this; }, select() { return this; }, lean: async () => val });

const env = (t, vars) => {
    const prev = {};
    for (const [k, v] of Object.entries(vars)) { prev[k] = process.env[k]; process.env[k] = v; }
    t.after(() => { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
};
const on = (t) => env(t, { SHAREHOLDER_OFFER_ENABLED: 'true', OFFER_MATCH_SECRET: SECRET, SHAREHOLDER_OFFER_DAYS: '' });

const mkUser = (subscription, extra = {}) => ({
    _id: new mongoose.Types.ObjectId(),
    email: 'r@gmail.com', isEmailVerified: true, phone: null, isPhoneVerified: false,
    subscription, ...extra,
});
const TRIAL = { plan: 'free_trial', status: 'active', currentPeriodEnd: FUTURE };
const PAID = { plan: 'take_plus', status: 'active', currentPeriodEnd: FUTURE };
const SHOPIFY = { plan: 'take_plus', status: 'active', grantSource: 'shopify_offer', currentPeriodEnd: FUTURE };

// Wire the DB mocks for one claim; returns the spies.
const wire = (t, user, { candidates = [{ _id: 'S1' }], claimResults, member = false, userUpdate } = {}) => {
    t.mock.method(Shareholder, 'exists', async () => (member ? { _id: 'x' } : null));
    t.mock.method(User, 'findById', () => q(user));
    const find = t.mock.method(Shareholder, 'find', () => q(candidates));
    const results = [...(claimResults || candidates.map((c) => ({ _id: c._id })))];
    const claim = t.mock.method(Shareholder, 'findOneAndUpdate', () => ({ lean: async () => {
        const r = results.shift();
        if (r instanceof Error) throw r;
        return r;
    } }));
    const shUpdate = t.mock.method(Shareholder, 'updateOne', async () => ({ modifiedCount: 1 }));
    const uUpdate = t.mock.method(User, 'updateOne', userUpdate || (async () => ({ modifiedCount: 1 })));
    return { find, claim, shUpdate, uUpdate };
};

test('switch off -> nobody gets it', async (t) => {
    env(t, { SHAREHOLDER_OFFER_ENABLED: 'false', OFFER_MATCH_SECRET: SECRET });
    const spy = t.mock.method(Shareholder, 'findOneAndUpdate', () => { throw new Error('must not claim'); });
    assert.equal(await svc.claimForUser(mkUser(TRIAL), 'signup', NOW), null);
    assert.equal(spy.mock.callCount(), 0);
});

test('unverified email and phone -> no match attempted', async (t) => {
    on(t);
    const user = mkUser(TRIAL, { isEmailVerified: false, phone: '9876543210', isPhoneVerified: false });
    const { find } = wire(t, user);
    assert.equal(await svc.claimForUser(user, 'signup', NOW), null);
    assert.equal(find.mock.callCount(), 0);
});

test('matched on the 14-day trial -> Take+ for 90 days from now, marked shareholder_offer', async (t) => {
    on(t);
    const user = mkUser(TRIAL, { phone: '9876543210', isPhoneVerified: true });
    const { find, claim, uUpdate } = wire(t, user);

    const r = await svc.claimForUser(user, 'signup', NOW);
    assert.equal(r.status, 'applied');
    assert.equal(r.grantedUntil.toISOString(), new Date(NOW.getTime() + 90 * DAY).toISOString());

    const { $or } = find.mock.calls[0].arguments[0];
    assert.deepEqual($or, [
        { emailHashes: hashIdentifier('email', 'r@gmail.com', SECRET) },
        { phoneHashes: hashIdentifier('phone', '9876543210', SECRET) },
    ]);
    assert.deepEqual(claim.mock.calls[0].arguments[0], { _id: 'S1', 'takePlus.userId': null }, 'claim only an unclaimed record');
    const set = uUpdate.mock.calls[0].arguments[1].$set;
    assert.equal(set['subscription.plan'], 'take_plus');
    assert.equal(set['subscription.grantSource'], 'shareholder_offer');
    assert.equal(set['subscription.autoRenew'], false);
    assert.equal(set['subscription.renewalReminderSentAt'], null);
});

test('on a paid plan -> pending, the account is not touched', async (t) => {
    on(t);
    const user = mkUser(PAID);
    const { claim, uUpdate } = wire(t, user);
    const r = await svc.claimForUser(user, 'signup', NOW);
    assert.equal(r.status, 'pending');
    assert.equal(claim.mock.calls[0].arguments[1].$set.takePlus.status, 'pending');
    assert.equal(uUpdate.mock.callCount(), 0);
});

test('on a running Shopify offer -> pending as well', async (t) => {
    on(t);
    const user = mkUser(SHOPIFY);
    const { uUpdate } = wire(t, user);
    assert.equal((await svc.claimForUser(user, 'signup', NOW)).status, 'pending');
    assert.equal(uUpdate.mock.callCount(), 0);
});

test('already a member -> nothing happens (idempotent, e.g. phone verified later)', async (t) => {
    on(t);
    const user = mkUser(TRIAL);
    const { claim } = wire(t, user, { member: true });
    assert.equal(await svc.claimForUser(user, 'phone_verify', NOW), null);
    assert.equal(claim.mock.callCount(), 0);
});

test('shared email: first record taken a moment ago -> the next free one is claimed', async (t) => {
    on(t);
    const user = mkUser(TRIAL);
    const { claim } = wire(t, user, { candidates: [{ _id: 'S1' }, { _id: 'S2' }], claimResults: [null, { _id: 'S2' }] });
    assert.equal((await svc.claimForUser(user, 'signup', NOW)).status, 'applied');
    assert.equal(claim.mock.callCount(), 2);
    assert.equal(claim.mock.calls[1].arguments[0]._id, 'S2');
});

test('same user claiming twice at once -> unique index refuses the second, no grant', async (t) => {
    on(t);
    const user = mkUser(TRIAL);
    const dup = Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    const { uUpdate } = wire(t, user, { claimResults: [dup] });
    assert.equal(await svc.claimForUser(user, 'signup', NOW), null);
    assert.equal(uUpdate.mock.callCount(), 0);
});

test('account update fails -> claim released; signup hook swallows the error', async (t) => {
    on(t);
    const user = mkUser(TRIAL);
    const { shUpdate } = wire(t, user, { userUpdate: async () => { throw new Error('db down'); } });
    assert.equal(await svc.applyOnSignup(user), null, 'signup must never fail because of the offer');
    const release = shUpdate.mock.calls.find((c) => c.arguments[1]?.$set?.takePlus);
    assert.ok(release, 'claim must be released');
    assert.deepEqual(release.arguments[1].$set.takePlus, { userId: null });
});

test('cron: pending starts only once the previous plan is over', async (t) => {
    on(t);
    const uid = new mongoose.Types.ObjectId();
    t.mock.method(Shareholder, 'find', () => q([{ _id: 'S1', takePlus: { userId: uid, status: 'pending', days: 90 } }]));
    let sub = PAID;
    t.mock.method(User, 'findById', () => q({ _id: uid, subscription: sub }));
    const flip = t.mock.method(Shareholder, 'updateOne', async () => ({ modifiedCount: 1 }));
    const uUpdate = t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));

    assert.equal(await svc.applyPending(NOW), 0, 'still paying -> keep waiting');
    assert.equal(uUpdate.mock.callCount(), 0);

    sub = { plan: 'take_plus', status: 'active', currentPeriodEnd: new Date(Date.now() - DAY) }; // ended
    assert.equal(await svc.applyPending(NOW), 1);
    assert.deepEqual(flip.mock.calls[0].arguments[0], { _id: 'S1', 'takePlus.status': 'pending' }, 'flip guarded on pending');
    assert.equal(uUpdate.mock.calls[0].arguments[1].$set['subscription.grantSource'], 'shareholder_offer');
});

test('cron: another run already flipped it -> account not granted twice', async (t) => {
    on(t);
    const uid = new mongoose.Types.ObjectId();
    t.mock.method(Shareholder, 'find', () => q([{ _id: 'S1', takePlus: { userId: uid, status: 'pending', days: 90 } }]));
    t.mock.method(User, 'findById', () => q({ _id: uid, subscription: { plan: 'free', status: 'expired' } }));
    t.mock.method(Shareholder, 'updateOne', async () => ({ modifiedCount: 0 }));
    const uUpdate = t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
    assert.equal(await svc.applyPending(NOW), 0);
    assert.equal(uUpdate.mock.callCount(), 0);
});
