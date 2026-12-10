/**
 * Creates a dummy user with a realistic, fully filled profile — the same
 * records a real email signup makes: User (verified, consented, active
 * subscription), HealthProfile, active HealthGoal and NotificationPreference.
 *
 * Run from server/:
 *   node scripts/createDummyUser.js                       # create (prints login)
 *   node scripts/createDummyUser.js --reset               # re-apply profile + password
 *   node scripts/createDummyUser.js --delete              # remove the user and its records
 *   --email=<address>       default dummy.user@example.com
 *   --password=<password>   default Dummy@1234
 *   --plan=<plan>           free | free_trial | take_plus (default take_plus, 90 days)
 *   --allow-prod            required when the connected DB is not a *staging DB
 *
 * The DB is chosen exactly as the server chooses it (config/db.js):
 * USE_STAGING_DB=true -> MONGODB_URI_STAGING, otherwise MONGODB_URI.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const mongoose = require('mongoose');

const args = process.argv.slice(2);
const has = (f) => args.includes(`--${f}`);
const opt = (name, def) => {
    const a = args.find((x) => x.startsWith(`--${name}=`));
    return a ? a.slice(name.length + 3).trim() : def;
};

const EMAIL = opt('email', 'dummy.user@example.com').toLowerCase();
const PASSWORD = opt('password', 'Dummy@1234');
const PLAN = opt('plan', 'take_plus');
const PLANS = ['free', 'free_trial', 'take_plus'];

if (!PLANS.includes(PLAN)) {
    console.error(`Unknown --plan "${PLAN}". Use one of: ${PLANS.join(', ')}.`);
    process.exit(1);
}
if (PASSWORD.length < 6) {
    console.error('Password must be at least 6 characters.');
    process.exit(1);
}

// 32-year-old desk worker in Pune: mildly overweight, borderline vitamin D,
// wants to lose ~6 kg and sleep better. Enough data that every screen has
// something to show, nothing extreme enough to trigger critical-value flows.
const DOB = new Date(Date.UTC(1994, 2, 14)); // 14 Mar 1994
const age = Math.floor((Date.now() - DOB.getTime()) / (365.25 * 86400000));

const PROFILE = {
    age,
    gender: 'male',
    dateOfBirth: DOB,
    height: 175,
    weight: 80,
    bloodGroup: 'B+',
    dietaryPreference: 'eggetarian',
    activityLevel: 'lightly_active',
    profession: 'desk_job',
    isDiabetic: 'no',
    allergies: ['Peanuts'],
    chronicConditions: [],
    goals: ['Weight Management', 'Better Sleep', 'Improve Energy'],
    healthConditions: ['Vitamin Deficiency'],
    medicalHistory: {
        conditions: ['Vitamin D deficiency'],
        surgeries: ['Appendectomy (2012)'],
        familyHistory: ['Type 2 diabetes (father)', 'Hypertension (mother)'],
        currentMedications: ['Vitamin D3 60,000 IU weekly'],
    },
    lifestyle: {
        smoker: false,
        alcohol: true,
        alcoholFrequency: 'occasional',
        sleepHours: 6.5,
        stressLevel: 'moderate',
        waterGlassSizeMl: 250,
        waterGoalMl: 2500,
        stepGoal: 8000,
        sleepGoalHours: 7.5,
    },
    dietPreferences: {
        cuisinePreference: 'North Indian',
        mealsPerDay: '3 meals + 2 snacks',
        restrictions: ['No peanuts'],
    },
    fitnessProfile: {
        exercisePreference: ['Walking', 'Gym', 'Yoga'],
        primaryGoal: 'Lose fat',
        timeframe: '3 months',
        biggestChallenge: 'Consistency after long work days',
    },
    hasSeenMobileTour: true,
};

const FOOD_PREFERENCES = {
    region: 'west',
    country: 'India',
    state: 'Maharashtra',
    city: 'Pune',
    preferredFoods: ['Poha', 'Dal', 'Paneer', 'Eggs', 'Brown rice', 'Fruits'],
    foodsToAvoid: ['Peanuts', 'Deep fried snacks'],
    dietaryRestrictions: ['Peanut allergy'],
    dietaryDo: ['High protein breakfast'],
    dietaryDont: ['Sugary drinks'],
    mealPreferences: {
        breakfast: ['Poha', 'Egg bhurji with toast', 'Oats'],
        lunch: ['Dal, roti and sabzi', 'Rajma chawal'],
        snacks: ['Sprouts chaat', 'Greek yogurt', 'Fruit'],
        dinner: ['Paneer tikka with salad', 'Khichdi'],
    },
    lastUpdated: new Date(),
};

// Onboarding goal input (not stored on User): becomes the HealthGoal.
const GOAL_INPUT = { goal: 'weight_loss', targetWeight: 74, weeklyGoal: 0.5 };

function subscriptionFor(plan) {
    const now = new Date();
    if (plan === 'free') return { plan: 'free', status: 'active', startDate: now };
    const days = plan === 'free_trial' ? 14 : 90;
    const end = new Date(now.getTime() + days * 86400000);
    return {
        plan,
        status: 'active',
        billingCycle: 'quarterly',
        startDate: now,
        endDate: end,
        currentPeriodEnd: end,
        autoRenew: false,
    };
}

async function main() {
    const connectDB = require('../config/db');
    await connectDB();
    const dbName = mongoose.connection.name;
    console.log(`\nDB: ${mongoose.connection.host} / ${dbName}\n`);

    if (!/staging$/i.test(dbName) && !has('allow-prod')) {
        console.error(`"${dbName}" is not a staging database. Re-run with --allow-prod if you really want the dummy user there.`);
        process.exitCode = 1;
        return;
    }

    const User = require('../models/User');
    const HealthGoal = require('../models/HealthGoal');
    const NotificationPreference = require('../models/NotificationPreference');
    const HealthProfile = require('../modules/health-profile/models/HealthProfile');
    const ProfileHistory = require('../modules/health-profile/models/ProfileHistory');

    const existing = await User.findOne({ email: EMAIL });

    const removeRelated = (uid) => Promise.all([
        HealthGoal.deleteMany({ userId: uid }),
        HealthProfile.deleteMany({ user: uid }),
        ProfileHistory.deleteMany({ user: uid }),
    ]);

    if (has('delete')) {
        if (!existing) return console.log(`No user ${EMAIL}. Nothing to delete.`);
        await removeRelated(existing._id);
        await NotificationPreference.deleteMany({ userId: existing._id });
        await User.deleteOne({ _id: existing._id });
        return console.log(`Deleted ${EMAIL} and its profile, goal and notification preferences.`);
    }

    if (existing && !has('reset')) {
        console.log(`${EMAIL} already exists (id ${existing._id}).`);
        console.log('Run with --reset to re-apply the profile and password, or --delete to remove it.');
        return;
    }

    const fields = {
        name: 'Arjun Mehta',
        phone: '+919800000001',
        role: 'user',
        isActive: true,
        isEmailVerified: true,
        authProvider: 'local',
        privacyPolicyAccepted: true,
        consent: { given: true, version: '1.0', givenAt: new Date(), withdrawn: false, withdrawnAt: null },
        profile: PROFILE,
        foodPreferences: FOOD_PREFERENCES,
        subscription: subscriptionFor(PLAN),
        healthMetrics: { bmi: +(PROFILE.weight / (PROFILE.height / 100) ** 2).toFixed(1) },
    };

    let user;
    if (existing) {
        existing.set(fields);
        existing.password = PASSWORD; // hashed by the User pre-save hook
        await existing.save();
        await removeRelated(existing._id);
        user = existing;
        console.log('Existing user reset: profile and password re-applied.');
    } else {
        user = await User.create({ ...fields, email: EMAIL, password: PASSWORD });
        console.log('User created.');
    }

    // Same follow-up records the register endpoint creates.
    const profileSync = require('../modules/health-profile/services/profileSync');
    const profileOk = await profileSync.onSignup(user._id, {
        ...user.toObject(),
        nutritionGoal: { targetWeight: GOAL_INPUT.targetWeight },
    });

    const goal = await require('../services/healthGoalService')
        .syncGoal(user._id, { profile: user.profile, input: GOAL_INPUT, create: true });

    await NotificationPreference.findOneAndUpdate(
        { userId: user._id },
        { $setOnInsert: { userId: user._id } },
        { upsert: true },
    );

    console.log('\n──────────── DUMMY USER LOGIN ────────────');
    console.log(`  name:      ${user.name} (${PROFILE.age}, ${PROFILE.gender}, ${FOOD_PREFERENCES.city})`);
    console.log(`  email:     ${EMAIL}`);
    console.log(`  password:  ${PASSWORD}`);
    console.log(`  user id:   ${user._id}`);
    console.log(`  plan:      ${user.subscription.plan}${user.subscription.currentPeriodEnd ? ` until ${user.subscription.currentPeriodEnd.toISOString().slice(0, 10)}` : ''}`);
    console.log(`  profile:   HealthProfile ${profileOk ? 'created' : 'not created (feature off or already existed)'}`);
    console.log(`  goal:      ${goal ? `${goal.goalType} -> ${goal.targetWeight} kg, ${goal.dailyCalorieTarget} kcal/day` : 'not created'}`);
    console.log('──────────────────────────────────────────\n');
}

main()
    .catch((err) => {
        console.error('\nFailed:', err.message);
        process.exitCode = 1;
    })
    .finally(async () => {
        await mongoose.disconnect().catch(() => {});
        process.exit(process.exitCode || 0);
    });
