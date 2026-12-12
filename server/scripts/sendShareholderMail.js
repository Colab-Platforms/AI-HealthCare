/**
 * Send the shareholder announcement through Amazon SES.
 *
 *   # look only: how many would go, nothing sent or changed
 *   node scripts/sendShareholderMail.js --db=staging --limit=500 --dry-run
 *
 *   # one sample to yourself (no DB row is touched)
 *   node scripts/sendShareholderMail.js --db=staging --test-to=you@takelimited.com
 *
 *   # real send, in batches
 *   node scripts/sendShareholderMail.js --db=production --limit=500
 *   node scripts/sendShareholderMail.js --db=production --limit=60000 --rate=14
 *
 *   --retry-failed   also retry rows that failed earlier (max 3 attempts per email)
 *   --resend-stuck   also re-send rows left in "sending" by a crash (may duplicate those few)
 *
 * Safety:
 * - Every mail is claimed atomically (pending -> sending) before it is sent, so two
 *   runs at once, or a re-run after a crash, never email the same address twice.
 * - Unsubscribed addresses are skipped. SES's own suppression list drops bounced /
 *   complained addresses on its side.
 * - SES throttling puts the mail back to pending; a quota / auth error stops the run.
 * - Ctrl+C: mails already in flight finish, then it stops cleanly.
 * - --limit is required on purpose: no accidental "send everything".
 *
 * Needs SES_SMTP_HOST, SES_SMTP_USER, SES_SMTP_PASS, SES_FROM_EMAIL,
 * API_PUBLIC_URL (unsubscribe links) and OFFER_MATCH_SECRET (link signatures)
 * — the same OFFER_MATCH_SECRET the production API runs with.
 */
const path = require('path');
const dotenv = require('dotenv');
const dns = require('dns');
const mongoose = require('mongoose');
const nodemailer = require('nodemailer');

dotenv.config();
dotenv.config({ path: path.join(__dirname, '..', '.env') });

if (!process.env.RENDER && !process.env.VERCEL && !process.env.RAILWAY_ENVIRONMENT_ID && process.env.FORCE_PUBLIC_DNS !== 'false') {
    dns.setServers(['8.8.8.8', '1.1.1.1']);
}

const { unsubscribeUrl, maskEmail, classifySendError } = require('../utils/shareholderMail');
const { renderShareholderAnnouncement, missingContent } = require('../templates/shareholderAnnouncement');

const MAX_ATTEMPTS = 3;
const FROM_NAME = 'Take Limited';
const WORKERS = 5;

const parseArgs = () => {
    const args = {};
    for (const raw of process.argv.slice(2)) {
        const arg = raw.replace(/^--/, '');
        const i = arg.indexOf('=');
        if (i === -1) args[arg] = true;
        else args[arg.slice(0, i)] = arg.slice(i + 1);
    }
    return args;
};

const need = (name) => {
    const v = process.env[name];
    if (!v) { console.error(`Missing ${name} in .env`); process.exit(1); }
    return v;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const buildMessage = (mail, from, apiBase) => {
    const unsub = unsubscribeUrl(apiBase, String(mail._id));
    const { subject, html, text } = renderShareholderAnnouncement({ greetingName: mail.greetingName, unsubscribeUrl: unsub });
    return {
        from,
        to: mail.email,
        subject,
        html,
        text,
        headers: {
            // RFC 8058 one-click: Gmail/Yahoo show an "Unsubscribe" button and POST here.
            'List-Unsubscribe': `<${unsub}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
    };
};

(async () => {
    const args = parseArgs();
    const db = args.db;
    const dryRun = Boolean(args['dry-run']);
    const testTo = typeof args['test-to'] === 'string' ? args['test-to'].trim() : null;
    const limit = parseInt(args.limit, 10);
    const rate = Math.max(1, Math.min(parseInt(args.rate, 10) || 10, 50));

    if (db !== 'staging' && db !== 'production') {
        console.error('Pass --db=staging or --db=production (no default, on purpose)');
        process.exit(1);
    }
    if (!testTo && !(limit > 0)) {
        console.error('Pass --limit=<how many to send in this run> (or --test-to=<email> for one sample)');
        process.exit(1);
    }

    const apiBase = need('API_PUBLIC_URL');
    need('OFFER_MATCH_SECRET');
    const from = `"${FROM_NAME}" <${need('SES_FROM_EMAIL')}>`;

    const uri = db === 'production' ? process.env.MONGODB_URI : process.env.MONGODB_URI_STAGING;
    if (!uri) { console.error(`Missing ${db === 'production' ? 'MONGODB_URI' : 'MONGODB_URI_STAGING'} in .env`); process.exit(1); }
    mongoose.set('autoIndex', false);
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 30000, family: 4 });
    console.log(`Connected to [${db.toUpperCase()}] ${mongoose.connection.host}/${mongoose.connection.name}`);

    const ShareholderMail = require('../models/ShareholderMail');

    const statuses = ['pending'];
    if (args['retry-failed']) statuses.push('failed');
    const or = [{ status: { $in: statuses } }];
    // Only rows stuck from an EARLIER run (claimed > 10 min before this run started),
    // never the ones this run's own workers have in flight right now.
    if (args['resend-stuck']) or.push({ status: 'sending', claimedAt: { $lt: new Date(Date.now() - 10 * 60 * 1000) } });
    const claimable = { $or: or, unsubscribedAt: null, attempts: { $lt: MAX_ATTEMPTS } };

    const counts = Object.fromEntries(
        (await ShareholderMail.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }])).map((r) => [r._id, r.n]),
    );
    const unsubscribed = await ShareholderMail.countDocuments({ unsubscribedAt: { $ne: null } });
    const available = await ShareholderMail.countDocuments(claimable);
    console.table({ ...counts, unsubscribed, 'can send now': available });

    const transporter = nodemailer.createTransport({
        host: need('SES_SMTP_HOST'),
        port: 465,
        secure: true,
        auth: { user: need('SES_SMTP_USER'), pass: need('SES_SMTP_PASS') },
        pool: true,
        maxConnections: WORKERS,
        rateDelta: 1000,
        rateLimit: rate, // messages per second, across the pool
        connectionTimeout: 15000,
        socketTimeout: 30000,
    });

    if (testTo) {
        const sample = (await ShareholderMail.findOne({ greetingName: { $ne: null } }).lean()) || { _id: new mongoose.Types.ObjectId(), greetingName: null };
        const msg = buildMessage({ ...sample, email: testTo }, from, apiBase);
        msg.subject = `[TEST] ${msg.subject}`;
        await transporter.verify();
        const info = await transporter.sendMail(msg);
        console.log(`Test mail sent to ${testTo} (${info.messageId}). No DB row changed.`);
        console.log('Note: its unsubscribe link points at a real row; do not click it on production data.');
        transporter.close();
        return;
    }

    const target = Math.min(limit, available);
    const missing = missingContent();
    if (missing.length) {
        console.log(`\n⚠️  Email content not final: ${missing.join(', ')} (templates/shareholderAnnouncement.js).`);
        if (!dryRun) { console.error('Refusing to send real mails until it is filled in. --test-to still works.'); return; }
    }
    if (dryRun) {
        console.log(`\nDRY RUN — would send ${target} mail(s) at ~${rate}/sec (~${Math.ceil(target / rate / 60)} min). Nothing sent.`);
        return;
    }
    if (!target) { console.log('Nothing to send.'); return; }

    await transporter.verify(); // fail fast on bad credentials before claiming anything
    console.log(`\nSending ${target} mail(s) at ~${rate}/sec. Ctrl+C to stop safely.\n`);

    let stopping = false;
    let stopReason = null;
    process.on('SIGINT', () => {
        if (stopping) return;
        stopping = true;
        stopReason = 'Ctrl+C';
        console.log('\nStopping after in-flight mails finish...');
    });

    const result = { sent: 0, failed: 0, requeued: 0 };
    let claimed = 0;
    const started = Date.now();

    const worker = async () => {
        while (!stopping && claimed < target) {
            claimed++; // reserve a slot before the await, so workers never overshoot --limit
            const mail = await ShareholderMail.findOneAndUpdate(
                claimable,
                { $set: { status: 'sending', claimedAt: new Date() }, $inc: { attempts: 1 } },
                { new: true, sort: { _id: 1 } }, // sheet order: first rows go first
            ).lean();
            if (!mail) { claimed--; return; }

            try {
                const info = await transporter.sendMail(buildMessage(mail, from, apiBase));
                await ShareholderMail.updateOne(
                    { _id: mail._id },
                    { $set: { status: 'sent', sentAt: new Date(), messageId: info.messageId }, $unset: { lastError: '' } },
                );
                result.sent++;
            } catch (err) {
                const kind = classifySendError(err);
                const lastError = String(err.message || err).slice(0, 500);
                if (kind === 'fail') {
                    await ShareholderMail.updateOne({ _id: mail._id }, { $set: { status: 'failed', lastError } });
                    result.failed++;
                    console.error(`  failed  ${maskEmail(mail.email)}: ${lastError}`);
                } else {
                    // Not this address's fault: back to pending, attempt not counted.
                    await ShareholderMail.updateOne({ _id: mail._id }, { $set: { status: 'pending', lastError }, $inc: { attempts: -1 } });
                    result.requeued++;
                    claimed--;
                    if (kind === 'stop') {
                        stopping = true;
                        stopReason = `SES refused: ${lastError}`;
                    } else {
                        await sleep(2000); // throttled: back off before the next one
                    }
                }
            }

            const done = result.sent + result.failed;
            if (done && done % 100 === 0) {
                const perSec = done / ((Date.now() - started) / 1000);
                console.log(`  ${done}/${target} done (${result.sent} sent, ${result.failed} failed) ~${perSec.toFixed(1)}/sec`);
            }
        }
    };

    await Promise.all(Array.from({ length: WORKERS }, worker));
    transporter.close();

    const stuck = await ShareholderMail.countDocuments({ status: 'sending' });
    const left = await ShareholderMail.countDocuments({ status: 'pending', unsubscribedAt: null });
    console.log('\nRun finished' + (stopReason ? ` (stopped: ${stopReason})` : ''));
    console.table({
        'Sent this run': result.sent,
        'Failed this run': result.failed,
        'Put back to pending': result.requeued,
        'Still pending (total)': left,
        'Stuck in sending (check!)': stuck,
        'Minutes': ((Date.now() - started) / 60000).toFixed(1),
    });
    if (stuck) console.log('Rows stuck in "sending" may or may not have been delivered. Re-send only with --resend-stuck.');
})()
    .catch((err) => {
        console.error('\nSend failed:', err.message);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
