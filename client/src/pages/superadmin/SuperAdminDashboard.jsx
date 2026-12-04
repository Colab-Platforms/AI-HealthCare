import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { Crown, ArrowRight, Gavel, UserCog, ShieldAlert, Wallet, AlertTriangle, CheckCircle2 } from "lucide-react";
import SEO from "../../hooks/useSEO";
import api, { adminV1Service, adminService } from "../../services/api";
import { ChartCard, EmptyState, KpiCard } from "../../components/admin/AdminUI";
import { container } from "../../components/admin/adminTheme";
import { useApi } from "../../components/admin/useApi";
import { Page, PageHeader, LoadingGrid, ErrorState, NumberGuide } from "../../components/admin/TakeAdminKit";

const when = (d) => new Date(d).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const WEEK_AGO = () => new Date(Date.now() - 7 * 864e5).toISOString();
// Same budget figure the AI Usage & Cost page uses.
const AI_BUDGET_USD = 197.33;

/** Each source loads on its own, so one failing card never blanks the whole dashboard. */
const safe = (p) => p.then((r) => r?.data ?? r).catch(() => null);

async function loadHealth() {
  const [pending, second, admins, blocked, budget] = await Promise.all([
    safe(adminV1Service.listRequests({ status: "pending_approval", limit: 1 })),
    safe(adminV1Service.listRequests({ status: "under_review", limit: 1 })),
    safe(api.get("admin/v1/admins")),
    safe(adminV1Service.auditLogs({ result: "blocked", from: WEEK_AGO(), limit: 1 })),
    safe(adminService.getUsageBudget({ monthly: AI_BUDGET_USD })),
  ]);
  const staff = admins?.items || [];
  const active = staff.filter((a) => a.isActive !== false);
  return {
    pending: pending ? pending.total + (second?.total || 0) : null,
    needsSecond: second?.total ?? 0,
    activeAdmins: admins ? active.length : null,
    activeSuperAdmins: active.filter((a) => a.role === "superadmin").length,
    blocked: blocked ? blocked.total : null,
    budget,
  };
}

const CHECKLIST = [
  { to: "/super-admin/approvals", text: "Decide on waiting requests. Read the old and new value, then approve or reject (a rejection always needs a reason)." },
  { to: "/admin/ai-usage", text: "Check AI Usage & Cost: budget used % and error rate." },
  { to: "/super-admin/audit", text: "Look at the Audit Log for any blocked actions." },
  { to: "/super-admin/admins", text: "Monthly: does every admin still need their access? Deactivate leavers on their last day." },
];

const GUIDE = [
  { name: "Pending requests", means: "Changes from Admin and Tech Admin waiting for your yes or no.", good: "close to zero each day; decide within one working day" },
  { name: "Active admins", means: "Staff accounts that can sign in. It should match the people who need access." },
  { name: "Blocked attempts", means: "Audit Log entries with result “blocked”: someone tried something they are not allowed to do (last 7 days).", good: "zero, or explained" },
  { name: "AI budget used", means: "How much of the AI budget has been spent.", formula: "AI cost so far ÷ budget × 100", example: "$180 of $300 = 60%.", good: "under 75%" },
  { name: "AI cost per user", means: "Shown on AI Usage & Cost under Unique Users.", formula: "Total AI cost ÷ unique users who used AI", example: "$180 ÷ 900 = $0.20." },
  { name: "AI error rate", means: "Share of AI calls that failed. A sudden rise means users see failures; ask the Tech team.", formula: "Failed AI calls ÷ all AI calls × 100", example: "30 of 6,000 = 0.5%.", good: "under 5%" },
  { name: "Cache hit rate", means: "How much AI work was reused instead of paid for again. Higher means cheaper.", formula: "Reused tokens ÷ (reused + new input tokens) × 100", example: "400k reused, 600k new = 40%." },
  { name: "Paid share", means: "Shown on Subscriptions.", formula: "Take+ users ÷ all users × 100" },
  { name: "Two-person rule", means: "Nobody approves their own request. Deleting users or foods, managing admins and changing system or AI settings need a second, different Super Admin, so keep at least two." },
];

export default function SuperAdminDashboard() {
  const health = useApi(loadHealth, []);
  const recent = useApi(() => adminV1Service.auditLogs({ limit: 8 }), []);
  const h = health.data;
  const budgetPct = h?.budget?.percentUsed;

  return (
    <Page>
      <SEO pageName="superAdminDashboard" />
      <PageHeader icon={Crown} title="Super Admin" subtitle="Who can do what, yes or no to big changes, and everything recorded" />

      {health.loading && !h ? (
        <LoadingGrid tall={false} />
      ) : health.error ? (
        <ErrorState message={health.error} onRetry={health.reload} />
      ) : (
        <>
          <motion.div variants={container} className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <Link to="/super-admin/approvals" className="block">
              <KpiCard
                label="Pending requests"
                value={h.pending ?? "–"}
                icon={Gavel}
                tone={h.pending > 0 ? "amber" : "teal"}
                subtitle={h.needsSecond > 0 ? `${h.needsSecond} need a 2nd Super Admin` : "Waiting for your decision"}
              />
            </Link>
            <Link to="/super-admin/admins" className="block">
              <KpiCard
                label="Active admins"
                value={h.activeAdmins ?? "–"}
                icon={UserCog}
                tone="blue"
                subtitle={`${h.activeSuperAdmins} Super Admin${h.activeSuperAdmins === 1 ? "" : "s"}`}
              />
            </Link>
            <Link to="/super-admin/audit" className="block">
              <KpiCard
                label="Blocked attempts"
                value={h.blocked ?? "–"}
                icon={ShieldAlert}
                tone={h.blocked > 0 ? "error" : "teal"}
                subtitle="Last 7 days · not-allowed actions"
              />
            </Link>
            <Link to="/admin/ai-usage" className="block">
              <KpiCard
                label="AI budget used"
                value={budgetPct == null ? "–" : `${budgetPct}%`}
                icon={Wallet}
                tone={budgetPct >= 90 ? "error" : budgetPct >= 75 ? "amber" : "teal"}
                subtitle={h.budget ? `$${h.budget.spent.toFixed(2)} of $${h.budget.budget}` : "AI cost ÷ budget × 100"}
              />
            </Link>
          </motion.div>

          {h.activeAdmins != null && h.activeSuperAdmins < 2 && (
            <div className="flex items-start gap-3 p-4 rounded-2xl bg-tk-warn/15 border border-tk-warn/30 text-sm text-tk-ink">
              <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <p>
                <b>Only {h.activeSuperAdmins} active Super Admin.</b> High-risk changes (deleting users or foods, managing admins, system or AI
                settings) need a second, different Super Admin to confirm. Keep at least two.
              </p>
            </div>
          )}
        </>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <ChartCard title="Daily check (15 minutes)" subtitle="Do these in order">
          <ol className="space-y-3">
            {CHECKLIST.map((c, i) => (
              <li key={c.to} className="flex gap-3 text-sm">
                <span className="w-6 h-6 shrink-0 rounded-full bg-tk-blue/10 text-tk-blue grid place-items-center text-xs font-bold">{i + 1}</span>
                <Link to={c.to} className="text-tk-body hover:text-tk-blue">
                  {c.text} <ArrowRight className="inline w-3.5 h-3.5" />
                </Link>
              </li>
            ))}
          </ol>
          <p className="mt-4 flex items-center gap-2 text-xs text-tk-muted">
            <CheckCircle2 className="w-4 h-4 text-tk-teal" /> The Audit Log is permanent: nobody can edit or delete it, including a Super Admin.
          </p>
        </ChartCard>

        <ChartCard title="Recent activity" subtitle="Latest admin actions" legend={<Link to="/super-admin/audit" className="text-sm font-bold text-tk-blue inline-flex items-center gap-1">View all <ArrowRight className="w-4 h-4" /></Link>}>
          {recent.loading && !recent.data ? <LoadingGrid cards={0} /> : recent.error ? <ErrorState message={recent.error} onRetry={recent.reload} />
            : recent.data.items.length === 0 ? <EmptyState title="No activity yet" /> : (
              <ul className="divide-y divide-slate-200">
                {recent.data.items.map((a) => (
                  <li key={a._id} className="py-3 flex items-center justify-between gap-4 text-sm">
                    <span><b className="text-tk-ink">{a.action}</b> <span className="text-tk-muted">&middot; {String(a.module || "–").replace(/_/g, " ")} &middot; {a.actorRole}</span></span>
                    <span className="text-tk-muted whitespace-nowrap">{when(a.at)}</span>
                  </li>
                ))}
              </ul>
            )}
        </ChartCard>
      </div>

      <NumberGuide items={GUIDE} />
    </Page>
  );
}
