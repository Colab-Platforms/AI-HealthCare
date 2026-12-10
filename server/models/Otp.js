const mongoose = require('mongoose');

const OTP_TTL_SECONDS = 600; // 10 minutes

const otpSchema = new mongoose.Schema({
  email: { type: String },
  phone: { type: String },
  // What the code is for, so a code sent for one flow can't be used in another.
  // Older records (email OTP, phone change) have no purpose.
  purpose: { type: String },
  code: { type: String, required: true },
  // Wrong guesses so far. phoneOtpService deletes the code after too many.
  attempts: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now, expires: OTP_TTL_SECONDS }
});

otpSchema.index({ phone: 1, purpose: 1 });

otpSchema.statics.TTL_SECONDS = OTP_TTL_SECONDS;

module.exports = mongoose.model('Otp', otpSchema);
