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
