const mongoose = require('mongoose');

// Per-user coach memory between messages (one small doc per user):
// - pendingQuestion: the profile question the coach asked last turn, so the
//   next message can be read as its answer;
// - askedLog: when each profile field was last asked (7-day snooze);
// - pendingConfirm: facts the user volunteered, waiting for "yes, save it";
// - lastSaved: what the coach saved last, so "undo" / "hata do" can revert it.
//
// Kept out of ChatHistory on purpose: the app syncs ChatHistory itself and
// could overwrite fields it doesn't know. Contains health facts: covered by
// DPDPA delete and export (privacyController, adminController).

const coachStateSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    pendingQuestion: {
        field: String,
        question: String,
        askedAt: Date,
        followUp: Boolean, // "what exactly?" after a vague "yes": asked once, never again
    },
    // Language of the conversation, for short messages with no language of
    // their own ("ok", "haan", "72"): they keep the language already in use.
    lastLanguage: { type: String, enum: ['english', 'hindi', 'hinglish'] },
    // Chat opener (one message when the user opens the coach screen): at most
    // once a day, and not on a day the user already chatted.
    lastChatAt: Date,
    lastOpenerAt: Date,
    // Water / sleep / smoke / alcohol entries shown for "log this? yes / no".
    pendingLog: {
        entries: { type: [mongoose.Schema.Types.Mixed], default: undefined },
        askedAt: Date,
        confirmId: { type: String, maxlength: 64 }, // one card = one id (tools/confirmCard.js)
        reasked: Boolean,                          // asked once more after a non-answer
    },
    // "Want me to tell you what to focus on today?" was offered (greeting):
    // the next short "yes" asks for the day plan, "no" just closes it.
    pendingOffer: {
        kind: { type: String, enum: ['day_plan'] },
        askedAt: Date,
    },
    // A list, not a Map: field names contain dots ("fitness.limitations") and
    // Mongoose Map keys can't.
    askedLog: {
        type: [new mongoose.Schema({ field: { type: String, required: true }, askedAt: { type: Date, required: true } }, { _id: false })],
        default: [],
    },
    pendingConfirm: {
        facts: { type: [mongoose.Schema.Types.Mixed], default: undefined },
        askedAt: Date,
        confirmId: { type: String, maxlength: 64 },
        reasked: Boolean,
    },
    // A request paused by a blocking question ("meal generate karo" -> "pait
    // kaisa hai?"): resumed with the user's answer on the next message.
    pendingRequest: {
        message: { type: String, maxlength: 2000 },
        topics: { type: [String], default: undefined },
        specialists: { type: [String], default: undefined },
        recommendsFoodOrSupplement: Boolean,
        askedAt: Date,
    },
    // A meal the user described, shown back with its nutrition, waiting for "save it".
    pendingFoodLog: {
        entry: mongoose.Schema.Types.Mixed,
        askedAt: Date,
        confirmId: { type: String, maxlength: 64 },
        reasked: Boolean,
    },
    // "Add this kind of meal to your 7-day plan?" was asked: the reply it refers to.
    pendingMealPref: {
        replyText: { type: String, maxlength: 4000 },
        askedAt: Date,
    },
    lastSaved: {
        items: { type: [mongoose.Schema.Types.Mixed], default: undefined }, // [{ target, value, historyId }]
        savedAt: Date,
    },
    // "Has a doctor told you ...?" asked in chat (8 Dec): the open question from a
    // report or home readings (health-profile/services/doctorQuestions).
    pendingDoctor: {
        key: { type: String, maxlength: 40 },
        options: { type: [String], default: undefined },
        sources: { type: [mongoose.Schema.Types.Mixed], default: undefined },
        question: { english: String, hinglish: String },
        askedAt: Date,
        confirmId: { type: String, maxlength: 64 },
        needOption: Boolean, // "haan" with two options: asked which one
    },
    // What the coach remembers about routine / habits across chats (8 Dec,
    // tools/memoryNotes.js): [{ text, at }], at most 15. Written only by the
    // memory job and "bhool jao" (coachStateRepo.setMemoryNotes), never by the
    // chat graph's save, so a running chat can't overwrite fresh notes.
    memoryNotes: {
        type: [new mongoose.Schema({ text: { type: String, maxlength: 120, required: true }, at: Date }, { _id: false })],
        default: undefined,
    },
    // User messages since the notes were last refreshed (the job runs every 4).
    memoryCounter: { type: Number, min: 0 },
    // Logs saved from chat (8 Dec), so "undo" can delete them: [{ kind, id, label }].
    lastLogged: {
        items: { type: [mongoose.Schema.Types.Mixed], default: undefined },
        savedAt: Date,
    },
    // The last card answered (button or "haan"). Claimed atomically before
    // saving, so a double tap or a retried request never saves twice.
    // Written only by coachStateRepo.claimConfirm, never by the graph's save.
    lastConfirmId: { type: String, maxlength: 64 },
    // Activity guard (health-profile/services/activityGuard, 27 Nov): the last
    // alert the coach raised about something the user did (e.g. a workout that
    // clashes with a medicine), so the chat knows what "kyu?" refers to; and
    // when each alert code last went out (cooldown). Written only by the
    // guard with targeted updates; the chat graph reads activityAlert and
    // never writes either field.
    activityAlert: {
        kind: { type: String, enum: ['exercise', 'meal', 'meal_plan', 'supplement', 'goal'] },
        activityType: String,
        codes: { type: [String], default: undefined },
        text: { type: String, maxlength: 2000 },
        at: Date,
    },
    alertLog: {
        type: [new mongoose.Schema({ code: { type: String, required: true }, at: { type: Date, required: true } }, { _id: false })],
        default: undefined,
    },
}, { timestamps: true, collection: 'coach_states' });

module.exports = mongoose.models.CoachState || mongoose.model('CoachState', coachStateSchema);
