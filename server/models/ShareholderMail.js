const mongoose = require('mongoose');

// The shareholder announcement, tracked per email address: one document = one
// email to send, so an address shared by several shareholders (family, broker)
// still gets a single mail. The send script only picks `pending` rows and marks
// each one as it goes, so a crash or re-run never mails anyone twice.
const shareholderMailSchema = new mongoose.Schema({
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    // Name for "Dear <name>". null when the address belongs to several different
    // shareholders — the mail then says "Dear Shareholder".
    greetingName: { type: String, default: null, maxlength: 120 },

    // pending -> sending (claimed by the send script) -> sent | failed.
    // A row left in `sending` (crash mid-send) is NOT re-sent automatically: we
    // can't know whether SES accepted it. --resend-stuck re-sends those on purpose.
    status: { type: String, enum: ['pending', 'sending', 'sent', 'failed'], default: 'pending', index: true },
    claimedAt: Date,
    attempts: { type: Number, default: 0 },
    sentAt: Date,
    messageId: String,
    lastError: String,
    unsubscribedAt: Date,
}, { timestamps: true });

module.exports = mongoose.model('ShareholderMail', shareholderMailSchema);
