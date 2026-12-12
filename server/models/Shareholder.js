const mongoose = require('mongoose');

// One real shareholder (rows of the registrar's list merged by PAN), kept so a
// signing-up user can be recognised as a shareholder and given the offer once.
//
// Like ShopifyPurchase, no raw email / phone / PAN is stored here: only HMAC
// hashes keyed with OFFER_MATCH_SECRET (utils/shopifyOrder.hashIdentifier).
// They answer "is this user a shareholder?" and nothing else. The raw emails
// needed for the announcement live in ShareholderMail.
const shareholderSchema = new mongoose.Schema({
    // hash('pan', PAN); for the few rows without a PAN, hash of their email or
    // phone. Stable across re-imports, so the import script can upsert on it.
    personKey: { type: String, required: true, unique: true },
    name: { type: String, trim: true, maxlength: 120 },
    emailHashes: { type: [String], index: true },
    phoneHashes: { type: [String], index: true },

    // Set when an app user claims this shareholder's offer (Take+ 90 days).
    // One shareholder -> one user, one user -> one shareholder (index below).
    takePlus: {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        claimedAt: Date,
        via: { type: String, enum: ['signup', 'phone_verify', 'script'] },
        // applied = Take+ running / given; pending = user was on a paid plan or a
        // Shopify offer at claim time -> the lifecycle cron starts it when that ends.
        status: { type: String, enum: ['applied', 'pending'] },
        days: Number,
        appliedAt: Date,
        grantedUntil: Date,
    },
}, { timestamps: true });

shareholderSchema.index({ 'takePlus.status': 1 }, { sparse: true });

shareholderSchema.index(
    { 'takePlus.userId': 1 },
    { unique: true, partialFilterExpression: { 'takePlus.userId': { $type: 'objectId' } } },
);

module.exports = mongoose.model('Shareholder', shareholderSchema);
