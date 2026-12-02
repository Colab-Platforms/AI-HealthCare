import { useState } from "react";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { Link, useNavigate, useLocation } from "react-router-dom";
import SEO from "../hooks/useSEO";
import { useAuth } from "../context/AuthContext";
import { Activity, Mail, Lock, Eye, EyeOff, ArrowRight, Smartphone, ChevronDown, Download, AlertTriangle } from "lucide-react";
import toast from "react-hot-toast";
import GoogleSignInButton from "../components/GoogleSignInButton";
import AppleSignInButton from "../components/AppleSignInButton";

const APK_URL = "https://github.com/patilabhiraj/take-health-download/releases/download/v1.0.0/Take.Health.apk";

function ApkBanner() {
  const [open, setOpen] = useState(false);
  const reduce = useReducedMotion();

  return (
    <div className="w-full mb-5 rounded-2xl overflow-hidden border border-white/15 bg-white/[0.06] backdrop-blur-xl">
      <button
        onClick={() => setOpen((p) => !p)}
        aria-expanded={open}
        className="w-full flex items-center justify-between px-4 py-3 gap-3 text-left focus:outline-none focus-visible:ring-4 focus-visible:ring-[#4B81FF]/30"
      >
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 bg-[#4B81FF]/20">
            <Smartphone className="w-4 h-4 text-[#9DBBFF]" />
          </div>
          <div>
            <p className="text-[13px] font-extrabold text-white tracking-tight leading-tight">Android App Available</p>
            <p className="text-[11px] text-white/70 font-medium leading-tight">Beta APK • Play Store coming soon</p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <span className="text-[10px] font-extrabold text-[#9DBBFF] uppercase tracking-widest">{open ? "Hide" : "How to Install"}</span>
          <ChevronDown className={`w-4 h-4 text-[#9DBBFF] transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
        </div>
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={reduce ? false : { height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden"
          >
            <div className="px-4 pb-4 space-y-3">
              <div className="flex items-start gap-2.5 rounded-xl p-3 bg-[#F5C24C]/10 border border-[#F5C24C]/25">
                <AlertTriangle className="w-3.5 h-3.5 text-[#F5C24C] flex-shrink-0 mt-0.5" />
                <div>
                  <p className="text-[11px] font-extrabold text-[#F5C24C] leading-tight">Android may show a security warning</p>
                  <p className="text-[11px] text-white/75 leading-relaxed mt-0.5">
                    This is normal for apps not yet on the Play Store. We are waiting for our DUNS number to publish on Google Play. The app is 100% official and safe.
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                {[
                  "Tap the Download button below",
                  "Open the downloaded APK file from your notifications or Downloads folder",
                  'If prompted, tap "Install anyway" — or go to Settings → Security → enable "Install unknown apps"',
                  "App installs in seconds. Login with your account.",
                ].map((step, i) => (
                  <div key={i} className="flex items-start gap-2.5">
                    <div className="w-5 h-5 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5 bg-[#4B81FF]/25">
                      <span className="text-[10px] font-extrabold text-[#9DBBFF]">{i + 1}</span>
                    </div>
                    <p className="text-[12px] text-white/80 leading-relaxed">{step}</p>
                  </div>
                ))}
              </div>

              <a
                href={APK_URL}
                className="flex items-center justify-center gap-2 w-full py-3 rounded-xl text-white text-sm font-bold tracking-wide transition-all active:scale-[0.98]
                  bg-gradient-to-br from-[#4B81FF] to-[#1B47B9] shadow-[0_10px_26px_-10px_rgba(75,129,255,0.75)] hover:brightness-110"
              >
                <Download className="w-4 h-4" />
                Download take.health APK
              </a>
              <p className="text-center text-[10px] text-white/55 font-medium">v1.0.0 Beta • Android 8.0+</p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const { login, loginWithGoogle, loginWithApple } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  // Set by ProtectedRoute when it bounced an unauthenticated user here from
  // a specific page (e.g. a "Cancel Deletion" email link to /privacy-settings)
  // — only honored for regular users, since admin/doctor always have their
  // own dedicated landing page regardless of what link brought them here.
  const getLoginRedirect = (role) => {
    const from = location.state?.from;
    if (from && role !== "admin" && role !== "takeadmin" && role !== "superadmin" && role !== "doctor") return from;
    if (role === "takeadmin") return "/tech-admin";
    if (role === "superadmin") return "/super-admin";
    return role === "admin" || role === "superadmin"
      ? "/admin"
      : role === "doctor"
        ? "/doctor/dashboard"
        : "/dashboard";
  };

  const handleGoogleToken = async (accessToken) => {
    try {
      const user = await loginWithGoogle(accessToken, rememberMe);
      toast.success("Welcome back!");
      navigate(getLoginRedirect(user.role));
    } catch (error) {
      toast.error(error.response?.data?.message || "Google sign-in failed. Please try again.");
    }
  };

  const handleAppleToken = async (idToken, appleUser) => {
    try {
      const user = await loginWithApple(idToken, appleUser, rememberMe);
      toast.success("Welcome back!");
      navigate(getLoginRedirect(user.role));
    } catch (error) {
      toast.error(error.response?.data?.message || "Apple sign-in failed. Please try again.");
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);

    const attemptLogin = async (retryCount = 0) => {
      let loadingToastId = null;
      try {
        const user = await login(email, password, rememberMe);
        toast.success("Welcome back!");
        navigate(getLoginRedirect(user.role));
      } catch (error) {
        const status = error.response?.status;
        const errorMsg =
          error.response?.data?.message ||
          error.message ||
          "Unable to sign in. Please check your credentials and try again.";

        // Handle 503 (database connection) errors with retry
        if (status === 503 && retryCount < 2) {
          console.log(
            `Database connection failed, retrying... (attempt ${retryCount + 1}/2)`,
          );
          loadingToastId = toast.loading(
            "Connecting to database, please wait...",
          );

          // Wait 2 seconds before retrying
          await new Promise((resolve) => setTimeout(resolve, 2000));
          return attemptLogin(retryCount + 1);
        }

        // Check for network errors
        if (!error.response) {
          toast.error(
            "Network error - Check if server is running and accessible",
          );
          console.error("Connection details:", {
            apiUrl: error.config?.baseURL,
            host: window.location.hostname,
            port: window.location.port,
          });
        } else if (status === 503) {
          toast.error(
            "Database temporarily unavailable. Please try again in a moment.",
          );
        } else if (status === 400 || status === 401) {
          toast.error(
            error.response?.data?.message ||
              "Invalid email/phone or password. Please try again.",
          );
        } else {
          toast.error(errorMsg);
        }
      } finally {
        if (loadingToastId) {
          toast.dismiss(loadingToastId);
        }
        setLoading(false);
      }
    };

    await attemptLogin();
  };

  const reduce = useReducedMotion();
  const rise = (i) => ({
    initial: reduce ? false : { opacity: 0, y: 16 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0.5, ease: [0.22, 1, 0.36, 1], delay: 0.1 + i * 0.06 },
  });
  const inputCls =
    "w-full h-12 rounded-xl pl-11 pr-4 bg-white/[0.07] border border-white/15 text-white placeholder:text-white/40 text-sm font-medium " +
    "focus:outline-none focus:border-[#7DA2FF] focus:ring-4 focus:ring-[#4B81FF]/25 transition-all";
  const labelCls = "block text-[10px] font-extrabold text-white/75 uppercase tracking-[0.16em] mb-1.5 ml-1";

  return (
    <div className="tk-auth min-h-screen relative overflow-hidden flex items-center justify-center p-4">
      <SEO pageName="login" />

      {!reduce && (
        <>
          <motion.div
            aria-hidden
            className="pointer-events-none absolute -top-32 -left-24 w-[460px] h-[460px] rounded-full bg-[#4B81FF]/30 blur-[110px]"
            animate={{ x: [0, 60, -20, 0], y: [0, 40, 70, 0] }}
            transition={{ duration: 22, repeat: Infinity, ease: "easeInOut" }}
          />
          <motion.div
            aria-hidden
            className="pointer-events-none absolute -bottom-40 -right-24 w-[520px] h-[520px] rounded-full bg-[#1B47B9]/45 blur-[120px]"
            animate={{ x: [0, -70, 30, 0], y: [0, -50, -20, 0] }}
            transition={{ duration: 26, repeat: Infinity, ease: "easeInOut" }}
          />
        </>
      )}

      <div className="relative w-full max-w-md flex flex-col items-center">
        <motion.div {...rise(0)}>
          <Link to="/" className="mb-6 block hover:scale-105 transition-transform">
            <img src="/assets/logos/logo-full.png" alt="take.health" className="h-20 w-auto object-contain brightness-0 invert" />
          </Link>
        </motion.div>

        <motion.div {...rise(1)} className="w-full">
          <ApkBanner />
        </motion.div>

        <motion.div
          initial={reduce ? false : { opacity: 0, y: 28, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1], delay: 0.1 }}
          className="w-full rounded-3xl p-6 sm:p-8 border border-white/15 bg-white/[0.07] backdrop-blur-2xl
            shadow-[0_30px_80px_-20px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.12)]"
        >
          <motion.div {...rise(2)} className="text-left mb-6">
            <h2 className="text-[28px] font-extrabold text-white tracking-tight leading-tight">Welcome Back</h2>
            <p className="text-white/75 font-semibold uppercase text-[10px] tracking-[0.2em] mt-1">Login to your account</p>
          </motion.div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <motion.div {...rise(3)}>
              <label htmlFor="login-email" className={labelCls}>Email Address</label>
              <div className="relative group">
                <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-white/45 group-focus-within:text-[#9DBBFF] transition-colors" />
                <input
                  id="login-email"
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputCls}
                  placeholder="name@example.com"
                  required
                />
              </div>
            </motion.div>

            <motion.div {...rise(4)}>
              <label htmlFor="login-password" className={labelCls}>Password</label>
              <div className="relative group">
                <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-white/45 group-focus-within:text-[#9DBBFF] transition-colors" />
                <input
                  id="login-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={inputCls + " !pr-12"}
                  placeholder="••••••••"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 grid place-items-center rounded-lg text-white/55 hover:text-white hover:bg-white/10 transition-colors"
                >
                  {showPassword ? <EyeOff className="w-[18px] h-[18px]" /> : <Eye className="w-[18px] h-[18px]" />}
                </button>
              </div>
            </motion.div>

            <motion.div {...rise(5)} className="flex items-center justify-between px-1 gap-2">
              <label className="flex items-center gap-2.5 cursor-pointer group select-none">
                <div className="relative flex items-center justify-center">
                  <input type="checkbox" className="peer sr-only" checked={rememberMe} onChange={(e) => setRememberMe(e.target.checked)} />
                  <div className="w-[18px] h-[18px] rounded-md border border-white/30 bg-white/10 peer-checked:bg-[#4B81FF] peer-checked:border-[#4B81FF] peer-focus-visible:ring-4 peer-focus-visible:ring-[#4B81FF]/30 transition-all" />
                  <svg className="absolute w-2.5 h-2.5 fill-white opacity-0 peer-checked:opacity-100 transition-opacity pointer-events-none" viewBox="0 0 20 20">
                    <path d="M0 11l2-2 5 5L18 3l2 2L7 18z" />
                  </svg>
                </div>
                <span className="text-[11px] font-bold text-white/80 uppercase tracking-[0.14em] group-hover:text-white transition-colors">Remember me</span>
              </label>
              <Link
                to="/forgot-password"
                className="text-[11px] font-bold text-[#9DBBFF] hover:text-white transition-colors uppercase tracking-[0.14em] whitespace-nowrap"
              >
                Forgot Password?
              </Link>
            </motion.div>

            <motion.button
              {...rise(6)}
              whileHover={reduce ? undefined : { y: -2 }}
              whileTap={reduce ? undefined : { scale: 0.985 }}
              type="submit"
              disabled={loading}
              className="w-full h-12 text-white font-extrabold uppercase text-xs tracking-[0.2em] rounded-xl flex items-center justify-center gap-3 disabled:opacity-60 disabled:cursor-not-allowed
                bg-gradient-to-br from-[#4B81FF] to-[#1B47B9] shadow-[0_14px_32px_-10px_rgba(75,129,255,0.7)] hover:shadow-[0_18px_40px_-10px_rgba(75,129,255,0.9)]
                focus:outline-none focus-visible:ring-4 focus-visible:ring-[#7DA2FF]/40 transition-shadow"
            >
              {loading ? (
                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              ) : (
                <>
                  <span className="text-sm">Sign In</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </motion.button>
          </form>

          <motion.div {...rise(7)} className="flex items-center gap-3 my-5">
            <div className="h-px flex-1 bg-white/15" />
            <span className="text-[10px] font-extrabold text-white/60 uppercase tracking-widest">or</span>
            <div className="h-px flex-1 bg-white/15" />
          </motion.div>

          <motion.div {...rise(8)} className="space-y-2.5">
            <GoogleSignInButton onAccessToken={handleGoogleToken} />
            <AppleSignInButton onIdentityToken={handleAppleToken} />
          </motion.div>

          <motion.p {...rise(9)} className="text-center mt-6">
            <Link
              to="/register"
              className="font-extrabold text-white hover:text-[#9DBBFF] transition-colors uppercase text-xs tracking-[0.18em] border-b-2 border-white/25 hover:border-[#9DBBFF] pb-0.5"
            >
              Create Account
            </Link>
          </motion.p>
        </motion.div>
      </div>
    </div>
  );
}
