// Building blocks of the Health Profile page: inputs, read views, the scalar
// and list section cards, the targets card and the pace-consent dialog.
import { useState } from "react";
import { Pencil, Plus, Trash2, Check, X, Loader2, ShieldAlert, Lock, MessageCircle, Flame, Beef, Wheat, Droplet } from "lucide-react";

// ── value helpers ───────────────────────────────────────────────────────────

const isEmpty = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
const toDateInput = (v) => (v ? String(v).slice(0, 10) : "");
const fmtDate = (v) => (v ? new Date(v).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "");

export function displayValue(field, value) {
  if (isEmpty(value)) return null;
  switch (field.type) {
    case "date": return fmtDate(value);
    case "boolean": return value ? "Yes" : "No";
    case "select": return field.options?.find((o) => o.value === value)?.label || String(value);
    case "multiselect":
    case "tags": return (Array.isArray(value) ? value : [value]).map((v) => field.options?.find((o) => o.value === v)?.label || v).join(", ");
    case "number": return `${Math.round(Number(value) * 10) / 10}${field.unit ? ` ${field.unit}` : ""}`;
    default: return String(value);
  }
}

// Form state -> API value (numbers as numbers, "" -> null to clear).
export function toApiValue(field, raw) {
  if (field.type === "number" || field.type === "year") return raw === "" || raw === null || raw === undefined ? null : Number(raw);
  if (field.type === "boolean") return raw === "" || raw === null || raw === undefined ? null : Boolean(raw);
  if (field.type === "tags" || field.type === "multiselect") return Array.isArray(raw) ? raw : [];
  return raw === "" || raw === undefined ? null : raw;
}

const inputCls = "w-full bg-white border border-slate-200 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500";

// ── one input, by field type ────────────────────────────────────────────────

export function FieldInput({ field, value, onChange }) {
  const [draft, setDraft] = useState("");
  switch (field.type) {
    case "select":
      return (
        <select className={inputCls} value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">Not set</option>
          {field.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    case "multiselect": {
      const list = Array.isArray(value) ? value : [];
      return (
        <div className="flex flex-wrap gap-2">
          {field.options.map((o) => {
            const on = list.includes(o.value);
            return (
              <button key={o.value} type="button"
                onClick={() => onChange(on ? list.filter((x) => x !== o.value) : [...list, o.value])}
                className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${on ? "bg-emerald-600 border-emerald-600 text-white" : "bg-white border-slate-200 text-slate-600 hover:border-slate-300"}`}>
                {on && <Check className="inline w-3 h-3 mr-1 -mt-0.5" />}{o.label}
              </button>
            );
          })}
        </div>
      );
    }
    case "tags": {
      const list = Array.isArray(value) ? value : [];
      const add = () => {
        const t = draft.trim();
        if (t && !list.some((x) => x.toLowerCase() === t.toLowerCase())) onChange([...list, t]);
        setDraft("");
      };
      return (
        <div>
          {list.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-2">
              {list.map((t) => (
                <span key={t} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 text-xs font-bold text-slate-700">
                  {t}
                  <button type="button" onClick={() => onChange(list.filter((x) => x !== t))} className="text-slate-400 hover:text-rose-500" aria-label={`Remove ${t}`}><X className="w-3 h-3" /></button>
                </span>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <input className={inputCls} value={draft} placeholder="Type and press Enter"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
            <button type="button" onClick={add} className="px-3 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50" aria-label="Add"><Plus className="w-4 h-4" /></button>
          </div>
        </div>
      );
    }
    case "boolean":
      return (
        <div className="flex gap-2">
          {[[true, "Yes"], [false, "No"]].map(([v, l]) => (
            <button key={l} type="button" onClick={() => onChange(value === v ? null : v)}
              className={`px-4 py-2 rounded-xl text-xs font-bold border ${value === v ? "bg-emerald-600 border-emerald-600 text-white" : "bg-white border-slate-200 text-slate-600"}`}>{l}</button>
          ))}
        </div>
      );
    case "date":
      return <input type="date" className={inputCls} value={toDateInput(value)} max={new Date().toISOString().slice(0, 10)} onChange={(e) => onChange(e.target.value)} />;
    case "year":
      return <input type="number" inputMode="numeric" className={inputCls} value={value ?? ""} min={1900} max={new Date().getFullYear()} placeholder="YYYY" onChange={(e) => onChange(e.target.value)} />;
    case "number":
      return (
        <div className="relative">
          <input type="number" inputMode="decimal" className={`${inputCls} ${field.unit ? "pr-12" : ""}`} value={value ?? ""}
            min={field.min} max={field.max} step={field.step || 1} placeholder={field.placeholder}
            onChange={(e) => onChange(e.target.value)} />
          {field.unit && <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">{field.unit}</span>}
        </div>
      );
    default:
      return <input className={inputCls} value={value ?? ""} placeholder={field.placeholder} onChange={(e) => onChange(e.target.value)} />;
  }
}

function FieldRow({ field, children }) {
  return (
    <label className="block">
      <span className="block text-[11px] font-black uppercase tracking-widest text-slate-400 mb-1.5">
        {field.label}{field.required && <span className="text-rose-500"> *</span>}
      </span>
      {children}
      {field.hint && <span className="block text-[11px] text-slate-400 mt-1">{field.hint}</span>}
    </label>
  );
}

// ── card shell ──────────────────────────────────────────────────────────────

export function Card({ title, subtitle, icon: Icon, action, children, tone = "default" }) {
  return (
    <section className={`rounded-3xl border p-5 md:p-6 ${tone === "private" ? "bg-slate-50 border-slate-200" : "bg-white border-slate-100 shadow-sm"}`}>
      <div className="flex items-start justify-between gap-3 mb-4">
        <div className="flex items-center gap-2.5 min-w-0">
          {Icon && <Icon className="w-5 h-5 text-emerald-600 shrink-0" />}
          <div className="min-w-0">
            <h3 className="text-base font-black text-slate-900 truncate">{title}</h3>
            {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
          </div>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

const EditButton = ({ onClick, label = "Edit" }) => (
  <button type="button" onClick={onClick} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 shrink-0">
    <Pencil className="w-3.5 h-3.5" />{label}
  </button>
);

function SaveBar({ saving, onCancel, onSave, disabled }) {
  return (
    <div className="flex justify-end gap-2 pt-2">
      <button type="button" onClick={onCancel} disabled={saving} className="px-4 py-2 rounded-xl text-sm font-bold text-slate-600 hover:bg-slate-100">Cancel</button>
      <button type="button" onClick={onSave} disabled={saving || disabled}
        className="inline-flex items-center gap-2 px-5 py-2 rounded-xl text-sm font-black text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40">
        {saving && <Loader2 className="w-4 h-4 animate-spin" />}Save
      </button>
    </div>
  );
}

// ── scalar section (basic, body, lifestyle, diet, fitness, diabetes, coach) ──

export function ScalarSection({ config, data = {}, onSave, icon, readOnly }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);
  const visible = (d) => config.fields.filter((f) => !f.showIf || f.showIf(d));

  const start = () => {
    const f = {};
    for (const field of config.fields) f[field.key] = data?.[field.key] ?? (field.type === "tags" || field.type === "multiselect" ? [] : "");
    setForm(f);
    setEditing(true);
  };
  const save = async () => {
    // Only what changed: a PATCH of one field never resets another.
    const patch = {};
    for (const field of config.fields) {
      const next = toApiValue(field, form[field.key]);
      const prev = data?.[field.key] ?? null;
      const same = JSON.stringify(field.type === "date" && prev ? toDateInput(prev) : prev) === JSON.stringify(field.type === "date" && next ? toDateInput(next) : next)
        || (isEmpty(prev) && isEmpty(next));
      if (!same) patch[field.key] = next;
    }
    if (!Object.keys(patch).length) return setEditing(false);
    setSaving(true);
    const ok = await onSave(patch);
    setSaving(false);
    if (ok) setEditing(false);
  };

  const filled = visible(data || {}).filter((f) => !isEmpty(data?.[f.key]));
  return (
    <Card title={config.title} icon={icon} action={!editing && !readOnly && <EditButton onClick={start} label={filled.length ? "Edit" : "Add"} />}>
      {editing ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {visible(form).map((field) => (
              <div key={field.key} className={["tags", "multiselect"].includes(field.type) ? "sm:col-span-2" : ""}>
                <FieldRow field={field}>
                  <FieldInput field={field} value={form[field.key]} onChange={(v) => setForm((s) => ({ ...s, [field.key]: v }))} />
                </FieldRow>
              </div>
            ))}
          </div>
          <SaveBar saving={saving} onCancel={() => setEditing(false)} onSave={save} />
        </div>
      ) : filled.length ? (
        <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3">
          {filled.map((field) => (
            <div key={field.key} className={["tags", "multiselect"].includes(field.type) ? "col-span-2 sm:col-span-3" : ""}>
              <dt className="text-[11px] font-black uppercase tracking-widest text-slate-400">{field.label}</dt>
              <dd className="text-sm font-bold text-slate-800 mt-0.5 break-words">{displayValue(field, data[field.key])}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm text-slate-400">Nothing added yet.</p>
      )}
    </Card>
  );
}

// ── list section (conditions, medicines, allergies ...) ────────────────────

function ItemForm({ config, initial = {}, saving, onCancel, onSave }) {
  const [form, setForm] = useState(() => {
    const f = {};
    for (const field of config.fields) f[field.key] = initial[field.key] ?? field.default ?? "";
    return f;
  });
  const missingRequired = config.fields.some((f) => f.required && !String(form[f.key] ?? "").trim());
  const submit = () => {
    const item = {};
    for (const field of config.fields) {
      const v = toApiValue(field, form[field.key]);
      if (v !== null) item[field.key] = typeof v === "string" ? v.trim() : v;
    }
    onSave(item);
  };
  return (
    <div className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {config.fields.map((field) => (
          <FieldRow key={field.key} field={field}>
            <FieldInput field={field} value={form[field.key]} onChange={(v) => setForm((s) => ({ ...s, [field.key]: v }))} />
          </FieldRow>
        ))}
      </div>
      <SaveBar saving={saving} onCancel={onCancel} onSave={submit} disabled={missingRequired} />
    </div>
  );
}

const StateBadge = ({ state }) => {
  if (state === "none") return <span className="px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest bg-slate-100 text-slate-500">None</span>;
  if (state === "missing") return <span className="px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest bg-amber-50 text-amber-700">Not answered</span>;
  return null;
};

export function ListSection({ name, config, list = { state: "missing", items: [] }, api, icon, readOnly }) {
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [busy, setBusy] = useState(null); // 'add' | itemId | 'none'
  const [open, setOpen] = useState(!config.private);
  const items = list.items || [];

  const run = async (key, fn) => {
    setBusy(key);
    const ok = await fn();
    setBusy(null);
    return ok;
  };

  if (config.private && !open) {
    return (
      <Card title={config.title} icon={Lock} tone="private" subtitle="Private. Only used to keep advice gentle and safe."
        action={<button type="button" onClick={() => setOpen(true)} className="px-3 py-1.5 rounded-full text-xs font-bold text-slate-600 bg-white border border-slate-200">Show</button>}>
        <p className="text-sm text-slate-500">{items.length ? `${items.length} entr${items.length === 1 ? "y" : "ies"}` : list.state === "none" ? "Nothing to note" : "Not answered"}</p>
      </Card>
    );
  }

  return (
    <Card title={config.title} icon={config.private ? Lock : icon} tone={config.private ? "private" : "default"}
      subtitle={config.private ? "Private. Only used to keep advice gentle and safe." : undefined}
      action={!readOnly && !adding && (
        <button type="button" onClick={() => { setAdding(true); setEditingId(null); }} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 shrink-0">
          <Plus className="w-3.5 h-3.5" />Add
        </button>
      )}>
      <div className="space-y-2">
        {items.map((item) => (
          editingId === item._id ? (
            <ItemForm key={item._id} config={config} initial={item} saving={busy === item._id}
              onCancel={() => setEditingId(null)}
              onSave={async (data) => { if (await run(item._id, () => api.updateItem(name, item._id, data))) setEditingId(null); }} />
          ) : (
            <div key={item._id} className={`flex items-center gap-3 rounded-2xl px-4 py-3 border ${config.danger?.(item) ? "border-rose-200 bg-rose-50/50" : "border-slate-100 bg-slate-50/60"}`}>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-black text-slate-900">{item[config.key]}</span>
                  {config.danger?.(item) && <ShieldAlert className="w-4 h-4 text-rose-500" aria-label="Severe" />}
                  {item.verified === false && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-indigo-50 text-indigo-600" title="Saved from a coach chat">
                      <MessageCircle className="w-3 h-3" />From chat
                    </span>
                  )}
                </div>
                {(() => {
                  const parts = (config.summary?.(item) || []).filter(Boolean);
                  return parts.length ? <p className="text-xs text-slate-500 mt-0.5 capitalize">{parts.join(" · ")}</p> : null;
                })()}
              </div>
              {!readOnly && (
                <div className="flex items-center gap-1 shrink-0">
                  {item.verified === false && (
                    <button type="button" title="Confirm" disabled={!!busy}
                      onClick={() => run(item._id, () => api.updateItem(name, item._id, { [config.key]: item[config.key] }))}
                      className="px-2.5 py-1.5 rounded-lg text-[11px] font-black text-indigo-700 bg-indigo-50 hover:bg-indigo-100">Confirm</button>
                  )}
                  <button type="button" aria-label="Edit" disabled={!!busy} onClick={() => { setEditingId(item._id); setAdding(false); }} className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-white"><Pencil className="w-4 h-4" /></button>
                  <button type="button" aria-label="Remove" disabled={!!busy}
                    onClick={() => { if (window.confirm(`Remove ${item[config.key]}?`)) run(item._id, () => api.removeItem(name, item._id)); }}
                    className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-white">
                    {busy === item._id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                  </button>
                </div>
              )}
            </div>
          )
        ))}

        {adding && (
          <ItemForm config={config} saving={busy === "add"} onCancel={() => setAdding(false)}
            onSave={async (data) => { if (await run("add", () => api.addItem(name, data))) setAdding(false); }} />
        )}

        {!items.length && !adding && (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-dashed border-slate-200 px-4 py-3">
            <StateBadge state={list.state} />
            {!readOnly && list.state !== "none" && (
              <button type="button" disabled={!!busy} onClick={() => run("none", () => api.markNone(name))}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-slate-900">
                {busy === "none" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                {config.empty}
              </button>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

// ── targets (read-only, calculated by the server) ──────────────────────────

const GOAL_TYPE_LABEL = { weight_loss: "Weight loss", weight_gain: "Weight gain", muscle_gain: "Muscle gain", maintain: "Maintain" };

export function TargetsCard({ targets }) {
  if (!targets?.calories) {
    return (
      <Card title="Your daily targets" icon={Flame}>
        <p className="text-sm text-slate-500">Add your age, gender, height, weight and a goal to see your daily calories and protein.</p>
      </Card>
    );
  }
  const macros = [
    { label: "Protein", value: targets.protein, icon: Beef, color: "text-rose-500" },
    { label: "Carbs", value: targets.carbs, icon: Wheat, color: "text-amber-500" },
    { label: "Fats", value: targets.fats, icon: Droplet, color: "text-sky-500" },
  ];
  return (
    <section className="rounded-3xl p-5 md:p-6 bg-gradient-to-br from-[#064e3b] to-[#042f24] text-white shadow-xl">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-black uppercase tracking-widest text-emerald-300/80">Your daily targets</p>
          <p className="text-4xl font-black mt-1">{targets.calories}<span className="text-base font-bold text-emerald-200/70"> kcal</span></p>
          <p className="text-xs text-emerald-100/70 mt-1">
            {GOAL_TYPE_LABEL[targets.goalType] || "Your goal"} · {targets.calorieSource === "manual" ? "your own target" : "calculated for you"}
          </p>
        </div>
        <div className="text-right text-[11px] text-emerald-100/70 leading-5">
          {targets.bmr && <div>BMR <span className="font-black text-white">{targets.bmr}</span></div>}
          {targets.tdee && <div>TDEE <span className="font-black text-white">{targets.tdee}</span></div>}
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2 mt-5">
        {macros.map((m) => (
          <div key={m.label} className="rounded-2xl bg-white/10 px-3 py-2.5">
            <m.icon className={`w-4 h-4 ${m.color}`} />
            <p className="text-lg font-black mt-1">{m.value ?? "–"}<span className="text-xs font-bold text-emerald-100/70"> g</span></p>
            <p className="text-[10px] font-black uppercase tracking-widest text-emerald-100/60">{m.label}</p>
          </div>
        ))}
      </div>
      {(() => {
        // Typed calories that work against the goal (e.g. "gain" but below
        // maintenance): the server's pace comes out with the opposite sign.
        const rate = Number(targets.weeklyRateKg);
        const gaining = ["weight_gain", "muscle_gain"].includes(targets.goalType);
        const losing = targets.goalType === "weight_loss";
        if (targets.calorieSource !== "manual" || !Number.isFinite(rate)) return null;
        if (!((gaining && rate < 0) || (losing && rate > 0))) return null;
        return (
          <div className="mt-4 rounded-2xl bg-amber-400/15 border border-amber-300/30 px-3 py-2.5 text-xs text-amber-100">
            Your own calorie target ({targets.calories} kcal) is {gaining ? "below" : "above"} what your body uses ({targets.tdee} kcal), so you would {gaining ? "lose" : "gain"} about {Math.abs(rate)} kg a week, the opposite of your goal. Clear "My own calorie target" in Goals to let us calculate it.
          </div>
        );
      })()}
      <p className="text-[11px] text-emerald-100/50 mt-4">Calculated from your profile and goal. Change them in Goals.</p>
    </section>
  );
}

// ── pace consent (422 PACE_CONSENT_REQUIRED) ───────────────────────────────

export function ConsentDialog({ info, onCancel, onConfirm, saving }) {
  if (!info) return null;
  return (
    <div className="fixed inset-0 z-[80] bg-black/40 backdrop-blur-sm flex items-end sm:items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl">
        <div className="flex items-center gap-2 text-amber-600"><ShieldAlert className="w-5 h-5" /><h3 className="text-base font-black text-slate-900">That pace is faster than safe</h3></div>
        <p className="text-sm text-slate-600 mt-3 leading-relaxed">{info.warningMessage || "This goal needs a faster weekly change than we recommend."}</p>
        {info.maxRate != null && (
          <p className="text-xs text-slate-500 mt-2">Safe pace: up to {info.maxRate} kg/week{info.requestedWeeklyRate != null ? ` · yours: ${Math.abs(info.requestedWeeklyRate)} kg/week` : ""}.</p>
        )}
        <p className="text-xs text-slate-500 mt-2">If you continue, your calories use the safe pace and your target date may move.</p>
        <div className="flex justify-end gap-2 mt-5">
          <button type="button" onClick={onCancel} disabled={saving} className="px-4 py-2 rounded-xl text-sm font-bold text-slate-600 hover:bg-slate-100">Change goal</button>
          <button type="button" onClick={onConfirm} disabled={saving} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-black text-white bg-amber-600 hover:bg-amber-700">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}I understand, continue
          </button>
        </div>
      </div>
    </div>
  );
}
