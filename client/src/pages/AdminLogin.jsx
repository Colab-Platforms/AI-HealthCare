import { useEffect, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { motion, useReducedMotion } from "framer-motion";
import { Mail, Lock, Eye, EyeOff, ShieldCheck, ArrowRight, Loader2, Crown, BarChart3 } from "lucide-react";
import toast from "react-hot-toast";
import { useAuth } from "../context/AuthContext";
import { EASE } from "../components/admin/adminTheme";

// One sign-in page, three entrances. ?role=admin | take | super picks the tab.
const PANELS = {
  admin: { label: "Admin", title: "Admin sign in", hint: "Daily operations: users, support and requests.", role: "admin", home: "/admin", icon: ShieldCheck },
  take: { label: "Tech Admin", title: "Tech Admin sign in", hint: "Edit, update and delete data by request. A Super Admin approves each change.", role: "takeadmin", home: "/tech-admin", icon: BarChart3 },
  super: { label: "Super Admin", title: "Super Admin sign in", hint: "Approvals, admin accounts and platform control.", role: "superadmin", home: "/super-admin", icon: Crown },
};
const STAFF = ["admin", "takeadmin", "superadmin"];
const keyForRole = (r) => (r === "takeadmin" ? "take" : r === "superadmin" ? "super" : "admin");

const field =
  "w-full h-12 pl-11 pr-11 rounded-xl bg-white border border-slate-300 text-slate-900 placeholder:text-slate-400 " +
  "focus:outline-none focus:border-[#205AE2] focus:ring-4 focus:ring-[#205AE2]/15 transition-all";

export default function AdminLogin() {
  const { user, login, logout } = useAuth();
  const navigate = useNavigate();
  const reduce = useReducedMotion();
  const [qs, setQs] = useSearchParams();
  const panelKey = PANELS[qs.get("role")] ? qs.get("role") : "admin";
  const panel = PANELS[panelKey];

  const [email, setEmail] = useState(qs.get("email") || "");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.title = `${panel.title} | Take Health`;
  }, [panel.title]);

  // Strict: each tab accepts only its own role.
  const allowed = (role) => role === panel.role;
  const homeAfter = () => panel.home;

  if (user && STAFF.includes(user.role) && allowed(user.role)) {
    return <Navigate to={homeAfter(user.role)} replace />;
  }

  const pick = (k) => {
    const next = new URLSearchParams(qs);
    next.set("role", k);
    setQs(next, { replace: true });
  };

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const u = await login(email.trim(), password, remember);
      if (!STAFF.includes(u.role)) {
        logout();
        toast.error("This account does not have admin access.");
        return;
      }
      if (!allowed(u.role)) {
        const right = PANELS[keyForRole(u.role)];
        logout();
        toast.error(`This is not a ${panel.label} user. This account is a ${right.label}. Use the ${right.label} tab.`);
        return;
      }
      toast.success("Welcome back!");
      navigate(homeAfter(), { replace: true });
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || "Unable to sign in. Check your details and try again.");
    } finally {
      setBusy(false);
    }
  };

  const Icon = panel.icon;

  return (
    <div
      className="min-h-screen relative overflow-hidden grid place-items-center px-4 py-10 text-slate-900"
      style={{ background: "linear-gradient(160deg, #FFFFFF 0%, #F3F7FF 55%, #E6EEFF 100%)" }}
    >
      {!reduce && (
        <>
          <motion.div aria-hidden className="pointer-events-none absolute -top-40 -left-32 w-[460px] h-[460px] rounded-full bg-[#205AE2]/10 blur-[110px]"
            animate={{ x: [0, 50, -20, 0], y: [0, 30, 60, 0] }} transition={{ duration: 24, repeat: Infinity, ease: "easeInOut" }} />
          <motion.div aria-hidden className="pointer-events-none absolute -bottom-44 -right-28 w-[500px] h-[500px] rounded-full bg-[#4B81FF]/12 blur-[120px]"
            animate={{ x: [0, -60, 20, 0], y: [0, -40, -10, 0] }} transition={{ duration: 28, repeat: Infinity, ease: "easeInOut" }} />
        </>
      )}

      <motion.main
        initial={reduce ? false : { opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.55, ease: EASE }}
        className="relative w-full max-w-[460px] rounded-3xl bg-white border border-slate-200 p-8 sm:p-10 shadow-[0_24px_60px_-24px_rgba(32,90,226,0.28)]"
      >
        <div className="flex flex-col items-center text-center">
          <img src="https://cdn.shopify.com/s/files/1/0636/5226/6115/files/logo_with_text-1.png?v=1774261099" alt="Take Health" className="h-14 w-auto object-contain" />

          <div role="tablist" aria-label="Choose panel" className="mt-6 grid grid-cols-3 gap-1 p-1 rounded-2xl bg-slate-100 w-full">
            {Object.entries(PANELS).map(([k, p]) => {
              const on = k === panelKey;
              return (
                <button key={k} role="tab" type="button" aria-selected={on} onClick={() => pick(k)}
                  className={`relative h-10 rounded-xl text-[13px] font-bold transition-colors ${on ? "text-[#205AE2]" : "text-slate-500 hover:text-slate-800"}`}>
                  {on && <motion.span layoutId="login-tab" transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 34 }} className="absolute inset-0 rounded-xl bg-white shadow-sm" />}
                  <span className="relative">{p.label}</span>
                </button>
              );
            })}
          </div>

          <motion.div key={panelKey} initial={reduce ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }} className="mt-6 flex flex-col items-center">
            <span className="w-11 h-11 rounded-2xl bg-[#205AE2]/10 text-[#205AE2] grid place-items-center"><Icon className="w-5 h-5" /></span>
            <h1 className="mt-3 text-[26px] font-extrabold tracking-tight text-slate-900">{panel.title}</h1>
            <p className="mt-1 text-sm text-slate-500">{panel.hint}</p>
          </motion.div>
        </div>

        <form onSubmit={submit} className="mt-7 space-y-4">
          <label className="block">
            <span className="sr-only">Email</span>
            <span className="relative block">
              <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-slate-400" />
              <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Work email" className={field} />
            </span>
          </label>

          <label className="block">
            <span className="sr-only">Password</span>
            <span className="relative block">
              <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-slate-400" />
              <input type={show ? "text" : "password"} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" className={field} />
              <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"}
                className="absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 grid place-items-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors">
                {show ? <EyeOff className="w-[18px] h-[18px]" /> : <Eye className="w-[18px] h-[18px]" />}
              </button>
            </span>
          </label>

          <div className="flex items-center justify-between text-sm">
            <label className="inline-flex items-center gap-2 cursor-pointer text-slate-600 select-none">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="w-4 h-4 rounded accent-[#205AE2]" />
              Remember me
            </label>
            <a href="/forgot-password" className="text-[#205AE2] hover:underline font-semibold">Forgot password?</a>
          </div>

          <motion.button whileHover={reduce ? undefined : { y: -1 }} whileTap={reduce ? undefined : { scale: 0.985 }} type="submit" disabled={busy}
            className="w-full h-12 rounded-xl text-white font-bold flex items-center justify-center gap-2 bg-[#205AE2] hover:bg-[#1B4DC4] disabled:opacity-70 disabled:cursor-not-allowed shadow-[0_10px_24px_-10px_rgba(32,90,226,0.6)] focus:outline-none focus-visible:ring-4 focus-visible:ring-[#205AE2]/30 transition-colors">
            {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <>Sign in as {panel.label} <ArrowRight className="w-4 h-4" /></>}
          </motion.button>
        </form>

        <p className="mt-6 text-center text-xs text-slate-400">Every sign-in and action in the admin panel is recorded in the audit log.</p>
      </motion.main>
    </div>
  );
}
