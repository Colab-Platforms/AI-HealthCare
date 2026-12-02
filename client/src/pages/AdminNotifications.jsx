import { useState } from "react";
import { Bell, Send, Users, Crown, Globe2, FlaskConical, CheckCircle2, AlertTriangle } from "lucide-react";
import toast from "react-hot-toast";
import SEO from "../hooks/useSEO";
import { adminV1Service } from "../services/api";
import { ChartCard, EmptyState } from "../components/admin/AdminUI";
import { useApi } from "../components/admin/useApi";
import { Page, PageHeader, LoadingGrid, ErrorState } from "../components/admin/TakeAdminKit";

const SEGMENT_UI = {
  take: { icon: Users, hint: "People without an active Take+ plan" },
  take_plus: { icon: Crown, hint: "People with an active Take+ (paid) plan" },
  all: { icon: Globe2, hint: "Every app user" },
};
const LINKS = [
  ["", "Just open the app"],
  ["/dashboard", "Dashboard"],
  ["/nutrition", "Nutrition"],
  ["/diet-plan", "Diet plan"],
  ["/medical-vault", "Medical Vault"],
  ["/subscription", "Take+ plans"],
  ["/shop", "Shop"],
];
const field =
  "w-full px-3.5 py-3 bg-tk-card border border-tk-line rounded-xl text-sm font-medium text-tk-ink placeholder:text-slate-400 focus:outline-none focus:border-tk-blue focus:ring-4 focus:ring-tk-blue/10 transition-all";
const when = (d) => new Date(d).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

export default function AdminNotifications() {
  const audience = useApi(() => adminV1Service.notifyAudience(), []);
  const history = useApi(() => adminV1Service.auditLogs({ module: "notifications", limit: 10 }), []);
  const [segment, setSegment] = useState("");
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [actionUrl, setActionUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState(null);

  const segs = audience.data?.segments || [];
  const chosen = segs.find((s) => s.key === segment);
  const valid = title.trim() && message.trim();

  const submit = async (testOnly) => {
    setBusy(true);
    try {
      const { data } = await adminV1Service.sendNotification({ segment, title, message, actionUrl, testOnly });
      setResult(data);
      toast.success(testOnly ? "Test sent to you" : `Sent to ${data.recipients} users`);
      setConfirming(false);
      if (!testOnly) {
        setTitle("");
        setMessage("");
        setSegment("");
        setActionUrl("");
      }
      history.reload();
    } catch (e) {
      toast.error(e.response?.data?.message || "Could not send");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page>
      <SEO pageName="adminNotifications" />
      <PageHeader icon={Bell} title="Send notification" subtitle="Message Take users, Take+ users or everyone, in the app and as a push" />

      <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
        <div className="xl:col-span-3 space-y-6">
          <ChartCard title="1. Who should get it?" subtitle="Staff accounts are never included">
            {audience.loading && !audience.data ? (
              <LoadingGrid cards={3} tall={false} />
            ) : audience.error ? (
              <ErrorState message={audience.error} onRetry={audience.reload} />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {segs.map((s) => {
                  const Icon = SEGMENT_UI[s.key].icon;
                  const on = segment === s.key;
                  return (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => setSegment(s.key)}
                      aria-pressed={on}
                      className={`text-left p-4 rounded-2xl border transition-all ${on ? "border-tk-blue bg-tk-blue/5 ring-4 ring-tk-blue/10" : "border-tk-line bg-tk-card hover:border-tk-action"}`}
                    >
                      <Icon className={`w-5 h-5 ${on ? "text-tk-blue" : "text-tk-muted"}`} />
                      <p className="mt-3 text-sm font-bold text-tk-ink">{s.label}</p>
                      <p className="text-2xl font-extrabold text-tk-ink tabular-nums">{s.count.toLocaleString()}</p>
                      <p className="text-xs text-tk-muted mt-1">{SEGMENT_UI[s.key].hint}</p>
                    </button>
                  );
                })}
              </div>
            )}
          </ChartCard>

          <ChartCard title="2. Write the message" subtitle="Keep it short and useful">
            <div className="space-y-4">
              <div>
                <label className="text-xs font-bold uppercase tracking-[0.1em] text-tk-muted">
                  Title <span className="float-right normal-case tracking-normal">{title.length}/65</span>
                </label>
                <input className={`${field} mt-1.5`} maxLength={65} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. New: meal plans for diabetics" />
              </div>
              <div>
                <label className="text-xs font-bold uppercase tracking-[0.1em] text-tk-muted">
                  Message <span className="float-right normal-case tracking-normal">{message.length}/240</span>
                </label>
                <textarea className={`${field} mt-1.5 min-h-[110px] resize-y`} maxLength={240} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="What should people know or do?" />
              </div>
              <div>
                <label className="text-xs font-bold uppercase tracking-[0.1em] text-tk-muted">When they tap it</label>
                <select className={`${field} mt-1.5`} value={actionUrl} onChange={(e) => setActionUrl(e.target.value)}>
                  {LINKS.map(([v, l]) => (
                    <option key={v} value={v}>{l}</option>
                  ))}
                </select>
              </div>
            </div>
          </ChartCard>
        </div>

        <div className="xl:col-span-2 space-y-6">
          <ChartCard title="Preview" subtitle="How it looks on a phone">
            <div className="rounded-2xl bg-tk-inset border border-tk-line p-4 flex gap-3">
              <span className="w-10 h-10 rounded-xl bg-tk-blue text-white grid place-items-center shrink-0">
                <Bell className="w-5 h-5" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-bold text-tk-ink break-words">{title || "Your title"}</p>
                <p className="text-sm text-tk-body break-words">{message || "Your message appears here."}</p>
                <p className="text-[11px] text-tk-muted mt-1">Take Health &middot; now</p>
              </div>
            </div>

            <div className="mt-5 flex flex-col gap-3">
              <button
                type="button"
                disabled={!valid || busy}
                onClick={() => submit(true)}
                className="h-11 rounded-xl border border-tk-line bg-tk-card text-sm font-bold text-tk-ink inline-flex items-center justify-center gap-2 hover:border-tk-blue disabled:opacity-40 transition-colors"
              >
                <FlaskConical className="w-4 h-4" /> Send a test to me only
              </button>
              <button
                type="button"
                disabled={!valid || !segment || busy}
                onClick={() => setConfirming(true)}
                className="h-12 rounded-xl bg-tk-blue text-white text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-40 hover:brightness-110 transition"
              >
                <Send className="w-4 h-4" /> {chosen ? `Send to ${chosen.count.toLocaleString()} ${chosen.label.toLowerCase()}` : "Choose an audience"}
              </button>
            </div>

            {result && (
              <div className="mt-5 p-4 rounded-2xl bg-tk-blue/5 border border-tk-blue/15 text-sm text-tk-body">
                <p className="font-bold text-tk-ink inline-flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-tk-blue" /> Sent to {result.audience}
                </p>
                <p className="mt-1">
                  {result.recipients} in-app &middot; {result.pushDelivered} of {result.pushDevices} devices got the push
                </p>
                {result.pushNote && <p className="mt-1 text-xs text-tk-muted">{result.pushNote}</p>}
              </div>
            )}
          </ChartCard>
        </div>
      </div>

      <ChartCard title="Recently sent" subtitle="Saved in the audit log">
        {history.loading && !history.data ? (
          <LoadingGrid cards={0} />
        ) : history.error ? (
          <ErrorState message={history.error} onRetry={history.reload} />
        ) : history.data.items.length === 0 ? (
          <EmptyState title="Nothing sent yet" />
        ) : (
          <ul className="divide-y divide-slate-200">
            {history.data.items.map((a) => (
              <li key={a._id} className="py-3 flex items-center justify-between gap-4 text-sm">
                <span className="min-w-0">
                  <b className="text-tk-ink">{a.newValue?.title || a.action}</b>
                  <span className="text-tk-muted">
                    {" "}&middot; {a.reason} &middot; {a.newValue?.recipients ?? "–"} users &middot; {a.actorId?.name || a.actorRole}
                  </span>
                </span>
                <span className="text-tk-muted whitespace-nowrap">{when(a.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </ChartCard>

      {confirming && chosen && (
        <div className="fixed inset-0 z-[120] bg-slate-900/40 grid place-items-center p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md bg-tk-panel rounded-3xl border border-tk-line shadow-2xl p-6">
            <p className="inline-flex items-center gap-2 text-amber-600 text-sm font-bold">
              <AlertTriangle className="w-4 h-4" /> This cannot be undone
            </p>
            <h3 className="mt-2 text-lg font-extrabold text-tk-ink">
              Send to {chosen.count.toLocaleString()} {chosen.label.toLowerCase()}?
            </h3>
            <p className="mt-2 text-sm text-tk-body">
              <b>{title}</b>
              <br />
              {message}
            </p>
            <div className="mt-6 flex gap-3 justify-end">
              <button type="button" onClick={() => setConfirming(false)} disabled={busy} className="h-11 px-5 rounded-xl border border-tk-line text-sm font-bold">
                Cancel
              </button>
              <button type="button" onClick={() => submit(false)} disabled={busy} className="h-11 px-5 rounded-xl bg-tk-blue text-white text-sm font-bold disabled:opacity-60">
                {busy ? "Sending…" : "Yes, send now"}
              </button>
            </div>
          </div>
        </div>
      )}
    </Page>
  );
}
