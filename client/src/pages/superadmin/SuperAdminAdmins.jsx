import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { UserCog, Plus, X } from "lucide-react";
import toast from "react-hot-toast";
import SEO from "../../hooks/useSEO";
import api from "../../services/api";
import { EmptyState, Skeleton } from "../../components/admin/AdminUI";
import { EASE, riseIn, inView } from "../../components/admin/adminTheme";
import { useApi } from "../../components/admin/useApi";
import { Page, PageHeader, ErrorState } from "../../components/admin/TakeAdminKit";

const ROLE = { admin: "Admin", takeadmin: "Tech Admin", superadmin: "Super Admin" };
const field = "w-full h-11 px-3.5 rounded-xl bg-tk-soft border border-tk-line text-sm focus:outline-none";

function AddAdmin({ onClose, onCreated }) {
  const [f, setF] = useState({ name: "", email: "", password: "", role: "admin" });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post("admin/v1/admins", f);
      toast.success(`${ROLE[f.role]} account created`);
      onCreated();
    } catch (err) {
      toast.error(err.response?.data?.message || "Could not create account");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} className="fixed inset-0 z-[90] bg-black/60 backdrop-blur-[2px]" />
      <motion.form onSubmit={submit} role="dialog" aria-modal="true" aria-label="Add admin"
        initial={{ x: "100%" }} animate={{ x: 0 }} exit={{ x: "100%" }} transition={{ duration: 0.3, ease: EASE }}
        className="fixed inset-y-0 right-0 z-[100] w-full max-w-[460px] bg-tk-panel border-l border-tk-line shadow-2xl flex flex-col">
        <div className="px-6 py-5 border-b border-tk-line flex items-center justify-between">
          <h3 className="text-lg font-extrabold text-tk-ink">Add admin account</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="w-10 h-10 grid place-items-center rounded-xl text-tk-muted hover:bg-tk-soft"><X className="w-5 h-5" /></button>
        </div>
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          <label className="block"><span className="text-[11px] font-bold uppercase tracking-[0.1em] text-tk-muted">Role</span>
            <select className={field + " mt-1.5"} value={f.role} onChange={set("role")}>
              <option value="admin">Admin: daily operations</option>
              <option value="takeadmin">Tech Admin: data changes by request</option>
            </select></label>
          <label className="block"><span className="text-[11px] font-bold uppercase tracking-[0.1em] text-tk-muted">Full name</span>
            <input className={field + " mt-1.5"} value={f.name} onChange={set("name")} required /></label>
          <label className="block"><span className="text-[11px] font-bold uppercase tracking-[0.1em] text-tk-muted">Work email</span>
            <input type="email" className={field + " mt-1.5"} value={f.email} onChange={set("email")} required /></label>
          <label className="block"><span className="text-[11px] font-bold uppercase tracking-[0.1em] text-tk-muted">Temporary password (8+ characters)</span>
            <input type="password" autoComplete="new-password" className={field + " mt-1.5"} value={f.password} onChange={set("password")} minLength={8} required /></label>
          <p className="text-xs text-tk-muted">Share the password privately. They sign in at /admin-login. Super Admin accounts need a second Super Admin and can't be created here.</p>
        </div>
        <div className="p-5 border-t border-tk-line">
          <button disabled={busy} className="w-full h-12 rounded-xl bg-tk-blue text-white font-bold text-sm disabled:opacity-50">{busy ? "Creating…" : "Create account"}</button>
        </div>
      </motion.form>
    </>
  );
}

export default function SuperAdminAdmins() {
  const [adding, setAdding] = useState(false);
  const { data, loading, error, reload } = useApi(() => api.get("admin/v1/admins"), []);

  const patch = async (u, body) => {
    try { await api.patch(`admin/v1/admins/${u._id}`, body); toast.success("Updated"); reload(); }
    catch (e) { toast.error(e.response?.data?.message || "Update failed"); }
  };

  return (
    <Page>
      <SEO pageName="superAdminAdmins" />
      <PageHeader icon={UserCog} title="Admins & Roles" subtitle="Who can sign in to the admin panels"
        actions={<button onClick={() => setAdding(true)} className="h-11 px-4 rounded-xl bg-tk-blue text-white text-sm font-bold flex items-center gap-2"><Plus className="w-4 h-4" /> Add admin</button>} />
      <motion.div variants={riseIn} {...inView} className="bg-tk-card border border-tk-line rounded-3xl overflow-hidden">
        {loading && !data ? <div className="p-5 space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>
          : error ? <div className="p-6"><ErrorState message={error} onRetry={reload} /></div>
          : data.items.length === 0 ? <div className="py-16"><EmptyState title="No admin accounts" /></div> : (
            <div className="overflow-x-auto">
              <table className="w-full text-left min-w-[720px]">
                <thead><tr className="bg-tk-inset border-b border-tk-line">
                  {["Name", "Role", "Status", "Actions"].map((h) => <th key={h} scope="col" className="px-6 py-3.5 text-[11px] font-bold uppercase tracking-[0.12em] text-tk-muted">{h}</th>)}
                </tr></thead>
                <tbody>
                  {data.items.map((u) => (
                    <tr key={u._id} className="border-b border-tk-line last:border-0">
                      <td className="px-6 py-3.5 text-sm"><b className="text-tk-ink">{u.name}</b><span className="block text-xs text-tk-muted">{u.email}</span></td>
                      <td className="px-6 py-3.5">
                        {u.role === "superadmin" ? <span className="px-2.5 py-1 rounded-full bg-tk-blue text-white text-[11px] font-bold">Super Admin</span> : (
                          <select value={u.role} onChange={(e) => patch(u, { role: e.target.value })} className="h-9 px-2 rounded-lg bg-tk-soft border border-tk-line text-sm">
                            <option value="admin">Admin</option><option value="takeadmin">Tech Admin</option>
                          </select>)}
                      </td>
                      <td className="px-6 py-3.5"><span className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${u.isActive ? "bg-tk-teal-soft text-tk-teal" : "bg-tk-error/15 text-tk-error"}`}>{u.isActive ? "Active" : "Deactivated"}</span></td>
                      <td className="px-6 py-3.5">
                        {u.role !== "superadmin" && <button onClick={() => patch(u, { isActive: !u.isActive })} className="h-9 px-3 rounded-lg border border-tk-line text-sm font-semibold hover:bg-tk-soft">{u.isActive ? "Deactivate" : "Activate"}</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </motion.div>
      <AnimatePresence>{adding && <AddAdmin key="add" onClose={() => setAdding(false)} onCreated={() => { setAdding(false); reload(); }} />}</AnimatePresence>
    </Page>
  );
}
