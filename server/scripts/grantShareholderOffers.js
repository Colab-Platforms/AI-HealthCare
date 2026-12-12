/**
 * Give the shareholder offer to people who were ALREADY app users before the
 * shareholder list was imported (new signups get it automatically).
 *
 *     node scripts/grantShareholderOffers.js --db=staging --dry-run
 *     node scripts/grantShareholderOffers.js --db=staging
 *     node scripts/grantShareholderOffers.js --db=production
 *
 * Same rules as signup (shareholderOfferService.claimForUser): verified email /
 * phone only, one shareholder -> one user, paid / Shopify-offer users -> pending.
 * Idempotent: users who already claimed are skipped. Needs
 * SHAREHOLDER_OFFER_ENABLED=true and the production OFFER_MATCH_SECRET.
 */
const path = require('path');
const dotenv = require('dotenv');
const dns = require('dns');
const mongoose = require('mongoose');

dotenv.config();
dotenv.config({ path: path.join(__dirname, '..', '.env') });

if (!process.env.RENDER && !process.env.VERCEL && !process.env.RAILWAY_ENVIRONMENT_ID && process.env.FORCE_PUBLIC_DNS !== 'false') {
    dns.setServers(['8.8.8.8', '1.1.1.1']);
}

(async () => {
    const args = Object.fromEntries(process.argv.slice(2).map((a) => {
        const s = a.replace(/^--/, '');
        const i = s.indexOf('=');
        return i === -1 ? [s, true] : [s.slice(0, i), s.slice(i + 1)];
    }));
    const db = args.db;
    const dryRun = Boolean(args['dry-run']);
    if (db !== 'staging' && db !== 'production') {
        console.error('Pass --db=staging or --db=production (no default, on purpose)');
        process.exit(1);
    }

    const svc = require('../services/shareholderOfferService');
    const cfg = svc._internal.getConfig();
    if (!cfg.secret) { console.error('OFFER_MATCH_SECRET is not set'); process.exit(1); }
    if (!dryRun && !cfg.enabled) { console.error('SHAREHOLDER_OFFER_ENABLED is not true — nothing would be granted'); process.exit(1); }

    const uri = db === 'production' ? process.env.MONGODB_URI : process.env.MONGODB_URI_STAGING;
    if (!uri) { console.error(`Missing ${db === 'production' ? 'MONGODB_URI' : 'MONGODB_URI_STAGING'} in .env`); process.exit(1); }
    mongoose.set('autoIndex', false);
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 30000, family: 4 });
    console.log(`Connected to [${db.toUpperCase()}] ${mongoose.connection.host}/${mongoose.connection.name}`);
    console.log(dryRun ? 'MODE: DRY RUN (nothing is written)\n' : 'MODE: APPLY\n');

    const User = require('../models/User');
    const Shareholder = require('../models/Shareholder');
    await Shareholder.createIndexes(); // takePlus.userId unique index must exist before claiming

    const counts = { checked: 0, matched: 0, alreadyMember: 0, applied: 0, pending: 0, notGranted: 0, errors: 0 };
    const cursor = User.find({ $or: [{ isEmailVerified: true }, { isPhoneVerified: true }] })
        .select('email isEmailVerified phone isPhoneVerified subscription').lean().cursor();

    for await (const user of cursor) {
        counts.checked++;
        const or = svc._internal.verifiedHashes(user, cfg.secret);
        if (!or.length) continue;
        if (!(await Shareholder.exists({ $or: or }))) continue;
        counts.matched++;
        if (await svc.isShareholderMember(user._id)) { counts.alreadyMember++; continue; }
        if (dryRun) {
            counts[svc._internal.mustWait(user.subscription, new Date()) ? 'pending' : 'applied']++;
            continue;
        }
        try {
            const r = await svc.claimForUser(user, 'script');
            if (r) counts[r.status]++;
            else counts.notGranted++; // e.g. every matching shareholder already claimed by someone else
        } catch (err) {
            counts.errors++;
            console.error(`  user ${user._id}: ${err.message}`);
        }
        if (counts.checked % 1000 === 0) console.log(`  checked ${counts.checked} users...`);
    }

    console.table({
        'Users checked (verified email/phone)': counts.checked,
        'Matched a shareholder': counts.matched,
        'Already had the offer': counts.alreadyMember,
        [dryRun ? 'Would get Take+ now' : 'Got Take+ now']: counts.applied,
        [dryRun ? 'Would wait (paid / Shopify plan running)' : 'Waiting (paid / Shopify plan running)']: counts.pending,
        'Not granted (shareholder already claimed)': counts.notGranted,
        Errors: counts.errors,
    });
})()
    .catch((err) => { console.error('\nFailed:', err.message); process.exitCode = 1; })
    // Requiring the services opens Redis too; exit explicitly so the script never hangs.
    .finally(async () => { await mongoose.disconnect().catch(() => {}); process.exit(process.exitCode || 0); });
