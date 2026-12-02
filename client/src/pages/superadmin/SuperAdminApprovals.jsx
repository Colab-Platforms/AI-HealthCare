import { useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Gavel, X, Check, Ban, MessageSquare, ChevronLeft, ChevronRight } from "lucide-react";
import toast from "react-hot-toast";
import SEO from "../../hooks/useSEO";
import { adminV1Service } from "../../services/api";
import { EmptyState, Skeleton } from "../../components/admin/AdminUI";
import { EASE, riseIn, inView } from "../../components/admin/adminTheme";
import { useApi } from "../../components/admin/useApi";
import { Page, PageHeader, ErrorState } from "../../components/admin/TakeAdminKit";

const TABS = [
  { v: "pending_approval", l: "Pending" },
  { v: "under_review", l: "Needs 2nd approval" },
  { v: "changes_requested", l: "Changes requested" },
  { v: "executed", l: "Executed" },
  { v: "rejected", l: "Rejected" },
  { v: "execution_failed", l: "Failed" },
  { v: "", l: "All" },
];

const STATUS = {
  pending_approval: ["bg-tk-warn/20 text-tk-warn", "Pending"],
  under_review: ["bg-tk-info/20 text-tk-info", "Needs 2nd approval"],
  changes_requested: ["bg-tk-blue/20 text-tk-blue", "Changes requested"],
  executed: ["bg-tk-teal-soft text-tk-teal", "Executed"],
  rejected: ["bg-tk-error/15 text-tk-error", "Rejected"],
  execution_failed: ["bg-tk-error/15 text-tk-error", "Execution failed"],
  cancelled: ["bg-tk-soft text-tk-body", "Cancelled"],
  approved: ["bg-tk-teal-soft text-tk-teal", "Approved"],
};
const Pill = ({ s }) => {
  const [c, l] = STATUS[s] || ["bg-tk-soft text-tk-body", s];
  return <span className={`inline-flex px-2.5 py-1 rounded-full text-[11px] font-bold whitespace-nowrap ${c}`}>{l}</span>;
};
const when = (d) => (d ? new Date(d).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "–");
const label = (m) => String(m || "").replace(/_/g, " ");
const json = (v) => (v == null ? "–" : JSON.stringify(v, null, 2));
const decidable = (r) => ["pending_approval", "under_review"].includes(r?.status);

function Review({ id, onClose, onDone }) {
  const reduce = useReducedMotion();
  const { data: r, loading } = useApi(() => adminV1Service.getRequest(id), [id]);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState("");

  const act = async (kind) => {
    if ((kind === "reject" || kind === "changes") && !comment.trim()) return toast.error("Please write a reason or what is needed.");
    setBusy(kind);
    try {
      if (kind === "approve") await adminV1Service.approveRequest(id, comment.trim() || undefined);
      if (kind === "reject") await adminV1Service.rejectRequest(id, comment.trim());
      if (kind === "changes") await adminV1Service.requestChanges(id, comment.trim());
      toast.success(kind === "approve" ? "Decision saved" : kind === "reject" ? "Request rejected" : "Sent back to requester");
      onDone();
    } catch (e) {
      toast.error(e.response?.data?.message || "Action failed");
      onDone(true);
    } finally {
      setBusy("");
    }
  };

  return (
    <>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} className="fixed inset-0 z-[90] bg-black/60 backdrop-blur-[2px]" />
      <motion.aside
        role="dialog" aria-modal="true" aria-label="Review request"
        initial={reduce ? { opacity: 0 } : { x: "100%" }} animate={reduce ? { opacity: 1 } : { x: 0 }} exit={reduce ? { opacity: 0 } : { x: "100%" }}
        transition={{ duration: 0.3, ease: EASE }}
        className="fixed inset-y-0 right-0 z-[100] w-full max-w-[600px] bg-tk-panel border-l border-tk-line shadow-2xl flex flex-col"
      >
        <div className="shrink-0 px-6 py-5 border-b border-tk-line flex items-center justify-between">
          <h3 className="text-lg font-extrabold text-tk-ink">Review request</h3>
          <button onClick={onClose} aria-label="Close" className="w-10 h-10 grid place-items-center rounded-xl text-tk-muted hover:bg-tk-soft transition-colors"><X className="w-5 h-5" /></button>
        </div>
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {loading || !r ? <Skeleton className="h-52 rounded-2xl" /> : (
            <>
              <div className="flex items-center gap-2 flex-wrap">
                <Pill s={r.status} />
                <span className="px-2.5 py-1 rounded-full bg-tk-blue/15 text-tk-blue text-[11px] font-bold capitalize">{label(r.module)} · {r.action}</span>
                {r.highRisk && <span className="px-2.5 py-1 rounded-full bg-tk-error/15 text-tk-error text-[11px] font-bold">High risk: needs two Super Admins</span>}
              </div>
              <p className="text-sm text-tk-muted">
                Requested by <b className="text-tk-ink">{r.requesterId?.name || "Unknown"}</b> ({r.requesterRole}) · {when(r.submittedAt)}
              </p>
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-tk-muted mb-1">Reason</p>
                <p className="text-sm text-tk-ink">{r.reason}</p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[["Old value", r.oldValue], ["Proposed value", r.newValue]].map(([t, v]) => (
                  <div key={t}>
                    <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-tk-muted mb-1.5">{t}</p>
                    <pre className="text-xs bg-tk-inset border border-tk-line rounded-xl p-3 overflow-auto max-h-60 whitespace-pre-wrap break-words">{json(v)}</pre>
                  </div>
                ))}
              </div>
              {r.decidedBy && r.status === "under_review" && <p className="text-sm text-tk-info">First approval is saved. A different Super Admin must confirm.</p>}
              {r.executionError && <div className="p-4 rounded-2xl bg-tk-error/15 border border-tk-error/25 text-sm text-tk-error font-semibold">Execution failed: {r.executionError}</div>}
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-tk-muted mb-3">History</p>
                <ol className="border-l-2 border-tk-line ml-2 space-y-4">
                  {(r.history || []).map((h, i) => (
                    <li key={i} className="pl-5 relative">
                      <span className="absolute -left-[7px] top-1 w-3 h-3 rounded-full bg-tk-blue ring-4 ring-white" />
                      <p className="text-sm font-bold text-tk-ink">{(STATUS[h.toStatus] || [0, h.toStatus])[1]}</p>
                      <p className="text-xs text-tk-muted">{h.byRole} · {when(h.at)}</p>
                      {h.comment && <p className="text-sm text-tk-body mt-0.5">{h.comment}</p>}
                    </li>
                  ))}
                </ol>
              </div>
            </>
          )}
        </div>
        {r && decidable(r) && (
          <div className="shrink-0 p-5 border-t border-tk-line space-y-3">
            <textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={3} placeholder="Comment (required to reject or ask for changes)"
              className="w-full px-3.5 py-2.5 rounded-xl bg-tk-soft border border-tk-line text-sm resize-none focus:outline-none" />
            <div className="grid grid-cols-3 gap-2">
              <button disabled={!!busy} onClick={() => act("approve")} className="h-11 rounded-xl bg-tk-blue text-white font-bold text-sm flex items-center justify-center gap-1.5 disabled:opacity-50"><Check className="w-4 h-4" />{busy === "approve" ? "…" : "Approve"}</button>
              <button disabled={!!busy} onClick={() => act("changes")} className="h-11 rounded-xl border border-tk-line text-tk-ink font-bold text-sm flex items-center justify-center gap-1.5 hover:bg-tk-soft disabled:opacity-50"><MessageSquare className="w-4 h-4" />Changes</button>
              <button disabled={!!busy} onClick={() => act("reject")} className="h-11 rounded-xl border border-tk-error/40 text-tk-error font-bold text-sm flex items-center justify-center gap-1.5 hover:bg-tk-error/10 disabled:opacity-50"><Ban className="w-4 h-4" />Reject</button>
            </div>
            <p className="text-xs text-tk-muted">You cannot approve your own request. Approving runs the change on the real record.</p>
          </div>
        )}
      </motion.aside>
    </>
  );
}

export default function SuperAdminApprovals() {
  const reduce = useReducedMotion();
  const [status, setStatus] = useState("pending_approval");
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState(null);
  const params = useMemo(() => ({ status: status || undefined, page, limit: 15 }), [status, page]);
  const { data, loading, error, reload } = useApi(() => adminV1Service.listRequests(params), [params]);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  return (
    <Page>
      <SEO pageName="superAdminApprovals" />
      <PageHeader icon={Gavel} title="Approval Center" subtitle="Review and decide every sensitive change" />
      <motion.div variants={riseIn} {...inView} role="tablist" className="flex flex-wrap gap-1.5 p-1.5 bg-tk-card border border-tk-line rounded-2xl w-fit">
        {TABS.map((t) => {
          const active = status === t.v;
          return (
            <button key={t.v || "all"} role="tab" aria-selected={active} onClick={() => { setStatus(t.v); setPage(1); }} className={`relative px-4 h-9 rounded-xl text-[13px] font-semibold transition-colors ${active ? "text-white" : "text-tk-muted hover:text-tk-ink"}`}>
              {active && <motion.span layoutId="sa-tab" transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 34 }} className="absolute inset-0 rounded-xl bg-tk-blue" />}
              <span className="relative">{t.l}</span>
            </button>
          );
        })}
      </motion.div>

      <motion.div variants={riseIn} {...inView} className="bg-tk-card border border-tk-line rounded-3xl overflow-hidden">
        {loading && !data ? <div className="p-5 space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>
          : error ? <div className="p-6"><ErrorState message={error} onRetry={reload} /></div>
          : data.items.length === 0 ? <div className="py-16"><EmptyState title="Nothing here" hint="No requests with this status." /></div>
          : (
            <div className="overflow-x-auto">
              <table className="w-full text-left min-w-[780px]">
                <thead><tr className="bg-tk-inset border-b border-tk-line">
                  {["Requested by", "Module", "Action", "Priority", "Status", "Submitted"].map((h) => <th key={h} scope="col" className="px-6 py-3.5 text-[11px] font-bold uppercase tracking-[0.12em] text-tk-muted">{h}</th>)}
                </tr></thead>
                <tbody>
                  {data.items.map((r, i) => (
                    <motion.tr key={r._id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, delay: Math.min(i, 10) * 0.035 }}
                      onClick={() => setOpenId(r._id)} className="border-b border-tk-line last:border-0 hover:bg-slate-50 cursor-pointer transition-colors">
                      <td className="px-6 py-3.5 text-sm"><b className="text-tk-ink">{r.requesterId?.name || "Unknown"}</b><span className="block text-xs text-tk-muted">{r.requesterRole}</span></td>
                      <td className="px-6 py-3.5 text-sm font-semibold capitalize">{label(r.module)}</td>
                      <td className="px-6 py-3.5 text-sm capitalize">{r.action}</td>
                      <td className="px-6 py-3.5"><span className={`px-2.5 py-1 rounded-full text-[11px] font-bold capitalize ${r.priority === "high" ? "bg-tk-error/15 text-tk-error" : "bg-tk-soft text-tk-body"}`}>{r.priority}</span></td>
                      <td className="px-6 py-3.5"><Pill s={r.status} /></td>
                      <td className="px-6 py-3.5 text-sm text-tk-body">{when(r.submittedAt)}</td>
                    </motion.tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        {data && data.total > data.limit && (
          <div className="px-6 py-4 border-t border-tk-line flex items-center justify-between">
            <p className="text-sm font-semibold text-tk-muted">Page {page} of {pages}</p>
            <div className="flex gap-2">
              {[[ChevronLeft, page === 1, () => setPage((p) => p - 1), "Previous"], [ChevronRight, page >= pages, () => setPage((p) => p + 1), "Next"]].map(([I, d, g, l]) => (
                <button key={l} disabled={d} onClick={g} aria-label={l} className="w-9 h-9 rounded-xl border border-tk-line grid place-items-center text-tk-muted disabled:opacity-30 hover:bg-tk-blue hover:text-white transition-colors"><I className="w-4 h-4" /></button>
              ))}
            </div>
          </div>
        )}
      </motion.div>

      <AnimatePresence>
        {openId && <Review key={openId} id={openId} onClose={() => setOpenId(null)} onDone={(keep) => { if (!keep) setOpenId(null); reload(); }} />}
      </AnimatePresence>
    </Page>
  );
}
