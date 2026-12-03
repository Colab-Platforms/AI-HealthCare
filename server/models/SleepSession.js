const mongoose = require('mongoose');

// Replaces WearableData.sleepData[]. One doc per user+deviceType+night.
const sleepSessionSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  deviceType: { type: String, required: true },
  date: { type: Date, required: true },
  totalSleepMinutes: Number,
  deepSleepMinutes: Number,
  lightSleepMinutes: Number,
  remSleepMinutes: Number,
  awakeMinutes: Number,
  sleepScore: { type: Number, min: 0, max: 100 },
  bedTime: Date,
  wakeTime: Date,
  source: String,
  sourceRecordId: String, // the main (longest) sleep of the day
  // Every sleep a device sent for this wake-up day (2 Dec): a nap or a second
  // shift sleep is ADDED to the day, not written over the main sleep. Keyed by
  // the provider's record id, so a re-sent record replaces itself (no double count).
  records: {
    type: [{
      _id: false,
      sourceRecordId: String,
      totalSleepMinutes: Number,
      deepSleepMinutes: Number,
      lightSleepMinutes: Number,
      remSleepMinutes: Number,
      awakeMinutes: Number,
      sleepScore: Number,
      bedTime: Date,
      wakeTime: Date,
    }],
    default: undefined,
  },
  sessionCount: Number // records.length: "slept twice today"
}, { timestamps: true });

sleepSessionSchema.index({ user: 1, deviceType: 1, date: 1 }, { unique: true });
sleepSessionSchema.index({ user: 1, date: -1 });

module.exports = mongoose.model('SleepSession', sleepSessionSchema);
