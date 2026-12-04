import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { LifeBuoy, Users, ArrowRight } from "lucide-react";
import SEO from "../hooks/useSEO";
import { adminService, supportService, adminV1Service } from "../services/api";
import { KpiCard, ChartCard, EmptyState } from "../components/admin/AdminUI";
import { container } from "../components/admin/adminTheme";
import { useApi } from "../components/admin/useApi";
import { Page, PageHeader, LoadingGrid, ErrorState } from "../components/admin/TakeAdminKit";
import { useAuth } from "../context/AuthContext";
import TakeAdminDashboard from "./takeadmin/TakeAdminDashboard";
import TakeAdminRegional from "./takeadmin/TakeAdminRegional";
import TakeAdminBehaviour from "./takeadmin/TakeAdminBehaviour";
import TakeAdminFeatures from "./takeadmin/TakeAdminFeatures";

const when = (d) => new Date(d).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
// The marketing loop and routine from the Marketing Admin guide, kept short on purpose.
const LOOP = ["A person joins", "They use the app", "Panel shows numbers", "Pick a group and a time", "Send a message", "Check: did DAU and retention rise?"];
const MORNING = [
  ["/admin/analytics", "Dashboard: new users, DAU and stickiness. Did anything drop sharply?"],
  ["/admin/analytics", "Retention table: is the newest week lower than earlier weeks?"],
  ["/admin/analytics/behaviour", "User Behaviour: how many are At risk and Inactive?"],
  ["/admin/support", "Support Tickets: reply to new tickets first."],
];
const WEEKLY = [
  ["/admin/analytics", "Compare this week's growth % with last week."],
  ["/admin/analytics/features", "Feature Usage: which feature grew or dropped?"],
  ["/admin/analytics/regional", "Regional: any state or city growing fast? Plan local content."],
  ["/admin/activity", "Peak hours: send messages just before the busiest hour (India time)."],
  ["/admin/shop", "Shop and Subscriptions: orders, conversion and Take+ share."],
];

function Steps({ rows }) {
  return (
    <ol className="space-y-2.5">
      {rows.map(([to, text], i) => (
        <li key={text} className="flex gap-3 text-sm">
          <span className="w-6 h-6 shrink-0 rounded-full bg-tk-blue/10 text-tk-blue grid place-items-center text-xs font-bold">{i + 1}</span>
          <Link to={to} className="text-tk-body hover:text-tk-blue">{text}</Link>
        </li>
      ))}
    </ol>
  );
}

const tickets = (status) => supportService.getAllTickets({ status, limit: 1 }).then((r) => r.data?.total || 0);

/** Daily-operations dashboard for the Admin role: support, requests, people and own activity. */
export default function AdminOpsDashboard() {
  const { user } = useAuth();
  const stats = useApi(
    () => Promise.all([
      tickets("open"),
      adminService.getStats({}).then((r) => r.data?.stats?.totalUsers || 0),
    ]).then(([open, users]) => ({ data: { open, users } })),
    [],
  );
  const recent = useApi(() => adminV1Service.auditLogs({ limit: 6 }), []);
  const s = stats.data;

  return (
    <>
    <Page>
      <SEO pageName="adminOps" />
      <PageHeader icon={LifeBuoy} title={`Hello, ${user?.name?.split(" ")[0] || "Admin"}`} subtitle="Daily operations and full user analytics" />
      {stats.loading && !s ? <LoadingGrid cards={2} tall={false} /> : stats.error ? <ErrorState message={stats.error} onRetry={stats.reload} /> : (
        <motion.div variants={container} initial="hidden" animate="show" className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <KpiCard label="Open tickets" value={s.open} icon={LifeBuoy} tone="amber" subtitle="Waiting for a reply" onClick={() => (window.location.href = "/admin/support")} />
          <KpiCard label="Users" value={s.users} icon={Users} tone="teal" subtitle="Total registered" />
        </motion.div>
      )}
      <div className="flex flex-wrap gap-3">
        {[["/admin/support", "Answer tickets"], ["/admin/users", "Find a user"]].map(([to, l]) => (
          <Link key={to} to={to} className="inline-flex items-center gap-2 h-11 px-5 rounded-xl bg-tk-blue text-white font-bold text-sm">{l} <ArrowRight className="w-4 h-4" /></Link>
        ))}
      </div>
      <ChartCard title="Your marketing routine" subtitle="Watch the numbers, send the right message, check again">
        <div className="flex flex-wrap items-center gap-2 mb-6">
          {LOOP.map((step, i) => (
            <span key={step} className="inline-flex items-center gap-2 text-xs font-semibold">
              <span className={`px-3 py-1.5 rounded-full border ${i === 2 ? "bg-tk-blue/10 border-tk-blue/30 text-tk-blue" : "bg-tk-card border-tk-line text-tk-body"}`}>
                {i + 1}. {step}
              </span>
              {i < LOOP.length - 1 && <ArrowRight className="w-3.5 h-3.5 text-tk-muted" />}
            </span>
          ))}
          <span className="text-xs text-tk-muted">… then back to step 2</span>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-tk-muted mb-3">Every morning</p>
            <Steps rows={MORNING} />
          </div>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-tk-muted mb-3">Once a week</p>
            <Steps rows={WEEKLY} />
          </div>
        </div>
        <p className="mt-5 text-xs text-tk-muted">
          Changing a user's account, downloading user data and food database changes need a Super Admin's approval. Track them in{" "}
          <Link to="/admin/requests" className="text-tk-blue font-semibold">My Requests</Link>.
        </p>
      </ChartCard>

      <ChartCard title="My recent activity" subtitle="Saved in the audit log">
        {recent.loading && !recent.data ? <LoadingGrid cards={0} /> : recent.error ? <ErrorState message={recent.error} onRetry={recent.reload} />
          : recent.data.items.length === 0 ? <EmptyState title="No activity yet" /> : (
            <ul className="divide-y divide-slate-200">
              {recent.data.items.map((a) => (
                <li key={a._id} className="py-3 flex justify-between gap-4 text-sm">
                  <span><b className="text-tk-ink">{a.action}</b> <span className="text-tk-muted">· {String(a.module || "–").replace(/_/g, " ")}</span></span>
                  <span className="text-tk-muted whitespace-nowrap">{when(a.at)}</span>
                </li>
              ))}
            </ul>
          )}
      </ChartCard>
    </Page>

    {/* Full user analytics */}
    <TakeAdminDashboard />
    <TakeAdminRegional />
    <TakeAdminBehaviour />
    <TakeAdminFeatures />
    </>
  );
}
