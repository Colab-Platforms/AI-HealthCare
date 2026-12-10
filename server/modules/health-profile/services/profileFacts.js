// Small pure readers of HealthProfile facts, shared by the read side
// (profileContextService) and the write side (goalTargets, run inside
// ProfileWriteService). Kept here so neither side imports the other.

// Age from date of birth (exact, UTC) or the stored age.
function ageFrom(basic, now = new Date()) {
    if (basic?.dateOfBirth) {
        const dob = new Date(basic.dateOfBirth);
        if (!Number.isNaN(dob.getTime())) {
            let age = now.getUTCFullYear() - dob.getUTCFullYear();
            const beforeBirthday = now.getUTCMonth() < dob.getUTCMonth()
                || (now.getUTCMonth() === dob.getUTCMonth() && now.getUTCDate() < dob.getUTCDate());
            if (beforeBirthday) age -= 1;
            if (age >= 0 && age <= 120) return age;
        }
    }
    return basic?.age ?? null;
}

// Diabetic for calorie / carb targets: a diabetes condition that is not
// resolved, or diabetes details filled in. Same test the goal used on the
// legacy profile (healthGoalService.isDiabeticProfile), "Prediabetes" included.
function isDiabetic(profile = {}) {
    if (profile.diabetes?.type) return true;
    return (profile.conditions?.items || []).some((c) => /diabet/i.test(String(c?.name || '')) && c.status !== 'resolved');
}

module.exports = { ageFrom, isDiabetic };
