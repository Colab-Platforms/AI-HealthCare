// Shareholder offer: an app user whose VERIFIED email / phone is on the
// shareholder list gets Take+ for 90 days, once per shareholder.
//
//   On the 14-day trial or free         -> Take+ for 90 days from now
//   On a paid plan / the Shopify offer  -> "pending": the lifecycle cron starts the
//                                          90 days when that plan ends, so no paid
//                                          or already-granted day is lost
//
// Shareholders never get the Shopify card offer (decision 12 Dec 2026): see
// isShareholderMember, checked by shopifyOfferService before every claim.
//
// Switch: SHAREHOLDER_OFFER_ENABLED=true. Off = nobody new gets the offer (kill switch);
// already granted Take+ is not taken away.
const Shareholder = require('../models/Shareholder');
const User = require('../models/User');
const { isEntitled, FREE_PLAN_KEY } = require('../middleware/subscriptionAccess');
const { normalizeEmail, normalizePhone, hashIdentifier } = require('../utils/shopifyOrder');

const DAY_MS = 24 * 60 * 60 * 1000;
const GRANT_SOURCE = 'shareholder_offer';
const OFFER_PLAN_KEY = 'take_plus';
const TRIAL_PLAN_KEY = 'free_trial';
const PENDING_BATCH = 500;

const getConfig = () => ({
    enabled: process.env.SHAREHOLDER_OFFER_ENABLED === 'true',
    days: Number(process.env.SHAREHOLDER_OFFER_DAYS) > 0 ? Number(process.env.SHAREHOLDER_OFFER_DAYS) : 90,
    secret: process.env.OFFER_MATCH_SECRET || '',
});

// Same definitions as shopifyOfferService (not imported: that file imports this one).
const hasActivePaidPlan = (sub) => Boolean(
    sub && sub.plan !== FREE_PLAN_KEY && sub.plan !== TRIAL_PLAN_KEY && !sub.grantSource && isEntitled(sub)
);
const onShopifyGrant = (sub, now = new Date()) => Boolean(
    sub && sub.grantSource === 'shopify_offer' && sub.currentPeriodEnd && new Date(sub.currentPeriodEnd) > now
);
// Something the user already has that must run out first.
const mustWait = (sub, now) => hasActivePaidPlan(sub) || onShopifyGrant(sub, now);

// Only identifiers the user has proven: an email confirmed at signup (or by Google /
// Apple) and an OTP-verified phone. Otherwise anyone could type a shareholder's email.
const verifiedHashes = (user, secret) => {
    const email = user?.isEmailVerified ? normalizeEmail(user.email) : null;
    const phone = user?.isPhoneVerified ? normalizePhone(user.phone) : null;
    return [
        ...(email ? [{ emailHashes: hashIdentifier('email', email, secret) }] : []),
        ...(phone ? [{ phoneHashes: hashIdentifier('phone', phone, secret) }] : []),
    ];
};

const grantFields = (end, now) => ({
    'subscription.plan': OFFER_PLAN_KEY,
    'subscription.grantSource': GRANT_SOURCE,
    'subscription.status': 'active',
    'subscription.startDate': now,
    'subscription.currentPeriodEnd': end,
    'subscription.endDate': end,
    'subscription.autoRenew': false,
    'subscription.statusUpdatedAt': now,
    'subscription.renewalReminderSentAt': null, // "ending soon" email due before the new end
});

/** Has this user claimed a shareholder offer (applied or pending)? */
const isShareholderMember = async (userId) => {
    if (!userId) return false;
    return Boolean(await Shareholder.exists({ 'takePlus.userId': userId }));
};

const USER_FIELDS = 'email isEmailVerified phone isPhoneVerified subscription';

/**
 * Claim the user's shareholder record (if any) and give / schedule the Take+ days.
 * Idempotent and race-safe:
 *  - claim = conditional update on takePlus.userId: null, so one shareholder is
 *    claimed once, even by two signups at the same moment;
 *  - unique index on takePlus.userId: one user can't hold two shareholder records
 *    (e.g. one matched by email, another by phone);
 *  - if the account update fails, the claim is released so it can be retried.
 * @returns {Promise<null|{status:'applied'|'pending', days:number, grantedUntil:Date|null}>}
 */
const claimForUser = async (userInput, via, now = new Date()) => {
    const cfg = getConfig();
    if (!cfg.enabled || !cfg.secret || !userInput?._id) return null;
    if (await isShareholderMember(userInput._id)) return null; // already has it

    const user = await User.findById(userInput._id).select(USER_FIELDS).lean();
    if (!user) return null;
    const or = verifiedHashes(user, cfg.secret);
    if (!or.length) return null;

    // Several records can match one email (family / broker): take the first free one.
    const candidates = await Shareholder.find({ $or: or, 'takePlus.userId': null })
        .sort({ _id: 1 }).limit(10).select('_id').lean();
    if (!candidates.length) return null;

    const wait = mustWait(user.subscription, now);
    let claimed = null;
    for (const c of candidates) {
        try {
            claimed = await Shareholder.findOneAndUpdate(
                { _id: c._id, 'takePlus.userId': null },
                { $set: { takePlus: { userId: user._id, claimedAt: now, via, status: wait ? 'pending' : 'applied', days: cfg.days } } },
                { new: true },
            ).lean();
        } catch (err) {
            if (err?.code === 11000) return null; // this user claimed another record concurrently
            throw err;
        }
        if (claimed) break; // else someone took this record a moment ago: try the next
    }
    if (!claimed) return null;

    if (wait) {
        console.log(`🎁 [ShareholderOffer] user ${user._id} (${via}): ${cfg.days} days pending until the current plan ends`);
        return { status: 'pending', days: cfg.days, grantedUntil: null };
    }

    const end = new Date(now.getTime() + cfg.days * DAY_MS);
    try {
        // updateOne by _id also drops the cached copy `protect` uses (User model hook).
        await User.updateOne({ _id: user._id }, { $set: grantFields(end, now) });
        await Shareholder.updateOne({ _id: claimed._id }, { $set: { 'takePlus.appliedAt': now, 'takePlus.grantedUntil': end } });
    } catch (err) {
        await Shareholder.updateOne({ _id: claimed._id, 'takePlus.userId': user._id }, { $set: { takePlus: { userId: null } } })
            .catch((e) => console.error(`[ShareholderOffer] could not release claim ${claimed._id}:`, e.message));
        throw err;
    }
    console.log(`🎁 [ShareholderOffer] user ${user._id} (${via}): take_plus until ${end.toISOString()}`);
    return { status: 'applied', days: cfg.days, grantedUntil: end };
};

/**
 * Signup / phone-verify hook. Never throws: a problem here must not break signup.
 * Call it BEFORE shopifyOfferService.applyOnSignup, so a shareholder is recognised
 * first and the Shopify offer then skips them. Refreshes `user.subscription` in
 * memory so the response already shows Take+.
 */
const applyOnSignup = async (user, via = 'signup') => {
    try {
        const result = await claimForUser(user, via);
        if (result && typeof user.set === 'function') {
            const fresh = await User.findById(user._id).select('subscription').lean();
            if (fresh?.subscription) user.set('subscription', fresh.subscription);
        }
        return result;
    } catch (err) {
        console.error(`[ShareholderOffer] signup claim failed for user ${user?._id}:`, err.message);
        return null;
    }
};

/**
 * Lifecycle cron, BEFORE its downgrade: start pending offers whose user's paid
 * plan / Shopify offer has ended, so they go straight to Take+ instead of 'free'.
 * Flip pending -> applied first, so two cron runs can't both apply it.
 */
const applyPending = async (now = new Date()) => {
    const pending = await Shareholder.find({ 'takePlus.status': 'pending' })
        .sort({ 'takePlus.claimedAt': 1 }).limit(PENDING_BATCH).select('takePlus').lean();
    let applied = 0;
    for (const s of pending) {
        try {
            const user = await User.findById(s.takePlus.userId).select('subscription').lean();
            if (!user || mustWait(user.subscription, now)) continue; // still running: keep waiting
            const days = s.takePlus.days || getConfig().days;
            const end = new Date(now.getTime() + days * DAY_MS);
            const flipped = await Shareholder.updateOne(
                { _id: s._id, 'takePlus.status': 'pending' },
                { $set: { 'takePlus.status': 'applied', 'takePlus.appliedAt': now, 'takePlus.grantedUntil': end } },
            );
            if (flipped.modifiedCount !== 1) continue;
            try {
                await User.updateOne({ _id: user._id }, { $set: grantFields(end, now) });
            } catch (err) {
                await Shareholder.updateOne({ _id: s._id }, { $set: { 'takePlus.status': 'pending' }, $unset: { 'takePlus.appliedAt': '', 'takePlus.grantedUntil': '' } });
                throw err;
            }
            applied += 1;
            console.log(`🎁 [ShareholderOffer] pending applied to user ${user._id}: take_plus until ${end.toISOString()}`);
        } catch (err) {
            console.error(`[ShareholderOffer] applying pending ${s._id} failed:`, err.message);
        }
    }
    return applied;
};

/** For the app: is this user a shareholder member, and what did they get? */
const getStatusForUser = async (userId) => {
    const s = await Shareholder.findOne({ 'takePlus.userId': userId }).select('takePlus').lean();
    if (!s) return { member: false };
    return {
        member: true,
        status: s.takePlus.status,
        days: s.takePlus.days,
        grantedUntil: s.takePlus.grantedUntil || null,
    };
};

module.exports = {
    isShareholderMember,
    applyOnSignup,
    claimForUser,
    applyPending,
    getStatusForUser,
    GRANT_SOURCE,
    _internal: { hasActivePaidPlan, onShopifyGrant, mustWait, verifiedHashes, grantFields, getConfig },
};
