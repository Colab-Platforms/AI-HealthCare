/**
 * Supplements against the CURRENT HealthProfile (2 Dec): the whole routine is
 * re-checked on read (a medicine added after the supplement), and two products
 * with the same upper-limit nutrient are flagged. Amish: fish oil + a
 * multivitamin + Vitamin D3, then warfarin added to his profile.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { checkStack, supplementFacts, nutrientsOf } = require('../modules/health-profile/services/activityGuard/supplementRules');
const { createActivityGuard } = require('../modules/health-profile/services/activityGuard/guardService');

const list = (items) => ({ state: 'present', items });
const routine = [
    { id: 's1', name: 'Fish Oil' },
    { id: 's2', name: 'Multivitamin' },
    { id: 's3', name: 'Vitamin D3 60K' },
];

test('no medicine yet: only the doubled Vitamin D is flagged', () => {
    const alerts = checkStack(routine, supplementFacts({ basic: { age: 30 } }));
    assert.deepEqual(alerts.map((a) => a.code), ['sup_double_vitamin_d@s2+s3']);
    assert.match(alerts[0].text.english, /Vitamin D is in 2 of your supplements \(Multivitamin and Vitamin D3 60K\)/);
});

test('warfarin added to the profile later: fish oil is now flagged on the next read', () => {
    const hp = { basic: { age: 30 }, medications: list([{ name: 'Warfarin 5mg', active: true }]) };
    const alerts = checkStack(routine, supplementFacts(hp));
    const bleed = alerts.find((a) => a.code === 'sup_bleeding@s1');
    assert.ok(bleed, JSON.stringify(alerts.map((a) => a.code)));
    assert.match(bleed.text.english, /^Fish Oil: /);
    // medicine stopped: gone again
    const stopped = { basic: { age: 30 }, medications: list([{ name: 'Warfarin 5mg', active: false }]) };
    assert.ok(!checkStack(routine, supplementFacts(stopped)).some((a) => a.code.startsWith('sup_bleeding')));
});

test('nutrients: a multivitamin counts for each; unrelated products do not double', () => {
    assert.ok(nutrientsOf('Supradyn Daily').has('iron'));
    assert.ok(nutrientsOf('Ferrous sulphate 200mg').has('iron'));
    assert.deepEqual([...nutrientsOf('Whey Protein')], []);
    assert.deepEqual(checkStack([{ id: 'a', name: 'Whey Protein' }, { id: 'b', name: 'Creatine' }], supplementFacts({})), []);
    assert.ok(checkStack([{ id: 'a', name: 'Iron Folic Acid' }, { id: 'b', name: 'Zincovit' }], supplementFacts({})).some((a) => a.code.startsWith('sup_double_iron')));
});

test('guard: the stack alert opens the coach once, then not again (cooldown Infinity per code)', async () => {
    const hp = { basic: { age: 30 }, medications: list([{ name: 'Warfarin', active: true }]) };
    const log = [];
    const deps = {
        loadProfile: async () => hp,
        loadSymptoms: async () => [],
        loadState: async () => ({ alertLog: log }),
        coachAvailable: async () => true,
        claim: async (_u, { entries }) => { log.push(...entries); return true; },
    };
    const guard = createActivityGuard(deps, { now: () => new Date('2026-12-03T06:00:00Z') });
    const user = { _id: 'u1', name: 'Amish Kumar' };
    const first = await guard.checkSupplementStack(user, { supplements: routine });
    assert.ok(first.alerts.some((a) => a.code === 'sup_bleeding@s1'));
    assert.ok(first.coach && first.coach.open);
    const second = await guard.checkSupplementStack(user, { supplements: routine });
    assert.ok(second.alerts.length > 0); // still listed on the screen
    assert.equal(second.coach, null); // but the coach does not nag again
});
