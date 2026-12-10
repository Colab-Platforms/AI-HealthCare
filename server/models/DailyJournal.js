const mongoose = require('mongoose');

// What the user told the coach about a day that no other log holds (8 Dec,
// journal + patterns): self-reported stress, evening tea / coffee, phone late
// at night. Alcohol, smoking, late meals and workouts are read from their own
// logs, not copied here. Not a health fact: never part of the HealthProfile.
const dailyJournalSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    dateKey: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // India calendar day
    stress: { type: String, enum: ['low', 'medium', 'high'] },
    caffeineLate: Boolean,
    screenLate: Boolean,
    source: { type: String, enum: ['chat', 'app'], default: 'chat' },
}, { timestamps: true, collection: 'daily_journals' });

dailyJournalSchema.index({ user: 1, dateKey: -1 }, { unique: true });

module.exports = mongoose.models.DailyJournal || mongoose.model('DailyJournal', dailyJournalSchema);
