const mongoose = require('mongoose');

// "Your BP readings are high. Has a doctor told you that you have high BP?" (4 Dec)
// Asked from home readings (HealthProfile.vitalFindings), like a report's
// profileSuggestions. Only a "yes" adds the condition. At most one open
// question per user and condition (unique partial index); a "no" is not asked
// again for 180 days.
const vitalQuestionSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    key: { type: String, enum: ['hypertension', 'diabetes'], required: true }, // safetyConstraints condition key
    status: { type: String, enum: ['pending', 'added', 'declined', 'expired'], default: 'pending' },
    options: [String],
    question: { english: String, hinglish: String },
    basedOn: { type: mongoose.Schema.Types.Mixed }, // the finding when asked: { avgSystolic, avgDiastolic, readings } ...
    answer: String,
    answeredAt: Date,
}, { timestamps: true, collection: 'vital_questions' });

vitalQuestionSchema.index({ user: 1, key: 1 }, { unique: true, partialFilterExpression: { status: 'pending' } });
vitalQuestionSchema.index({ user: 1, status: 1, updatedAt: -1 });

module.exports = mongoose.models.VitalQuestion || mongoose.model('VitalQuestion', vitalQuestionSchema);
