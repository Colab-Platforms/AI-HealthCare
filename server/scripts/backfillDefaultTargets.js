/**
 * Also used after a formula change (11 Dec: diabetic protein per kg, carbs 40%).
 *
 * Default calorie targets (1 Dec): a user who never chose a weight goal now
 * gets the calories to keep their current weight ("maintain", isDefault), so
 * every screen and insight shows one number instead of 2100 / 2000 / 1800 /
 * none. New writes do this by themselves; this fills profiles written before.
 *
 * Per HealthProfile whose stored targets differ from what the formula gives
 * now (usually: none stored yet): ProfileWriteService.recalculateTargets
 * (version bump, history "recalculate", goal copies + today's summary after
 * commit). Profiles without age / gender / height / weight stay without targets.
 *
 * Run from server/:
 *   node scripts/backfillDefaultTargets.js              # DRY RUN: lists who would get what, writes nothing
 *   node scripts/backfillDefaultTargets.js --apply
 *   node scripts/backfillDefaultTargets.js --user=<id>
 * Target DB: USE_STAGING_DB=true -> staging (name must end with "staging");
 * otherwise production, refused unless --prod. Idempotent. Output: ids only.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const PROD = args.includes('--prod');
const ONE = (args.find((a) => a.startsWith('--user=')) || '').slice(7) || null;
const useStaging = process.env.USE_STAGING_DB === 'true';
const refuse = (m) => { console.error(`Refusing to run: ${m}`); process.exit(1); };
if (!useStaging && !PROD) refuse('this targets PRODUCTION (USE_STAGING_DB is not true). Pass --prod if you mean it.');
if (ONE && !mongoose.isValidObjectId(ONE)) refuse('--user must be a valid user id.');

(async () => {
    await require('../config/db')();
    const dbName = mongoose.connection.name;
    if (useStaging && !/staging$/i.test(dbName)) refuse(`connected database "${dbName}" is not a staging database.`);
    console.log(`\nDB: ${dbName} [${useStaging ? 'STAGING' : 'PRODUCTION'}]  MODE: ${APPLY ? 'APPLY' : 'DRY RUN (writes nothing)'}\n`);

    const HealthProfile = require('../modules/health-profile/models/HealthProfile');
    const { computeTargets, sameTargets } = require('../modules/health-profile/services/goalTargets');
    const write = require('../modules/health-profile/services/profileWriteService');
    const filter = ONE ? { user: new mongoose.Types.ObjectId(ONE) } : {};
    const counts = { would_set: 0, set: 0, already_right: 0, incomplete_profile: 0, failed: 0 };
    for await (const p of HealthProfile.find(filter).lean().cursor()) {
        const next = computeTargets(p);
        if (!next) { counts.incomplete_profile++; continue; }
        if (sameTargets(p.targets, next)) { counts.already_right++; continue; }
        // Macros too: the 11 Dec diabetic formula change keeps calories and moves protein / carbs.
        const was = p.targets || {};
        const line = `${p.user}  ${was.calories ?? '-'} -> ${next.calories} kcal, protein ${was.protein ?? '-'} -> ${next.protein} g, carbs ${was.carbs ?? '-'} -> ${next.carbs} g, fats ${was.fats ?? '-'} -> ${next.fats} g (${next.goalType}${next.isDefault ? ', default' : ''})`;
        if (!APPLY) { counts.would_set++; console.log(`would set  ${line}`); continue; }
        try {
            await write.recalculateTargets(String(p.user));
            counts.set++;
            console.log(`set        ${line}`);
        } catch (err) {
            counts.failed++;
            console.log(`FAILED     ${p.user}: ${err.message}`);
        }
    }
    console.log('\nSummary:', JSON.stringify(counts));
    if (!APPLY) console.log('Dry run only. Re-run with --apply to write.');
    await mongoose.disconnect();
    process.exit(counts.failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
