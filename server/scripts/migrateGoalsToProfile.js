/**
 * Goals into HealthProfile (30 Nov): copy every user's goal from the old
 * stores into HealthProfile.goals, the only place a goal is written from now on.
 *
 * Per user with a HealthProfile (modules/health-profile/services/goalMigration.js):
 *   active HealthGoal   -> weightDirection, fitnessFocus (muscle_gain), targetWeightKg,
 *                          targetDate, paceKgPerWeek, calorieTargetManual; activity
 *                          into lifestyle when the profile has none
 *   active FitnessGoal  -> weeklyActiveMinutes / weeklyWorkoutCalories / weeklyDistanceKm
 *   User.profile.lifestyle (stored app settings) -> stepsPerDay, sleepHoursPerNight, waterMlPerDay
 *   HealthProfile fitness.primaryGoal (free text) -> fitnessFocus
 * A value already in HealthProfile is never replaced. Written through
 * ProfileWriteService (source "migration", history kept, targets calculated in
 * the same write). The old stores are NOT changed or removed here.
 *
 * Check per user: the calories HealthProfile now calculates vs the active
 * HealthGoal's. A difference is listed with its cause (activity, age, weight,
 * diabetes) so it can be reviewed before readers move to HealthProfile.
 *
 * Run from server/:
 *   node scripts/migrateGoalsToProfile.js                  # DRY RUN: what would be copied, writes nothing
 *   node scripts/migrateGoalsToProfile.js --apply          # write
 *   node scripts/migrateGoalsToProfile.js --user=<userId>  # one user
 *   node scripts/migrateGoalsToProfile.js --limit=50
 *
 * Target DB: USE_STAGING_DB=true -> staging (db name must end with "staging");
 * otherwise production, refused unless --prod is passed. Idempotent: safe to re-run.
 * Output has user ids only, never names or emails.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const mongoose = require('mongoose');

// One user: plan, optionally write, and compare calories. Used by this script
// and by scripts/goalsStagingE2E.js.
async function migrateUser(userId, { apply = false } = {}) {
    const HealthProfile = require('../modules/health-profile/models/HealthProfile');
    const HealthGoal = require('../models/HealthGoal');
    const FitnessGoal = require('../models/FitnessGoal');
    const User = require('../models/User');
    const { planGoalMigration } = require('../modules/health-profile/services/goalMigration');
    const { computeTargets } = require('../modules/health-profile/services/goalTargets');
    const { ageFrom, isDiabetic } = require('../modules/health-profile/services/profileFacts');

    const id = new mongoose.Types.ObjectId(String(userId));
    const [profile, healthGoal, fitnessGoal, rawUser] = await Promise.all([
        HealthProfile.findOne({ user: id }).lean(),
        HealthGoal.findOne({ userId: id, isActive: true }).sort({ createdAt: -1 }).lean(),
        FitnessGoal.findOne({ userId: id, isActive: true }).sort({ createdAt: -1 }).lean(),
        // raw: the stored app settings, not the HealthProfile overlay
        User.collection.findOne({ _id: id }, { projection: { 'profile.lifestyle': 1 } }),
    ]);
    if (!profile) return { userId: String(id), action: 'no_profile' };

    const plan = planGoalMigration({ profile, healthGoal, fitnessGoal, lifestyle: rawUser?.profile?.lifestyle });
    const copy = Object.keys(plan.goals).length || Object.keys(plan.lifestyle).length;
    const merged = {
        ...profile,
        goals: { ...(profile.goals || {}), ...plan.goals },
        lifestyle: { ...(profile.lifestyle || {}), ...plan.lifestyle },
    };

    let after = computeTargets(merged)?.calories ?? null;
    let action = copy ? 'copied' : 'nothing_to_copy';
    if (apply && copy) {
        const write = require('../modules/health-profile/services/profileWriteService');
        const sections = { goals: plan.goals };
        if (Object.keys(plan.lifestyle).length) sections.lifestyle = plan.lifestyle;
        try {
            const res = await write.updateSections(String(id), sections, { source: 'migration', acknowledgeUnsafe: true });
            after = res.profile?.targets?.calories ?? null;
        } catch (err) {
            action = 'failed';
            plan.notes.push(`write failed: ${err.message}`);
        }
    }

    // Calories: HealthProfile (new) vs the active HealthGoal (what the app shows today).
    const before = healthGoal?.dailyCalorieTarget ?? null;
    const causes = [];
    if (healthGoal && before !== after) {
        const age = ageFrom(merged.basic);
        if (healthGoal.age !== age) causes.push(`age ${healthGoal.age}->${age}`);
        if (healthGoal.currentWeight !== merged.body?.weightKg) causes.push(`weight ${healthGoal.currentWeight}->${merged.body?.weightKg}`);
        if (healthGoal.height !== merged.body?.heightCm) causes.push(`height ${healthGoal.height}->${merged.body?.heightCm}`);
        if (healthGoal.activityLevel !== merged.lifestyle?.activityLevel) causes.push(`activity ${healthGoal.activityLevel}->${merged.lifestyle?.activityLevel}`);
        if (Boolean(healthGoal.isDiabetic) !== isDiabetic(merged)) causes.push(`diabetic ${Boolean(healthGoal.isDiabetic)}->${isDiabetic(merged)}`);
        if (after == null) causes.push('profile incomplete (no age / gender / height / weight)');
    }

    return {
        userId: String(id),
        action,
        copied: Object.keys(plan.goals).concat(Object.keys(plan.lifestyle).map((k) => `lifestyle.${k}`)),
        kcal: { goal: before, profile: after, same: before === after },
        causes,
        notes: plan.notes,
    };
}

module.exports = { migrateUser };

if (require.main === module) {
    const args = process.argv.slice(2);
    const flag = (name) => args.includes(`--${name}`);
    const value = (name) => {
        const a = args.find((x) => x.startsWith(`--${name}=`));
        return a ? a.slice(name.length + 3) : undefined;
    };
    const APPLY = flag('apply');
    const PROD = flag('prod');
    const LIMIT = value('limit') ? Number(value('limit')) : 0;
    const ONE_USER = value('user');
    const useStaging = process.env.USE_STAGING_DB === 'true';
    const refuse = (msg) => { console.error(`Refusing to run: ${msg}`); process.exit(1); };

    if (!useStaging && !PROD) refuse('this targets PRODUCTION (USE_STAGING_DB is not true). Pass --prod if you mean it.');
    if (LIMIT && (!Number.isInteger(LIMIT) || LIMIT < 1)) refuse('--limit must be a positive integer.');
    if (ONE_USER && !mongoose.isValidObjectId(ONE_USER)) refuse('--user must be a valid user id.');

    (async () => {
        const connectDB = require('../config/db');
        await connectDB();
        const dbName = mongoose.connection.name;
        if (useStaging && !/staging$/i.test(dbName)) refuse(`connected database "${dbName}" is not a staging database.`);
        console.log(`\nDB: ${mongoose.connection.host} / ${dbName} [${useStaging ? 'STAGING' : 'PRODUCTION'}]`);
        console.log(`MODE: ${APPLY ? 'APPLY' : 'DRY RUN (writes nothing)'}\n`);

        const HealthProfile = require('../modules/health-profile/models/HealthProfile');
        const filter = ONE_USER ? { user: new mongoose.Types.ObjectId(ONE_USER) } : {};
        let query = HealthProfile.find(filter).select('user').lean();
        if (LIMIT) query = query.limit(LIMIT);
        const cursor = query.cursor();

        const counts = {};
        let kcalSame = 0;
        const diffs = [];
        for await (const { user } of cursor) {
            let r;
            try {
                r = await migrateUser(user, { apply: APPLY });
            } catch (err) {
                r = { userId: String(user), action: 'error', notes: [err.message], kcal: {}, causes: [] };
            }
            counts[r.action] = (counts[r.action] || 0) + 1;
            if (r.kcal?.goal != null) {
                if (r.kcal.same) kcalSame++;
                else diffs.push(r);
            }
            const line = `${r.userId}  ${r.action.padEnd(16)} copy=[${(r.copied || []).join(',')}]  kcal goal=${r.kcal?.goal ?? '-'} profile=${r.kcal?.profile ?? '-'}`;
            console.log(line + (r.causes?.length ? `  (${r.causes.join('; ')})` : '') + (r.notes?.length ? `  notes: ${r.notes.join(' | ')}` : ''));
        }

        console.log('\nSummary:', JSON.stringify(counts));
        console.log(`Calories, users with a HealthGoal: same ${kcalSame}, different ${diffs.length}`);
        for (const d of diffs) console.log(`  ${d.userId}: ${d.kcal.goal} -> ${d.kcal.profile}  ${d.causes.join('; ') || 'cause not found'}`);
        if (!APPLY) console.log('\nDry run only. Re-run with --apply to write.');
        await mongoose.disconnect();
        process.exit(counts.error || counts.failed ? 1 : 0);
    })().catch((err) => { console.error(err); process.exit(1); });
}
