// Health Profile: everything the app knows about the user's health, in one
// place, on the new single-source API (/api/health-profile). Every write
// returns the fresh profile + version + completeness, so there is no second GET.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import { ArrowLeft, UserRound, Ruler, Target, Stethoscope, Activity, Utensils, Dumbbell, Bot, HeartPulse, ChevronRight, Loader2, Pencil, RefreshCw } from "lucide-react";
import api from "../services/api";
import SEO from "../hooks/useSEO";
import { SCALAR_SECTIONS, LIST_SECTIONS, GOAL_FIELDS, GROUPS, groupForField } from "../components/healthProfile/healthProfileConfig";
import { ScalarSection, ListSection, TargetsCard, ConsentDialog, Card, FieldInput, displayValue, toApiValue } from "../components/healthProfile/HealthProfileParts";

const ICONS = { basic: UserRound, body: Ruler, lifestyle: Activity, diet: Utensils, fitness: Dumbbell, diabetes: HeartPulse, coachPreferences: Bot };
const LIST_ICON = Stethoscope;
const isDiabetic = (p) => (p?.conditions?.items || []).some((c) => /diabet/i.test(c.name || "") && c.status !== "resolved");

// ── completeness ring ───────────────────────────────────────────────────────

function Ring({ percent = 0 }) {
  const r = 30;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 72 72" className="w-20 h-20 -rotate-90" aria-label={`Profile ${percent}% complete`}>
      <circle cx="36" cy="36" r={r} fill="none" stroke="currentColor" strokeWidth="7" className="text-slate-100" />
      <circle cx="36" cy="36" r={r} fill="none" stroke="currentColor" strokeWidth="7" strokeLinecap="round"
        className="text-emerald-500 transition-all duration-700" strokeDasharray={c} strokeDashoffset={c * (1 - percent / 100)} />
      <text x="36" y="36" textAnchor="middle" dominantBaseline="central" className="rotate-90 origin-center fill-slate-900 text-[15px] font-black">{percent}%</text>
    </svg>
  );
}

// ── goals card (pace OR target date, consent) ──────────────────────────────

const GOAL_BLOCKS = [
  { id: "why", title: "What you want" },
  { id: "weight", title: "Weight" },
  { id: "fitness", title: "Fitness" },
  { id: "daily", title: "Daily" },
];

function GoalsCard({ goals = {}, onSave, readOnly }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({});
  const [timing, setTiming] = useState("date"); // 'date' | 'pace'
  const [saving, setSaving] = useState(false);
  const all = Object.values(GOAL_FIELDS).flat();
  const visible = (fields, d) => fields.filter((f) => !f.showIf || f.showIf(d));

  const start = () => {
    const f = {};
    for (const field of all) f[field.key] = goals[field.key] ?? (["multiselect", "tags"].includes(field.type) ? [] : "");
    f.targetDate = goals.targetDate ? String(goals.targetDate).slice(0, 10) : "";
    f.paceKgPerWeek = goals.paceKgPerWeek ?? "";
    setTiming(goals.paceKgPerWeek != null && !goals.targetDate ? "pace" : "date");
    setForm(f);
    setEditing(true);
  };

  const buildPatch = () => {
    const patch = {};
    for (const field of all) {
      const next = toApiValue(field, form[field.key]);
      const prev = goals[field.key] ?? null;
      if (JSON.stringify(prev) !== JSON.stringify(next) && !(prev == null && (next == null || (Array.isArray(next) && !next.length)))) patch[field.key] = next;
    }
    // Pace and target date both mean "how fast": the server takes one at a time.
    const moving = form.weightDirection && form.weightDirection !== "maintain";
    if (moving && timing === "date") {
      const d = form.targetDate || null;
      if (d !== (goals.targetDate ? String(goals.targetDate).slice(0, 10) : null)) patch.targetDate = d;
    } else if (moving && timing === "pace") {
      const p = form.paceKgPerWeek === "" ? null : Number(form.paceKgPerWeek);
      if (p !== (goals.paceKgPerWeek ?? null)) patch.paceKgPerWeek = p;
    }
    return patch;
  };

  const save = async () => {
    const patch = buildPatch();
    if (!Object.keys(patch).length) return setEditing(false);
    setSaving(true);
    const ok = await onSave(patch);
    setSaving(false);
    if (ok) setEditing(false);
  };

  const summary = GOAL_BLOCKS.map((b) => ({
    ...b,
    rows: visible(GOAL_FIELDS[b.id], goals).filter((f) => displayValue(f, goals[f.key]) != null).map((f) => [f.label, displayValue(f, goals[f.key])]),
  }));
  if (goals.targetDate) summary[1].rows.push(["Target date", new Date(goals.targetDate).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })]);
  if (goals.paceKgPerWeek != null) summary[1].rows.push(["Pace", `${goals.paceKgPerWeek} kg/week`]);
  const hasAny = summary.some((b) => b.rows.length);

  return (
    <Card title="Goals" icon={Target} subtitle="Your calories, steps, sleep and water targets come from here."
      action={!editing && !readOnly && (
        <button type="button" onClick={start} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 shrink-0">
          <Pencil className="w-3.5 h-3.5" />{hasAny ? "Edit" : "Set goals"}
        </button>
      )}>
      {editing ? (
        <div className="space-y-6">
          {GOAL_BLOCKS.map((b) => (
            <div key={b.id}>
              <p className="text-xs font-black text-slate-900 mb-3">{b.title}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {visible(GOAL_FIELDS[b.id], form).map((field) => (
                  <label key={field.key} className={`block ${field.type === "multiselect" ? "sm:col-span-2" : ""}`}>
                    <span className="block text-[11px] font-black uppercase tracking-widest text-slate-400 mb-1.5">{field.label}</span>
                    <FieldInput field={field} value={form[field.key]} onChange={(v) => setForm((s) => ({ ...s, [field.key]: v }))} />
                    {field.hint && <span className="block text-[11px] text-slate-400 mt-1">{field.hint}</span>}
                  </label>
                ))}
                {b.id === "weight" && form.weightDirection && form.weightDirection !== "maintain" && (
                  <div className="sm:col-span-2">
                    <span className="block text-[11px] font-black uppercase tracking-widest text-slate-400 mb-1.5">How fast</span>
                    <div className="inline-flex rounded-xl bg-slate-100 p-1 mb-2">
                      {[["date", "By a date"], ["pace", "Kg per week"]].map(([v, l]) => (
                        <button key={v} type="button" onClick={() => setTiming(v)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold ${timing === v ? "bg-white shadow text-slate-900" : "text-slate-500"}`}>{l}</button>
                      ))}
                    </div>
                    {timing === "date" ? (
                      <input type="date" min={new Date().toISOString().slice(0, 10)} value={form.targetDate}
                        onChange={(e) => setForm((s) => ({ ...s, targetDate: e.target.value }))}
                        className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2.5 text-sm font-semibold" />
                    ) : (
                      <FieldInput field={{ type: "number", unit: "kg/wk", min: 0.1, max: 2, step: 0.05 }} value={form.paceKgPerWeek}
                        onChange={(v) => setForm((s) => ({ ...s, paceKgPerWeek: v }))} />
                    )}
                    <p className="text-[11px] text-slate-400 mt-1">Pick one. A safe pace is about 0.25–1 kg a week.</p>
                  </div>
                )}
              </div>
            </div>
          ))}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditing(false)} disabled={saving} className="px-4 py-2 rounded-xl text-sm font-bold text-slate-600 hover:bg-slate-100">Cancel</button>
            <button type="button" onClick={save} disabled={saving} className="inline-flex items-center gap-2 px-5 py-2 rounded-xl text-sm font-black text-white bg-slate-900 disabled:opacity-40">
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}Save
            </button>
          </div>
        </div>
      ) : hasAny ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {summary.filter((b) => b.rows.length).map((b) => (
            <div key={b.id} className="rounded-2xl bg-slate-50/70 border border-slate-100 p-4">
              <p className="text-[11px] font-black uppercase tracking-widest text-slate-400 mb-2">{b.title}</p>
              <dl className="space-y-1.5">
                {b.rows.map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3 text-sm"><dt className="text-slate-500">{k}</dt><dd className="font-bold text-slate-800 text-right">{v}</dd></div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-sm text-slate-400">No goals yet. Set one to get your daily targets.</p>
      )}
    </Card>
  );
}

// ── page ───────────────────────────────────────────────────────────────────

export default function HealthProfile() {
  const navigate = useNavigate();
  const [state, setState] = useState({ loading: true, error: null, profile: null, version: 0, readOnly: false, completeness: null });
  const [consent, setConsent] = useState(null); // { info, retry }
  const [consentSaving, setConsentSaving] = useState(false);
  const [active, setActive] = useState(GROUPS[0].id);
  const versionRef = useRef(0);
  const sectionRefs = useRef({});

  const apply = useCallback((data) => {
    versionRef.current = data.version ?? versionRef.current;
    setState((s) => ({
      ...s, loading: false, error: null,
      profile: data.profile ?? s.profile,
      version: data.version ?? s.version,
      readOnly: data.readOnly ?? s.readOnly,
      completeness: data.completeness ?? s.completeness,
    }));
  }, []);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get("health-profile", { skipAutoLogout: true });
      apply(data);
    } catch (err) {
      setState((s) => ({ ...s, loading: false, error: err.response?.data?.message || "Could not load your health profile." }));
    }
  }, [apply]);

  useEffect(() => { load(); }, [load]);

  // One wrapper for every write: version lock, 409 reload, 422 consent, toasts.
  const write = useCallback(async (request, { successMessage = "Saved", acknowledgeUnsafe = false } = {}) => {
    try {
      const { data } = await request({ version: versionRef.current, ...(acknowledgeUnsafe ? { acknowledgeUnsafe: true } : {}) });
      apply(data);
      if (data.changed !== false) toast.success(successMessage);
      return true;
    } catch (err) {
      const status = err.response?.status;
      const body = err.response?.data || {};
      if (status === 409) {
        toast.error("Your profile changed somewhere else (maybe the coach). Reloaded, please try again.");
        await load();
      } else if (status === 422 && body.requiresConsent) {
        return new Promise((resolve) => setConsent({ info: body, retry: () => write(request, { successMessage, acknowledgeUnsafe: true }).then(resolve), cancel: () => resolve(false) }));
      } else if (status === 429) {
        toast.error("Too many changes at once. Please wait a minute.");
      } else {
        toast.error(body.message || "Could not save. Please try again.");
      }
      return false;
    }
  }, [apply, load]);

  const listApi = useMemo(() => ({
    addItem: (section, item) => write((v) => api.post(`health-profile/${section}/items`, { item, ...v }), { successMessage: "Added" }),
    updateItem: (section, id, data) => write((v) => api.patch(`health-profile/${section}/items/${id}`, { data, ...v })),
    removeItem: (section, id) => write((v) => api.delete(`health-profile/${section}/items/${id}`, { data: v }), { successMessage: "Removed" }),
    markNone: (section) => write((v) => api.post(`health-profile/${section}/none`, v), { successMessage: "Noted" }),
  }), [write]);
  const saveSection = (section) => (data) => write((v) => api.patch(`health-profile/${section}`, { data, ...v }));

  // Sticky chips follow the scroll.
  useEffect(() => {
    if (!state.profile) return undefined;
    const obs = new IntersectionObserver((entries) => {
      const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (top) setActive(top.target.dataset.group);
    }, { rootMargin: "-120px 0px -60% 0px" });
    Object.values(sectionRefs.current).forEach((el) => el && obs.observe(el));
    return () => obs.disconnect();
  }, [state.profile]);

  const jump = (id) => {
    setActive(id);
    sectionRefs.current[id]?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const { loading, error, profile, readOnly, completeness } = state;

  if (loading) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-10 space-y-4">
        {[0, 1, 2].map((i) => <div key={i} className="h-40 rounded-3xl bg-slate-100 animate-pulse" />)}
      </div>
    );
  }
  if (error) {
    return (
      <div className="max-w-md mx-auto px-4 py-20 text-center">
        <p className="text-slate-600 font-semibold">{error}</p>
        <button type="button" onClick={() => { setState((s) => ({ ...s, loading: true })); load(); }} className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-bold">
          <RefreshCw className="w-4 h-4" />Try again
        </button>
      </div>
    );
  }

  const next = completeness?.next;
  const showDiabetes = isDiabetic(profile) || Object.keys(profile?.diabetes || {}).some((k) => k !== "meta");

  return (
    <div className="max-w-3xl mx-auto px-4 pb-28 pt-4 md:pt-8">
      <SEO pageName="profile" />

      {/* Header */}
      <div className="flex items-center gap-3 mb-5">
        <button type="button" onClick={() => navigate(-1)} className="p-2 -ml-2 rounded-xl hover:bg-slate-100" aria-label="Back"><ArrowLeft className="w-5 h-5" /></button>
        <div>
          <h1 className="text-2xl font-black text-slate-900 tracking-tight">Health Profile</h1>
          <p className="text-xs text-slate-500">Your coach, meal plans and reminders use this to keep advice right for you.</p>
        </div>
      </div>

      {readOnly && (
        <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Some of your older profile data needs a fix before it can be edited here. You can still view it.
        </div>
      )}

      {/* Completeness */}
      <section className="rounded-3xl bg-white border border-slate-100 shadow-sm p-5 mb-4 flex items-center gap-4">
        <Ring percent={completeness?.percent ?? 0} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-black text-slate-900">{(completeness?.percent ?? 0) >= 100 ? "Your profile is complete" : "Complete your profile"}</p>
          {completeness?.missingCritical > 0 && <p className="text-xs text-rose-600 font-bold mt-0.5">{completeness.missingCritical} important detail{completeness.missingCritical > 1 ? "s" : ""} missing</p>}
          {next && (
            <button type="button" onClick={() => jump(groupForField(next.field))}
              className="mt-2 inline-flex items-center gap-1 text-xs font-black text-emerald-700 hover:text-emerald-800">
              Next: {next.label?.english || next.field}<ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </section>

      <div className="mb-4"><TargetsCard targets={profile?.targets} /></div>

      {/* Section chips */}
      <nav className="sticky top-0 z-20 -mx-4 px-4 py-3 bg-white/90 backdrop-blur-md mb-4 overflow-x-auto no-scrollbar">
        <div className="flex gap-2 w-max">
          {GROUPS.map((g) => (
            <button key={g.id} type="button" onClick={() => jump(g.id)}
              className={`px-3.5 py-2 rounded-full text-xs font-black whitespace-nowrap transition-colors ${active === g.id ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
              {g.label}
            </button>
          ))}
        </div>
      </nav>

      <div className="space-y-8">
        {GROUPS.map((g) => (
          <div key={g.id} ref={(el) => { sectionRefs.current[g.id] = el; }} data-group={g.id} className="scroll-mt-20 space-y-4">
            <h2 className="text-[11px] font-black uppercase tracking-[0.2em] text-slate-400 px-1">{g.label}</h2>
            {g.goals && <GoalsCard goals={profile?.goals || {}} onSave={saveSection("goals")} readOnly={readOnly} />}
            {(g.lists || []).map((name) => (
              <ListSection key={name} name={name} config={LIST_SECTIONS[name]} list={profile?.[name]} api={listApi} icon={LIST_ICON} readOnly={readOnly} />
            ))}
            {(g.scalars || []).filter((s) => s !== "diabetes" || showDiabetes).map((s) => (
              <ScalarSection key={s} config={SCALAR_SECTIONS[s]} data={profile?.[s] || {}} onSave={saveSection(s)} icon={ICONS[s]} readOnly={readOnly} />
            ))}
          </div>
        ))}
      </div>

      <ConsentDialog
        info={consent?.info}
        saving={consentSaving}
        onCancel={() => { consent?.cancel(); setConsent(null); }}
        onConfirm={async () => { setConsentSaving(true); const c = consent; setConsent(null); await c.retry(); setConsentSaving(false); }}
      />
    </div>
  );
}
