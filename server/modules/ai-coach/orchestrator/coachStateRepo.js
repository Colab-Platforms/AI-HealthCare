// Load / save CoachState (models/CoachState.js). Tests use an in-memory stand-in
// that runs the SAME serialisation, so a shape the real model rejects fails
// in tests too (the Map-with-dotted-keys bug was missed because it didn't).
//
// In the graph, askedLog is { [field]: Date }; in Mongo it is
// [{ field, askedAt }] (field names contain dots, which Map keys can't).

const KEYS = ['pendingQuestion', 'pendingConfirm', 'pendingRequest', 'pendingFoodLog', 'pendingMealPref', 'lastSaved', 'lastLanguage', 'lastChatAt', 'lastOpenerAt', 'pendingOffer', 'pendingLog', 'lastLogged', 'pendingDoctor', 'memoryCounter'];

function toDoc(state = {}) {
    const doc = {};
    for (const key of KEYS) doc[key] = state[key] || null; // memoryCounter 0 -> unset -> read back as 0
    doc.askedLog = Object.entries(state.askedLog || {})
        .filter(([field, at]) => field && at)
        .map(([field, at]) => ({ field, askedAt: new Date(at) }));
    return doc;
}

function fromDoc(doc) {
    if (!doc) return {};
    const askedLog = {};
    for (const e of Array.isArray(doc.askedLog) ? doc.askedLog : []) {
        if (e?.field && e.askedAt) askedLog[e.field] = e.askedAt;
    }
    return {
        pendingQuestion: doc.pendingQuestion?.field ? doc.pendingQuestion : null,
        askedLog,
        pendingConfirm: doc.pendingConfirm?.facts?.length ? doc.pendingConfirm : null,
        pendingRequest: doc.pendingRequest?.message ? doc.pendingRequest : null,
        pendingMealPref: doc.pendingMealPref?.replyText ? doc.pendingMealPref : null,
        pendingFoodLog: doc.pendingFoodLog?.entry ? doc.pendingFoodLog : null,
        lastSaved: doc.lastSaved?.items?.length ? doc.lastSaved : null,
        lastLogged: doc.lastLogged?.items?.length ? doc.lastLogged : null,
        pendingDoctor: doc.pendingDoctor?.key ? doc.pendingDoctor : null,
        memoryCounter: Number.isFinite(doc.memoryCounter) ? doc.memoryCounter : 0,
        // Read-only here (not in KEYS): written by setMemoryNotes only.
        memoryNotes: Array.isArray(doc.memoryNotes) ? doc.memoryNotes : [],
        lastLanguage: doc.lastLanguage || null,
        lastChatAt: doc.lastChatAt || null,
        lastOpenerAt: doc.lastOpenerAt || null,
        pendingOffer: doc.pendingOffer?.kind ? doc.pendingOffer : null,
        pendingLog: doc.pendingLog?.entries?.length ? doc.pendingLog : null,
        // Read-only here (not in KEYS): the activity guard owns this field.
        activityAlert: doc.activityAlert?.text ? doc.activityAlert : null,
    };
}

// The card's fields that carry its confirmId.
const CARD_FIELDS = ['pendingConfirm', 'pendingFoodLog', 'pendingLog', 'pendingDoctor'];

const mongoRepo = {
    // The memory job / "bhool jao" (8 Dec): one atomic write of the notes.
    async setMemoryNotes(userId, notes) {
        const CoachState = require('../models/CoachState');
        await CoachState.updateOne({ user: userId }, { $set: { memoryNotes: notes, memoryCounter: 0 } }, { upsert: true, runValidators: true });
    },
    // Claim a card's answer once (8 Dec): true for the first caller only.
    async claimConfirm(userId, confirmId) {
        if (!confirmId) return false;
        const CoachState = require('../models/CoachState');
        const r = await CoachState.updateOne(
            { user: userId, lastConfirmId: { $ne: confirmId }, $or: CARD_FIELDS.map((f) => ({ [`${f}.confirmId`]: confirmId })) },
            { $set: { lastConfirmId: confirmId } },
        );
        return r.modifiedCount === 1;
    },

    async load(userId) {
        const CoachState = require('../models/CoachState');
        return fromDoc(await CoachState.findOne({ user: userId }).lean());
    },

    async save(userId, state) {
        const CoachState = require('../models/CoachState');
        const doc = toDoc(state);
        const $set = { askedLog: doc.askedLog };
        const $unset = {};
        for (const key of KEYS) {
            if (doc[key]) $set[key] = doc[key];
            else $unset[key] = '';
        }
        const update = { $set };
        if (Object.keys($unset).length) update.$unset = $unset;
        await CoachState.updateOne({ user: userId }, update, { upsert: true, runValidators: true });
    },
};

// Same toDoc/fromDoc round trip, and validates against the real schema.
function createMemoryCoachStateRepo(initial = {}) {
    const store = new Map(Object.entries(initial));
    return {
        store,
        async load(userId) { return fromDoc(store.get(String(userId))); },
        async setMemoryNotes(userId, notes) {
            const doc = store.get(String(userId)) || {};
            doc.memoryNotes = JSON.parse(JSON.stringify(notes));
            doc.memoryCounter = 0;
            store.set(String(userId), doc);
        },
        async claimConfirm(userId, confirmId) {
            const doc = store.get(String(userId));
            if (!confirmId || !doc || doc.lastConfirmId === confirmId) return false;
            if (!CARD_FIELDS.some((f) => doc[f]?.confirmId === confirmId)) return false;
            doc.lastConfirmId = confirmId;
            return true;
        },
        async save(userId, state) {
            const CoachState = require('../models/CoachState');
            const doc = toDoc(state);
            const model = new CoachState({ user: userId, ...doc });
            const err = model.validateSync();
            if (err) throw err;
            // Store what MongoDB would store: fields not in the schema are
            // dropped (strict mode), so a field missing from the model fails
            // tests instead of silently vanishing in production.
            const stored = model.toObject({ depopulate: true, versionKey: false });
            delete stored._id;
            delete stored.user;
            // Like the Mongo save: lastConfirmId is not the graph's to write.
            const prev = store.get(String(userId));
            if (prev?.lastConfirmId) stored.lastConfirmId = prev.lastConfirmId;
            if (prev?.memoryNotes) stored.memoryNotes = prev.memoryNotes; // not the graph's to write
            store.set(String(userId), JSON.parse(JSON.stringify(stored)));
        },
    };
}

module.exports = { mongoRepo, createMemoryCoachStateRepo, toDoc, fromDoc };
