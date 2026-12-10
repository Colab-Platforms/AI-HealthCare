const mongoose = require('mongoose');
const HealthProfile = require('../models/HealthProfile');
const {
    fromLegacyUser, toLegacyPatch, mirrorValues, mirrorKey, isMirrored,
    MIRRORED_SECTIONS, SCALAR_LEGACY_PATHS, ONBOARDING_GOALS,
} = require('./profileMapper');
const { mongoRepo, VersionConflictError } = require('./profileRepo');
const { computeTargets, sameTargets, checkPace, paceWarning, paceDetails } = require('./goalTargets');

// Goal fields that set the weight pace: changing any of them re-asks for consent.
const PACE_FIELDS = ['weightDirection', 'targetWeightKg', 'targetDate', 'paceKgPerWeek', 'fitnessFocus'].map((k) => `goals.${k}`);
// Goal fields only the server sets.
const SERVER_ONLY_FIELDS = { goals: ['unsafePaceAcknowledged'] };

// The ONLY write path for health profile data (onboarding, profile edit, chat,
// devices). Every call, in one transaction:
//   1. loads the HealthProfile (creating it from the legacy User if missing),
//   2. applies the change and validates it against the schema,
//   3. saves it with a version guard,
//   4. mirrors the changed sections into User.profile (existing features read it),
//   5. appends ProfileHistory entries (audit + undo).
// After commit it clears the auth user cache and health caches.

class ProfileInputError extends Error {
    constructor(message) {
        super(message);
        this.status = 400;
        this.code = 'PROFILE_INVALID_INPUT';
    }
}

// The goal asks for a weight pace above the safe cap and the user has not
// confirmed it. Same 422 contract as POST/PUT /api/nutrition/goals.
class PaceConsentError extends Error {
    constructor(rateCheck) {
        super(paceWarning(rateCheck));
        this.status = 422;
        this.code = 'PACE_CONSENT_REQUIRED';
        this.details = {
            requiresConsent: true,
            warningMessage: this.message,
            requestedWeeklyRate: rateCheck.requestedWeeklyRate,
            maxRate: rateCheck.maxRate,
            ...paceDetails(rateCheck),
        };
    }
}

class ProfileNotFoundError extends Error {
    constructor(message) {
        super(message);
        this.status = 404;
        this.code = 'PROFILE_NOT_FOUND';
    }
}

const { SCALAR_SECTIONS, LIST_SECTIONS, SOURCES } = HealthProfile;

// Field that identifies a list item for duplicate detection.
const ITEM_KEY = {
    conditions: 'name',
    medications: 'name',
    allergies: 'allergen',
    surgeries: 'name',
    familyHistory: 'condition',
    disabilities: 'name',
    intolerances: 'name',
    mentalHealth: 'name',
};

// Settable keys per scalar section, read from the schema so the two can't drift.
const SCALAR_KEYS = Object.fromEntries(SCALAR_SECTIONS.map((section) => {
    const keys = Object.keys(HealthProfile.schema.paths)
        .filter((p) => p.startsWith(`${section}.`) && !p.startsWith(`${section}.meta`))
        .map((p) => p.slice(section.length + 1));
    // A nested group (diet.mealPatterns) is set as one object: its parent key counts.
    const parents = keys.filter((k) => k.includes('.')).map((k) => k.split('.')[0]);
    return [section, [...new Set([...keys, ...parents])]];
}));

const getPath = (obj, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

// Legacy value equality: blank == blank, dates by instant, arrays ignore order and case.
function legacyEqual(a, b) {
    const n = (v) => {
        if (v === undefined || v === null || v === '') return null;
        if (v instanceof Date) return v.toISOString();
        if (Array.isArray(v)) {
            const arr = v.filter((x) => x !== null && x !== undefined && x !== '').map((x) => String(x).trim().toLowerCase()).sort();
            return arr.length ? arr : null;
        }
        if (typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}T/.test(v)) return new Date(v).toISOString();
        return v;
    };
    return JSON.stringify(n(a)) === JSON.stringify(n(b));
}

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isSet = (v) => v !== undefined && v !== null && v !== '';
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const norm = (s) => String(s || '').trim().toLowerCase();

function assertSource(source) {
    if (!SOURCES.includes(source)) throw new ProfileInputError(`Invalid source: ${source}`);
}
function assertScalar(section) {
    if (!SCALAR_SECTIONS.includes(section)) throw new ProfileInputError(`Unknown profile section: ${section}`);
}
function assertList(section) {
    if (!LIST_SECTIONS.includes(section)) throw new ProfileInputError(`Unknown profile list: ${section}`);
}

// Runs the schema (casting, defaults, enums, ranges) offline and returns a
// plain object ready to store.
function validated(profile) {
    const doc = new HealthProfile(profile);
    const err = doc.validateSync();
    if (err) {
        const details = Object.values(err.errors).map((e) => e.message).join('; ');
        throw new ProfileInputError(details || err.message);
    }
    return doc.toObject({ depopulate: true, versionKey: false });
}

// Recalculates profile.targets (calories, macros) from the profile in hand.
// Returns true if they changed. A calculator error never blocks the user's
// edit: the old targets stay and the error is logged.
function refreshTargets(profile, at, userId, logger = console) {
    try {
        const next = computeTargets(profile, at);
        if (sameTargets(profile.targets, next)) return false;
        if (next) profile.targets = next;
        else delete profile.targets;
        return true;
    } catch (err) {
        logger.error(`[HealthProfile] targets not recalculated for user ${userId}: ${err.message}`);
        return false;
    }
}

// Weight pace consent, decided on the profile as it will be saved. Unsafe and
// not confirmed: throws (nothing is saved). Unsafe and confirmed: recorded on
// the goal. Safe: an old confirmation is dropped, so the next unsafe pace asks again.
// The calorie formula caps the pace either way; consent is about telling the user.
function applyPaceConsent(profile, at, acknowledged) {
    const rate = checkPace(profile, at);
    profile.goals = profile.goals || {};
    if (!rate.isUnsafe) {
        delete profile.goals.unsafePaceAcknowledged;
        return;
    }
    if (!acknowledged) throw new PaceConsentError(rate);
    profile.goals.unsafePaceAcknowledged = true;
}

function createProfileWriteService({ repo = mongoRepo, afterCommit = defaultAfterCommit, now = () => new Date() } = {}) {

    // Core transaction. mutate(profile, ctx) changes `profile` in place and
    // returns { sections: [...], changes: [history entries without user/source] }.
    async function write(userId, opts, mutate) {
        const { source, session: outerSession, expectedVersion } = opts;
        assertSource(source);

        const result = await repo.withTransaction(async (session) => {
            let stored = await repo.loadProfile(userId, session);
            let prevVersion = stored ? stored.version : null;
            let profile;

            if (stored) {
                profile = clone(stored);
            } else {
                // Not migrated yet: build from the legacy User so no fact is lost.
                const legacy = await repo.loadLegacyUser(userId, session);
                if (!legacy) throw new ProfileNotFoundError('User not found');
                profile = { _id: new mongoose.Types.ObjectId(), user: userId, version: 0, ...fromLegacyUser(legacy, 'migration', now()) };
            }

            if (expectedVersion !== undefined && expectedVersion !== null && stored && expectedVersion !== stored.version) {
                throw new VersionConflictError();
            }

            const ctxNow = now();
            const { sections: touched = [], changes = [], value } = await mutate(profile, { session, now: ctxNow }) || {};
            if (changes.length === 0 && stored) return { profile: stored, changed: false, value };
            const sections = [...touched];
            // A new weight pace above the safe cap needs the user's OK (rolls the write back).
            if (changes.some((c) => PACE_FIELDS.includes(c.field))) applyPaceConsent(profile, ctxNow, opts.acknowledgeUnsafe === true);
            // Derived targets follow the facts saved in this same write.
            if (refreshTargets(profile, ctxNow, userId)) sections.push('targets');
            // Built from legacy data just now: record that in the audit log too.
            if (!stored && !changes.some((c) => c.action === 'create')) {
                changes.unshift({ field: '*', action: 'create', newValue: null });
            }

            profile.version = (profile.version || 0) + 1;
            const toSave = validated(profile);
            await repo.saveProfile(toSave, prevVersion, session);
            await repo.patchUser(userId, toLegacyPatch(toSave, sections), session);
            await repo.insertHistory(changes.map((c) => ({
                ...c,
                user: userId,
                source,
                profileVersion: toSave.version,
            })), session);

            return { profile: toSave, changed: true, sections, value };
        }, outerSession);

        if (result.changed && !outerSession) await afterCommit(userId, result.sections, result.profile);
        return result;
    }

    // ── public API ─────────────────────────────────────────────────────────

    // Signup: User document already holds the onboarding profile; this creates
    // the matching HealthProfile. Pass the signup transaction's session.
    async function createFromOnboarding(userId, legacyUser, { session, source = 'manual' } = {}) {
        return write(userId, { source, session }, async (profile, ctx) => {
            if (profile.version !== 0) throw new VersionConflictError(); // already exists: never overwrite
            Object.assign(profile, fromLegacyUser(legacyUser, source, ctx.now));
            return {
                sections: [], // User already has this data; nothing to mirror
                changes: [{ field: '*', action: 'create', newValue: fromLegacyUser(legacyUser, source, ctx.now) }],
            };
        });
    }

    // Lazily creates the profile from legacy data if it doesn't exist yet.
    async function ensureProfile(userId, { session } = {}) {
        return write(userId, { source: 'migration', session }, async (profile) => {
            // A version of 0 means it was just built from the legacy user.
            if (profile.version !== 0) return { changes: [] };
            return { sections: [], changes: [{ field: '*', action: 'create', newValue: null }] };
        });
    }

    async function updateSection(userId, section, data, opts = {}) {
        assertScalar(section);
        return updateSections(userId, { [section]: data }, opts);
    }

    // Several scalar sections in one transaction, one version bump
    // (e.g. a health goal sets basic.age + body.heightCm/weightKg together).
    // A value of null or '' unsets the field.
    // acknowledgeUnsafe: the user confirmed a weight pace above the safe cap (422 otherwise).
    async function updateSections(userId, sectionsData, { source, verified = true, session, expectedVersion, acknowledgeUnsafe } = {}) {
        if (!sectionsData || typeof sectionsData !== 'object' || Array.isArray(sectionsData)) {
            throw new ProfileInputError('sections must be an object');
        }
        const entries = Object.entries(sectionsData);
        if (!entries.length) throw new ProfileInputError('Nothing to update');
        for (const [section, data] of entries) {
            assertScalar(section);
            if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ProfileInputError('data must be an object');
            const unknown = Object.keys(data).filter((k) => !SCALAR_KEYS[section].includes(k));
            if (unknown.length) throw new ProfileInputError(`Unknown fields for ${section}: ${unknown.join(', ')}`);
            const serverOnly = Object.keys(data).filter((k) => (SERVER_ONLY_FIELDS[section] || []).includes(k));
            if (serverOnly.length) throw new ProfileInputError(`Set by the server, not allowed: ${serverOnly.join(', ')}`);
            if (section === 'goals' && isSet(data.targetDate) && isSet(data.paceKgPerWeek)) {
                throw new ProfileInputError('Send either targetDate or paceKgPerWeek, not both');
            }
        }

        return write(userId, { source, session, expectedVersion, acknowledgeUnsafe }, async (profile, ctx) => {
            const sections = [];
            const changes = [];
            for (const [section, data] of entries) {
                const current = profile[section] || {};
                let touched = false;
                for (const [key, value] of Object.entries(data)) {
                    const next = value === null || value === '' ? undefined : value;
                    if (same(current[key], next)) continue;
                    changes.push({ field: `${section}.${key}`, action: 'set', oldValue: clone(current[key]), newValue: clone(next) });
                    if (next === undefined) delete current[key];
                    else current[key] = next;
                    touched = true;
                }
                // Pace and target date say the same thing (how fast): the one just set wins,
                // the other is cleared, so the profile never shows a pace the formula ignores.
                if (section === 'goals') {
                    for (const [setKey, otherKey] of [['paceKgPerWeek', 'targetDate'], ['targetDate', 'paceKgPerWeek']]) {
                        if (!isSet(data[setKey]) || current[otherKey] === undefined) continue;
                        changes.push({ field: `goals.${otherKey}`, action: 'set', oldValue: clone(current[otherKey]), newValue: undefined });
                        delete current[otherKey];
                        touched = true;
                    }
                }
                if (!touched) continue;
                current.meta = { source, verified, updatedAt: ctx.now };
                profile[section] = current;
                sections.push(section);
            }
            return { sections, changes };
        });
    }

    // Adds an item; if one with the same key (e.g. allergen) exists, updates it
    // instead so chat can't create duplicates. Returns the item id as `value`.
    async function addItem(userId, section, item, { source, verified = true, session, expectedVersion } = {}) {
        assertList(section);
        const keyField = ITEM_KEY[section];
        if (!item || !String(item[keyField] || '').trim()) throw new ProfileInputError(`${keyField} is required`);

        return write(userId, { source, session, expectedVersion }, async (profile, ctx) => {
            const listObj = profile[section] || { state: 'missing', items: [] };
            const existing = listObj.items.find((i) => norm(i[keyField]) === norm(item[keyField]));
            const fields = { ...item };
            delete fields._id;

            if (existing) {
                const before = clone(existing);
                // Same item said in another case ("peanut" vs "Peanut"): keep the
                // stored spelling, so a repeat mention is not a change.
                delete fields[keyField];
                Object.assign(existing, fields, { source, verified, updatedAt: ctx.now });
                if (same({ ...before, updatedAt: null }, { ...existing, updatedAt: null })) return { changes: [], value: existing._id };
                profile[section] = listObj;
                return {
                    sections: [section],
                    changes: [{ field: section, action: 'update_item', itemId: existing._id, oldValue: before, newValue: clone(existing) }],
                    value: existing._id,
                };
            }

            const newItem = { _id: new mongoose.Types.ObjectId(), ...fields, source, verified, updatedAt: ctx.now };
            const prevState = listObj.state;
            listObj.items.push(newItem);
            listObj.state = 'has_items';
            profile[section] = listObj;
            return {
                sections: [section],
                changes: [{ field: section, action: 'add_item', itemId: newItem._id, oldValue: { state: prevState }, newValue: clone(newItem) }],
                value: newItem._id,
            };
        });
    }

    async function updateItem(userId, section, itemId, patch, { source, verified = true, session, expectedVersion } = {}) {
        assertList(section);
        return write(userId, { source, session, expectedVersion }, async (profile, ctx) => {
            const listObj = profile[section] || { items: [] };
            const existing = listObj.items.find((i) => String(i._id) === String(itemId));
            if (!existing) throw new ProfileNotFoundError(`${section} item not found`);
            const before = clone(existing);
            const fields = { ...patch };
            delete fields._id;
            Object.assign(existing, fields, { source, verified, updatedAt: ctx.now });
            return {
                sections: [section],
                changes: [{ field: section, action: 'update_item', itemId: existing._id, oldValue: before, newValue: clone(existing) }],
            };
        });
    }

    async function removeItem(userId, section, itemId, { source, session, expectedVersion } = {}) {
        assertList(section);
        return write(userId, { source, session, expectedVersion }, async (profile) => {
            const listObj = profile[section] || { items: [] };
            const idx = listObj.items.findIndex((i) => String(i._id) === String(itemId));
            if (idx === -1) throw new ProfileNotFoundError(`${section} item not found`);
            const [removed] = listObj.items.splice(idx, 1);
            const prevState = listObj.state;
            // Deleting the last item is not the same as "I have none", so the coach may ask again.
            if (listObj.items.length === 0) listObj.state = 'missing';
            profile[section] = listObj;
            return {
                sections: [section],
                changes: [{ field: section, action: 'remove_item', itemId: removed._id, oldValue: { ...clone(removed), _prevState: prevState }, newValue: null }],
            };
        });
    }

    // "I have no allergies". Refused while items exist so a stray "no" in chat
    // can't wipe real allergies; the user removes them explicitly instead.
    async function markNone(userId, section, { source, session, expectedVersion } = {}) {
        assertList(section);
        return write(userId, { source, session, expectedVersion }, async (profile) => {
            const listObj = profile[section] || { state: 'missing', items: [] };
            if (listObj.items.length) throw new ProfileInputError(`${section} has items; remove them before marking none`);
            if (listObj.state === 'none') return { changes: [] };
            const prevState = listObj.state;
            listObj.state = 'none';
            profile[section] = listObj;
            return {
                sections: [section],
                changes: [{ field: section, action: 'mark_none', oldValue: { state: prevState }, newValue: { state: 'none' } }],
            };
        });
    }

    // Reverts one change. Only the latest change still in effect for that field
    // can be undone, so an undo never silently discards a newer edit.
    async function undo(userId, historyId, { source = 'manual', session } = {}) {
        // An undo goes back to a goal the user already saw (and confirmed, if its pace was unsafe).
        return write(userId, { source, session, acknowledgeUnsafe: true }, async (profile, ctx) => {
            const entry = await repo.loadHistory(userId, historyId, ctx.session);
            if (!entry) throw new ProfileNotFoundError('Change not found');
            if (entry.undoneAt || entry.action === 'undo' || entry.action === 'create') {
                throw new ProfileInputError('This change cannot be undone');
            }
            const latest = await repo.latestActiveHistory(userId, entry.field, ctx.session);
            if (!latest || String(latest._id) !== String(entry._id)) {
                throw new ProfileInputError('A newer change exists for this field; undo that first');
            }

            const [section, key] = entry.field.split('.');
            const listObj = profile[section];
            switch (entry.action) {
                case 'set': {
                    profile[section] = profile[section] || {};
                    if (entry.oldValue === undefined || entry.oldValue === null) delete profile[section][key];
                    else profile[section][key] = entry.oldValue;
                    break;
                }
                case 'add_item': {
                    listObj.items = listObj.items.filter((i) => String(i._id) !== String(entry.itemId));
                    listObj.state = listObj.items.length ? 'has_items' : (entry.oldValue?.state || 'missing');
                    break;
                }
                case 'update_item': {
                    const i = listObj.items.findIndex((x) => String(x._id) === String(entry.itemId));
                    if (i === -1) throw new ProfileNotFoundError('Item no longer exists');
                    listObj.items[i] = entry.oldValue;
                    break;
                }
                case 'remove_item': {
                    const { _prevState, ...item } = entry.oldValue;
                    listObj.items.push(item);
                    listObj.state = 'has_items';
                    break;
                }
                case 'mark_none': {
                    listObj.state = entry.oldValue?.state || 'missing';
                    break;
                }
                default:
                    throw new ProfileInputError('This change cannot be undone');
            }

            await repo.markUndone(entry._id, ctx.session);
            return {
                sections: [section],
                changes: [{ field: entry.field, action: 'undo', itemId: entry.itemId, undoOf: entry._id, oldValue: entry.newValue, newValue: entry.oldValue }],
            };
        });
    }

    // Old clients (profile edit API used by app versions before the
    // /api/health-profile move) write User.profile directly. This brings those
    // edits into HealthProfile, field by field, AFTER the legacy save:
    //   - a section is touched only if its legacy values differ from what the
    //     mirror of the current profile would write (so nothing changes when
    //     the old app just re-sends what it was shown),
    //   - list items are matched by their mirrored form, so details the legacy
    //     copy can't hold (severity, dose split, diagnosedYear) survive,
    //   - items the mirror never shows (resolved conditions, stopped medicines)
    //     and fields with no legacy copy are kept,
    //   - lossy values keep their detail when unchanged (smoking "never" stays
    //     "never" while the legacy boolean is still false).
    // Idempotent and self-healing: any earlier drift is fixed by the next call.
    // `legacy`: the old-app profile as the request left it ({ profile }). Needed once
    // HEALTH_PROFILE_ONLY=true: User no longer stores the health keys, so reading
    // them back would look like every fact was removed.
    async function syncFromLegacy(userId, { source = 'manual', session, legacy: given } = {}) {
        assertSource(source);
        // Safety net: with HEALTH_PROFILE_ONLY=true the stored User holds no health
        // keys, so a sync from it would delete every fact. Only a given profile counts.
        if (!given && process.env.HEALTH_PROFILE_ONLY === 'true') {
            return { changed: false, sections: [], skipped: 'health_profile_only' };
        }
        return write(userId, { source, session }, async (profile, ctx) => {
            const legacy = given || await repo.loadLegacyUser(userId, ctx.session);
            if (!legacy) throw new ProfileNotFoundError('User not found');
            const candidate = fromLegacyUser(legacy, source, ctx.now);
            const sections = [];
            const changes = [];

            for (const section of MIRRORED_SECTIONS) {
                const mirror = mirrorValues(profile, section);
                const changedPaths = Object.keys(mirror).filter((p) => !legacyEqual(mirror[p], getPath(legacy, p)));
                if (!changedPaths.length) continue;

                if (SCALAR_SECTIONS.includes(section)) {
                    const current = profile[section] || {};
                    let touched = false;
                    for (const [key, legacyPath] of Object.entries(SCALAR_LEGACY_PATHS[section])) {
                        if (!changedPaths.some((p) => p === legacyPath || p.startsWith(`${legacyPath}.`))) continue;
                        let next = candidate[section]?.[key];
                        // Goals the onboarding list can't hold (from chat) are kept.
                        if (section === 'goals' && key === 'primary') {
                            const custom = (current.primary || []).filter((g) => !ONBOARDING_GOALS.includes(g));
                            next = [...(next || []), ...custom];
                            if (!next.length) next = undefined;
                        }
                        if (same(current[key], next)) continue;
                        changes.push({ field: `${section}.${key}`, action: 'set', oldValue: clone(current[key]), newValue: clone(next) });
                        if (next === undefined) delete current[key];
                        else current[key] = next;
                        touched = true;
                    }
                    if (touched) {
                        current.meta = { source, verified: true, updatedAt: ctx.now };
                        profile[section] = current;
                        sections.push(section);
                    }
                    // Not touched = legacy differs only in its own layout (e.g. a
                    // condition repeated in another legacy field). Readers union
                    // those fields, so it is left as is.
                    continue;
                }
                const changesBefore = changes.length;

                // List section: merge by mirrored form.
                const cur = profile[section] || { state: 'missing', items: [] };
                const cand = candidate[section] || { state: 'missing', items: [] };
                const hidden = cur.items.filter((i) => !isMirrored(section, i));
                const shown = cur.items.filter((i) => isMirrored(section, i));
                const byKey = new Map(shown.map((i) => [mirrorKey(section, i), i]));
                const used = new Set();
                const next = [...hidden];
                const prevState = cur.state;
                for (const c of cand.items) {
                    const k = mirrorKey(section, c);
                    if (!k || used.has(k)) continue;
                    used.add(k);
                    const existing = byKey.get(k);
                    if (existing) {
                        next.push(existing);
                    } else {
                        const item = { _id: new mongoose.Types.ObjectId(), ...c };
                        next.push(item);
                        changes.push({ field: section, action: 'add_item', itemId: item._id, oldValue: { state: prevState }, newValue: clone(item) });
                    }
                }
                for (const old of shown) {
                    if (used.has(mirrorKey(section, old))) continue;
                    changes.push({ field: section, action: 'remove_item', itemId: old._id, oldValue: { ...clone(old), _prevState: prevState }, newValue: null });
                }
                const state = next.length
                    ? 'has_items'
                    : (cand.state === 'none' || prevState === 'none') ? 'none' : 'missing';
                if (state === 'none' && prevState !== 'none' && !next.length) {
                    changes.push({ field: section, action: 'mark_none', oldValue: { state: prevState }, newValue: { state: 'none' } });
                }
                if (changes.length === changesBefore && state === prevState) continue;
                profile[section] = { ...cur, state, items: next };
                sections.push(section);
            }

            return { sections, changes };
        });
    }

    // Recalculates `targets` without any other change (a formula / default
    // change, e.g. the "maintain" default of 1 Dec). Same write path: version
    // bump, history entry (not undoable), copies + today's summary after commit.
    async function recalculateTargets(userId, { source = 'migration', session } = {}) {
        return write(userId, { source, session }, async (profile, ctx) => {
            const next = computeTargets(profile, ctx.now);
            if (sameTargets(profile.targets, next)) return { changes: [] };
            return { changes: [{ field: 'targets', action: 'recalculate', oldValue: clone(profile.targets), newValue: clone(next) }] };
        });
    }

    // Out-of-range markers from the user's own reports (services/labFindings.js
    // builds them). Derived like `targets`: only this writes it; it never
    // touches conditions, goals or medicines. No write when nothing moved.
    async function setLabFindings(userId, findings, { source = 'report', session } = {}) {
        const { sameFindings } = require('./labFindings');
        return write(userId, { source, session }, async (profile, ctx) => {
            const next = { items: findings?.items || [], latestReportDate: findings?.latestReportDate || undefined, computedAt: ctx.now };
            if (sameFindings(profile.labFindings, next)) return { changes: [] };
            const old = profile.labFindings;
            profile.labFindings = next;
            return {
                sections: ['labFindings'],
                changes: [{ field: 'labFindings', action: 'recalculate', oldValue: (old?.items || []).map((i) => i.key), newValue: next.items.map((i) => i.key) }],
            };
        });
    }

    // Home BP / sugar / HbA1c summary (services/vitalFindings.js builds it).
    // Derived like labFindings; no write when nothing moved.
    async function setVitalFindings(userId, findings, { source = 'manual', session } = {}) {
        const { sameVitals } = require('./vitalFindings');
        return write(userId, { source, session }, async (profile, ctx) => {
            const next = { ...findings, computedAt: ctx.now };
            if (sameVitals(profile.vitalFindings, next)) return { changes: [] };
            const status = (f) => ['bp', 'fastingSugar', 'hba1c'].map((k) => (f?.[k] ? `${k}:${f[k].status}` : null)).filter(Boolean);
            const old = profile.vitalFindings;
            profile.vitalFindings = next;
            return {
                sections: ['vitalFindings'],
                changes: [{ field: 'vitalFindings', action: 'recalculate', oldValue: status(old), newValue: status(next) }],
            };
        });
    }

    return { createFromOnboarding, ensureProfile, updateSection, updateSections, addItem, updateItem, removeItem, markNone, undo, syncFromLegacy, recalculateTargets, setLabFindings, setVitalFindings };
}

// Sections whose change can move a goal number.
const GOAL_INPUT_SECTIONS = ['goals', 'targets', 'basic', 'body', 'lifestyle', 'conditions', 'diabetes'];

// Clears what was derived from the old profile and, with GOALS_IN_PROFILE=true,
// copies the goal to the old stores (goalProjection). Never throws: the write
// has already committed, and caches expire on their own. Callers that write in
// their own transaction call this (invalidateProfileCaches) after THEIR commit,
// without sections / profile: then the goal is copied from the stored profile.
async function defaultAfterCommit(userId, sections, profile) {
    if (!sections || sections.some((s) => GOAL_INPUT_SECTIONS.includes(s))) {
        const projection = require('./goalProjection');
        await projection.projectGoals(userId, { profile });
        // Calories / macros changed: today's nutrition summary shows the new goal now, not after the next log.
        if (!sections || sections.includes('targets')) await projection.refreshTodaySummary(userId);
    }
    try {
        require('../../../utils/userCache').invalidate(userId);
        require('./profileReadService').invalidateProfileCache(userId);
        const cache = require('../../../utils/cache');
        const { invalidateUserHealthCache } = require('../../../utils/cacheKeys');
        await Promise.all([
            cache.deletePattern(`profile:ctx:${userId}:*`),
            invalidateUserHealthCache(userId),
            // Exercise calories / age targets read these (exerciseController, 15 min):
            // a new weight or date of birth counts from the next log, not 15 min later.
            cache.delete(`user_weight:${userId}`),
            cache.delete(`user_age:${userId}`),
        ]);
    } catch (err) {
        console.error('[HealthProfile] cache invalidation failed:', err.message);
    }
}

module.exports = {
    ...createProfileWriteService(),
    createProfileWriteService,
    // For callers that pass their own session: run this after THEIR commit.
    invalidateProfileCaches: defaultAfterCommit,
    ProfileInputError,
    ProfileNotFoundError,
    PaceConsentError,
    VersionConflictError,
};
