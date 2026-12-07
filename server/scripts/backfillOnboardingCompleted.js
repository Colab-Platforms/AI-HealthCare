// One-off: sets isOnboardingCompleted = true for existing users who already
// filled the onboarding profile, so the new flag doesn't send them back into
// onboarding. Phone verification is not considered (not part of onboarding).
//
// "Filled profile" = an age or date of birth, in either place it can live:
//   - User.profile.age / profile.dateOfBirth   (older accounts)
//   - HealthProfile.basic.age / basic.dateOfBirth  (current source)
// This is the same signal the web app used before this flag existed
// (Register.jsx: no profile.age -> profile setup).
//
// Only ever sets false/missing -> true. Never sets anything to false.
//
// Dry run (counts only):  node scripts/backfillOnboardingCompleted.js
// Apply:                  node scripts/backfillOnboardingCompleted.js --apply
// Every user, profile or not: add --all
// Staging DB:             USE_STAGING_DB=true node scripts/backfillOnboardingCompleted.js
require('dotenv').config();
const dns = require('dns');
const mongoose = require('mongoose');

// Same as scripts/syncIndexes.js: some Windows/local DNS resolvers refuse
// MongoDB Atlas SRV lookups (querySrv ECONNREFUSED) even when public DNS works.
if (!process.env.RENDER && !process.env.VERCEL && !process.env.RAILWAY_ENVIRONMENT_ID && process.env.FORCE_PUBLIC_DNS !== 'false') {
  dns.setServers(['8.8.8.8', '1.1.1.1']);
}

const APPLY = process.argv.includes('--apply');
// --all: mark EVERY user completed, profile or not (users without a profile
// then skip onboarding too).
const ALL = process.argv.includes('--all');
const useStaging = process.env.USE_STAGING_DB === 'true';
const uri = useStaging ? process.env.MONGODB_URI_STAGING : process.env.MONGODB_URI;

const present = { $exists: true, $ne: null };

(async () => {
  if (!uri) {
    console.error(`Missing ${useStaging ? 'MONGODB_URI_STAGING' : 'MONGODB_URI'} in .env`);
    process.exit(1);
  }

  await mongoose.connect(uri);
  const { host, name } = mongoose.connection;
  console.log(`Connected: ${host} / ${name}  [${useStaging ? 'STAGING' : 'PRODUCTION (MONGODB_URI)'}]`);
  console.log(APPLY ? 'Mode: APPLY\n' : 'Mode: DRY RUN (no changes)\n');

  // Collection names from the models, not hardcoded (HealthProfile's is 'health_profiles').
  const db = mongoose.connection.db;
  const users = db.collection(require('../models/User').collection.collectionName);
  const healthProfiles = db.collection(
    require('../modules/health-profile/models/HealthProfile').collection.collectionName
  );

  // Users whose HealthProfile has an age or DOB.
  const fromHealthProfile = await healthProfiles.distinct('user', {
    $or: [{ 'basic.age': present }, { 'basic.dateOfBirth': present }],
  });

  const filter = ALL
    ? { isOnboardingCompleted: { $ne: true } }
    : {
      isOnboardingCompleted: { $ne: true },
      $or: [
        { 'profile.age': present },
        { 'profile.dateOfBirth': present },
        { _id: { $in: fromHealthProfile } },
      ],
    };
  if (ALL) console.log('Scope: ALL users (--all), filled profile or not\n');

  const [total, alreadyDone, toMark] = await Promise.all([
    users.countDocuments({}),
    users.countDocuments({ isOnboardingCompleted: true }),
    users.countDocuments(filter),
  ]);

  console.log(`Users total:                         ${total}`);
  console.log(`Already isOnboardingCompleted=true:  ${alreadyDone}`);
  console.log(`HealthProfiles with age/DOB:         ${fromHealthProfile.length}`);
  console.log(`To mark completed${ALL ? ' (all):            ' : ' (filled profile):  '}${toMark}`);
  console.log(`Will stay false (no profile yet):    ${total - alreadyDone - toMark}`);

  if (!APPLY) {
    console.log('\nDry run only. Re-run with --apply to update.');
  } else {
    const { modifiedCount } = await users.updateMany(filter, { $set: { isOnboardingCompleted: true } });
    console.log(`\nUpdated: ${modifiedCount} users -> isOnboardingCompleted = true`);
  }

  await mongoose.disconnect();
  process.exit(0);
})().catch(async (err) => {
  console.error('Backfill failed:', err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
