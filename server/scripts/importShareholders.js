/**
 * Import the registrar's shareholder list into Shareholder + ShareholderMail.
 *
 *     node scripts/importShareholders.js --file="C:/path/list.xlsx" --db=staging --dry-run
 *     node scripts/importShareholders.js --file="C:/path/list.xlsx" --db=staging
 *     node scripts/importShareholders.js --file="C:/path/list.xlsx" --db=production
 *
 * - Rows are merged by PAN (one person = one Shareholder). PAN, folio, shares are
 *   never stored; emails/phones go into Shareholder only as HMAC hashes.
 * - One ShareholderMail per unique email (what the announcement is sent to).
 * - Idempotent: upserts only add new people / emails / phones. Send status,
 *   unsubscribes and (later) offer claims are never overwritten, so re-running
 *   with an updated list is safe.
 * - --dry-run reads the file and prints the counts; nothing is written.
 * - Rejected rows (no valid email or phone) are written next to the input file,
 *   NOT into the repo, because they contain personal data.
 *
 * OFFER_MATCH_SECRET must be the SAME value the target server runs with
 * (staging and production may differ), or signups will not match.
 */
const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');
const dns = require('dns');
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');

dotenv.config();
dotenv.config({ path: path.join(__dirname, '..', '.env') });

if (!process.env.RENDER && !process.env.VERCEL && !process.env.RAILWAY_ENVIRONMENT_ID && process.env.FORCE_PUBLIC_DNS !== 'false') {
    dns.setServers(['8.8.8.8', '1.1.1.1']);
}

const { buildShareholderImport } = require('../utils/shareholderImport');

const BATCH = 1000;

const parseArgs = () => {
    const args = {};
    for (const raw of process.argv.slice(2)) {
        const arg = raw.replace(/^--/, '');
        const i = arg.indexOf('=');
        if (i === -1) args[arg] = true;
        else args[arg.slice(0, i)] = arg.slice(i + 1); // keep '=' inside the value (paths)
    }
    return args;
};

const cellText = (v) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') {
        if (v.richText) return v.richText.map((t) => t.text).join('').trim();
        return String(v.text ?? v.result ?? '').trim();
    }
    return String(v).trim();
};

// Finds the header row by its EMAIL cell, so title rows above it don't matter.
const readRows = async (file) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const ws = wb.worksheets[0];
    let headerRow = null;
    const col = {};
    ws.eachRow((row, n) => {
        if (headerRow) return;
        const vals = row.values.map(cellText);
        if (vals.some((v) => v.toUpperCase() === 'EMAIL')) {
            headerRow = n;
            vals.forEach((v, i) => { if (v) col[v.toUpperCase()] = i; });
        }
    });
    if (!headerRow) throw new Error('No header row with an EMAIL column found');
    const C = { name: col['NAME OF SHAREHOLDER'] || col.SH_NAME || col.NAME, email: col.EMAIL, phone: col.PHONE, pan: col.PAN };
    for (const k of ['name', 'email', 'phone', 'pan']) {
        if (!C[k]) throw new Error(`Column not found: ${k} (headers: ${Object.keys(col).join(', ')})`);
    }
    const rows = [];
    ws.eachRow((row, n) => {
        if (n <= headerRow) return;
        const v = row.values;
        rows.push({ row: n, name: cellText(v[C.name]), email: cellText(v[C.email]), phone: cellText(v[C.phone]), pan: cellText(v[C.pan]) });
    });
    return rows;
};

const inBatches = async (ops, model) => {
    const totals = { inserted: 0, updated: 0 };
    for (let i = 0; i < ops.length; i += BATCH) {
        const res = await model.bulkWrite(ops.slice(i, i + BATCH), { ordered: false });
        totals.inserted += res.upsertedCount;
        totals.updated += res.modifiedCount;
        process.stdout.write(`\r  ${model.modelName}: ${Math.min(i + BATCH, ops.length)}/${ops.length}`);
    }
    process.stdout.write('\n');
    return totals;
};

(async () => {
    const args = parseArgs();
    const file = args.file;
    const db = args.db;
    const dryRun = Boolean(args['dry-run']);

    if (!file || !fs.existsSync(file)) {
        console.error('Pass --file="<path to the shareholder .xlsx>" (file not found)');
        process.exit(1);
    }
    if (db !== 'staging' && db !== 'production') {
        console.error('Pass --db=staging or --db=production (no default, on purpose)');
        process.exit(1);
    }
    const secret = process.env.OFFER_MATCH_SECRET;
    if (!secret) {
        console.error('OFFER_MATCH_SECRET is not set — shareholders could not be matched at signup');
        process.exit(1);
    }

    console.log(`Reading ${path.basename(file)} ...`);
    const rows = await readRows(file);
    const { shareholders, mails, rejected, stats } = buildShareholderImport(rows, secret);

    console.log('\nFile summary');
    console.table({
        'Rows in file': stats.rows,
        'Unique shareholders (by PAN)': stats.shareholders,
        '  phone only (no valid email)': stats.phoneOnly,
        'Unique emails (mails to send)': stats.uniqueEmails,
        '  shared by several shareholders': stats.sharedEmails,
        '  "Dear Shareholder" greeting': stats.genericGreeting,
        'Invalid email values': stats.invalidEmail,
        'Invalid phone values': stats.invalidPhone,
        'Rows without PAN': stats.noPan,
        'Rejected rows (no email & no phone)': stats.rejected,
    });

    if (rejected.length) {
        const out = path.join(path.dirname(file), `shareholder_import_rejected_${Date.now()}.csv`);
        fs.writeFileSync(out, `excel_row,reason\n${rejected.map((r) => `${r.row},${r.reason}`).join('\n')}\n`);
        console.log(`Rejected rows listed in: ${out}`);
    }

    if (dryRun) {
        console.log('\nDRY RUN — nothing written.');
        return;
    }

    const uri = db === 'production' ? process.env.MONGODB_URI : process.env.MONGODB_URI_STAGING;
    if (!uri) {
        console.error(`Missing ${db === 'production' ? 'MONGODB_URI' : 'MONGODB_URI_STAGING'} in .env`);
        process.exit(1);
    }
    mongoose.set('autoIndex', false);
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 30000, family: 4 });
    console.log(`\nConnected to [${db.toUpperCase()}] ${mongoose.connection.host}/${mongoose.connection.name}`);

    const Shareholder = require('../models/Shareholder');
    const ShareholderMail = require('../models/ShareholderMail');
    await Promise.all([Shareholder.createIndexes(), ShareholderMail.createIndexes()]);

    // timestamps: false — otherwise Mongoose adds `$set: { updatedAt }` to every op,
    // every matched doc counts as "modified", and a no-op re-run reports 62k updates.
    // createdAt/updatedAt are set on insert by hand instead.
    const now = new Date();
    const shareholderOps = shareholders.map((s) => ({
        updateOne: {
            filter: { personKey: s.personKey },
            update: {
                $setOnInsert: { personKey: s.personKey, name: s.name, createdAt: now, updatedAt: now },
                $addToSet: { emailHashes: { $each: s.emailHashes }, phoneHashes: { $each: s.phoneHashes } },
            },
            upsert: true,
            timestamps: false,
        },
    }));
    // greetingName is recomputed from the full list on every import (a newly added
    // co-holder turns "Dear Ramesh" into "Dear Shareholder"); send state is untouched.
    const mailOps = mails.map((m) => ({
        updateOne: {
            filter: { email: m.email },
            update: {
                $setOnInsert: { email: m.email, status: 'pending', createdAt: now, updatedAt: now },
                $set: { greetingName: m.greetingName },
            },
            upsert: true,
            timestamps: false,
        },
    }));

    const sh = await inBatches(shareholderOps, Shareholder);
    const ml = await inBatches(mailOps, ShareholderMail);

    console.log('\nWritten');
    console.table({
        'Shareholders inserted': sh.inserted,
        'Shareholders updated (new email/phone added)': sh.updated,
        'Mails inserted': ml.inserted,
        'Mails updated (greeting changed)': ml.updated,
        'Shareholders in DB': await Shareholder.estimatedDocumentCount(),
        'Mails in DB': await ShareholderMail.estimatedDocumentCount(),
    });
})()
    .catch((err) => {
        console.error('\nImport failed:', err.message);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
