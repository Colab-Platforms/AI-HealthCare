// Turns the registrar's shareholder rows into what we store:
//   people -> Shareholder docs (merged by PAN, identities as HMAC hashes)
//   mails  -> ShareholderMail docs (one per unique email, with a greeting name)
// Pure (no DB, no file I/O) so it can be unit-tested; the import script does the I/O.
const { hashIdentifier } = require('./shopifyOrder');
const { normalizeIndianMobile } = require('../services/phoneOtpService');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;

const clean = (v) => (v === undefined || v === null ? '' : String(v).trim());

const normalizeEmail = (raw) => {
    const e = clean(raw).toLowerCase();
    return e.length <= 254 && EMAIL_RE.test(e) ? e : null;
};

const normalizePan = (raw) => {
    const p = clean(raw).toUpperCase();
    return PAN_RE.test(p) ? p : null;
};

// "RAMESH  KUMAR" -> "Ramesh Kumar"
const titleCase = (raw) => clean(raw)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/(^|[\s.'-])([a-z])/g, (m, sep, c) => sep + c.toUpperCase())
    .slice(0, 120);

/**
 * @param {Array<{row?: number, name, email, phone, pan}>} rows  raw sheet rows
 * @param {string} secret  OFFER_MATCH_SECRET of the target environment
 */
const buildShareholderImport = (rows, secret) => {
    const people = new Map();   // personKey -> { personKey, name, emails:Set, phones:Set }
    const rejected = [];        // rows with neither a valid email nor a valid phone
    const stats = { rows: 0, invalidEmail: 0, invalidPhone: 0, noPan: 0, rejected: 0 };

    for (const r of rows) {
        const rawEmail = clean(r.email);
        const rawPhone = clean(r.phone);
        if (!clean(r.name) && !rawEmail && !rawPhone && !clean(r.pan)) continue; // blank line
        stats.rows++;

        const email = normalizeEmail(rawEmail);
        const phone = normalizeIndianMobile(rawPhone);
        const pan = normalizePan(r.pan);
        if (rawEmail && !email) stats.invalidEmail++;
        if (rawPhone && !phone) stats.invalidPhone++;
        if (!pan) stats.noPan++;

        if (!email && !phone) {
            rejected.push({ row: r.row, reason: 'no valid email or phone' });
            continue;
        }

        // Same PAN = same person. Without a PAN, fall back to the email, else the phone.
        const personKey = pan
            ? hashIdentifier('pan', pan, secret)
            : email ? hashIdentifier('email', email, secret) : hashIdentifier('phone', phone, secret);

        let p = people.get(personKey);
        if (!p) {
            p = { personKey, name: titleCase(r.name), emails: new Set(), phones: new Set() };
            people.set(personKey, p);
        }
        if (!p.name && clean(r.name)) p.name = titleCase(r.name);
        if (email) p.emails.add(email);
        if (phone) p.phones.add(phone);
    }
    stats.rejected = rejected.length;

    // Who owns each email: one person -> greet by name; several different names -> generic.
    const owners = new Map(); // email -> Set(personKey)
    for (const p of people.values()) {
        for (const e of p.emails) {
            if (!owners.has(e)) owners.set(e, new Set());
            owners.get(e).add(p.personKey);
        }
    }
    const mails = [];
    let sharedEmails = 0;
    for (const [email, keys] of owners) {
        const names = new Set([...keys].map((k) => people.get(k).name.toLowerCase()).filter(Boolean));
        if (keys.size > 1) sharedEmails++;
        const greetingName = names.size === 1 ? people.get([...keys][0]).name || null : null;
        mails.push({ email, greetingName });
    }

    const shareholders = [...people.values()].map((p) => ({
        personKey: p.personKey,
        name: p.name || null,
        emailHashes: [...p.emails].map((e) => hashIdentifier('email', e, secret)),
        phoneHashes: [...p.phones].map((ph) => hashIdentifier('phone', ph, secret)),
    }));

    return {
        shareholders,
        mails,
        rejected,
        stats: {
            ...stats,
            shareholders: shareholders.length,
            phoneOnly: shareholders.filter((s) => !s.emailHashes.length).length,
            uniqueEmails: mails.length,
            sharedEmails,
            genericGreeting: mails.filter((m) => !m.greetingName).length,
        },
    };
};

module.exports = { buildShareholderImport, normalizeEmail, normalizePan, titleCase };
