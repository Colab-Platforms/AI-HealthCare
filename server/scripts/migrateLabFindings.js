/**
 * HealthProfile.labFindings for existing users (3 Dec): out-of-range markers
 * from each user's OWN completed reports, the same rebuild an upload runs
 * (modules/health-profile/services/labFindings.js). Old reports without an
 * owner count as the user's own.
 *
 * Only users who have a HealthProfile AND at least one completed report.
 * Users without a HealthProfile are skipped (listed as no_profile); they get
 * findings on their next upload. Written through ProfileWriteService.setLabFindings
 * (source "migration", history kept); no write when nothing changed, so it is
 * safe to re-run.
 *
 * Run from server/:
 *   node scripts/migrateLabFindings.js                  # DRY RUN: what would be stored, writes nothing
 *   node scripts/migrateLabFindings.js --apply          # write
 *   node scripts/migrateLabFindings.js --user=<userId>  # one user
 *   node scripts/migrateLabFindings.js --limit=50
 *
 * Target DB: USE_STAGING_DB=true -> staging (db name must end with "staging");
 * otherwise production, refused unless --prod is passed.
 * Output has user ids and marker counts only, never names, emails or values.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const mongoose = require('mongoose');

async function migrateUser(userId, { apply = false } = {}) {
    const HealthProfile = require('../modules/health-profile/models/HealthProfile');
    const HealthReport = require('../models/HealthReport');
    const { buildLabFindings, sameFindings } = require('../modules/health-profile/services/labFindings');
    const { OWN_REPORT_FILTER } = require('../modules/health-profile/services/reportOwnership');

    const id = new mongoose.Types.ObjectId(String(userId));
    const profile = await HealthProfile.findOne({ user: id }).select('labFindings').lean();
    if (!profile) return { userId: String(id), action: 'no_profile', markers: 0 };

    const reports = await HealthReport.find({ user: id, status: 'completed', ...OWN_REPORT_FILTER })
        .sort({ reportDate: -1, createdAt: -1 }).limit(40)
        .select('reportDate createdAt aiAnalysis.metrics valueChecks').lean();
    const next = buildLabFindings(reports);
    const trends = next.items.reduce((acc, i) => ({ ...acc, [i.trend]: (acc[i.trend] || 0) + 1 }), {});

    if (sameFindings(profile.labFindings, next)) return { userId: String(id), action: 'unchanged', markers: next.items.length, trends };
    if (!apply) return { userId: String(id), action: 'would_write', markers: next.items.length, trends };
    try {
        await require('../modules/health-profile/services/profileWriteService').setLabFindings(String(id), next, { source: 'migration' });
        return { userId: String(id), action: 'written', markers: next.items.length, trends };
    } catch (err) {
        return { userId: String(id), action: 'failed', markers: 0, note: err.message };
    }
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
        await require('../config/db')();
        const dbName = mongoose.connection.name;
        if (useStaging && !/staging$/i.test(dbName)) refuse(`connected database "${dbName}" is not a staging database.`);
        console.log(`\nDB: ${mongoose.connection.host} / ${dbName} [${useStaging ? 'STAGING' : 'PRODUCTION'}]`);
        console.log(`MODE: ${APPLY ? 'APPLY' : 'DRY RUN (writes nothing)'}\n`);

        const HealthReport = require('../models/HealthReport');
        let users = ONE_USER ? [new mongoose.Types.ObjectId(ONE_USER)] : await HealthReport.distinct('user', { status: 'completed' });
        if (LIMIT) users = users.slice(0, LIMIT);

        const counts = {};
        let markers = 0;
        for (const user of users) {
            let r;
            try {
                r = await migrateUser(user, { apply: APPLY });
            } catch (err) {
                r = { userId: String(user), action: 'error', markers: 0, note: err.message };
            }
            counts[r.action] = (counts[r.action] || 0) + 1;
            markers += r.markers || 0;
            console.log(`${r.userId}  ${r.action.padEnd(12)} markers=${r.markers}${r.trends ? ` ${JSON.stringify(r.trends)}` : ''}${r.note ? `  note: ${r.note}` : ''}`);
        }

        console.log(`\nUsers with reports: ${users.length}  Summary: ${JSON.stringify(counts)}  Out-of-range markers: ${markers}`);
        if (!APPLY) console.log('\nDry run only. Re-run with --apply to write.');
        await mongoose.disconnect();
        process.exit(counts.error || counts.failed ? 1 : 0);
    })().catch((err) => { console.error(err); process.exit(1); });
}
