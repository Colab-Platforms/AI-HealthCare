import { Link } from "react-router-dom";
import { Crown, ArrowRight } from "lucide-react";
import SEO from "../../hooks/useSEO";
import { adminV1Service } from "../../services/api";
import { ChartCard, EmptyState } from "../../components/admin/AdminUI";
import { useApi } from "../../components/admin/useApi";
import { Page, PageHeader, LoadingGrid, ErrorState } from "../../components/admin/TakeAdminKit";

const when = (d) => new Date(d).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

export default function SuperAdminDashboard() {
  const recent = useApi(() => adminV1Service.auditLogs({ limit: 8 }), []);

  return (
    <Page>
      <SEO pageName="superAdminDashboard" />
      <PageHeader icon={Crown} title="Super Admin" subtitle="Activity across the platform" />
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
    </Page>
  );
}
