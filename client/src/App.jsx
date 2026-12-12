import { useEffect, Suspense, lazy } from "react";
import SmoothScrollLayout from "./components/SmoothScrollLayout";
import {
  Routes,
  Route,
  Navigate,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { useAuth } from "./context/AuthContext";
import PageLoader from "./components/PageLoader";
import UpdatedLandingPage from "./pages/UpdatedLandingPage";
import TakeHeroLanding from "./pages/TakeHeroLanding";
import HelpWidget from "./components/HelpWidget";
import { isPublicPath } from "./utils/publicPaths";
import { isSpaPath } from "./seo/site";
import NotFound from "./pages/NotFound";

const Login = lazy(() => import("./pages/Login"));
const LandingPage = lazy(() => import("./pages/LandingPage"));
const WaitlistPage = lazy(() => import("./pages/Waitlist"));
const ReleaseNotes = lazy(() => import("./pages/ReleaseNotes"));
const WaitlistThankYou = lazy(() => import("./pages/WaitlistThankYou"));
const WaitlistJoin = lazy(() => import("./pages/WaitlistJoin"));
const AdminLogin = lazy(() => import("./pages/AdminLogin"));
const DiabetesLanding = lazy(() => import("./pages/DiabetesLanding"));
const WeightLossLanding = lazy(() => import("./pages/WeightLossLanding"));

const ForgotPassword = lazy(() => import("./pages/ForgotPassword"));
const HowItWorks = lazy(() => import("./pages/HowItWorks"));
// const Pricing = lazy(() => import("./pages/Pricing"));
const AboutUs = lazy(() => import("./pages/AboutUs"));
const TermsAndCondition = lazy(() => import("./pages/TermsAndCondition"));
const PrivacyPolicy = lazy(() => import("./pages/PrivacyPolicy"));
const ManufacturerDetails = lazy(() => import("./pages/ManufacturerDetails"));
const DeleteAccount = lazy(() => import("./pages/DeleteAccount"));
const Support = lazy(() => import("./pages/Support"));
const DemoPreview = lazy(() => import("./pages/DemoPreview"));
const CreatorApply = lazy(() => import("./pages/CreatorApply"));

// Lazy load the PrivateApp which contains all heavy providers and routes
const PrivateApp = lazy(() => import("./PrivateApp"));

function SpaGate() {
  const { pathname } = useLocation();
  if (!isSpaPath(pathname)) return <NotFound />;
  return (
    <Suspense fallback={<PageLoader />}>
      <PrivateApp />
    </Suspense>
  );
}

export default function App() {
  const { user, isAdmin, isTakeAdmin, isSuperAdmin, isDoctor } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const getLoginRedirect = () => {
    if (!user) return <Navigate to="/waitlist" replace />;
    if (isTakeAdmin()) return <Navigate to="/tech-admin" />;
    if (isSuperAdmin()) return <Navigate to="/super-admin" />;
    if (isAdmin()) return <Navigate to="/admin" />;
    return <Navigate to="/dashboard" />;
  };

  // PWA Standalone Redirect Logic
  useEffect(() => {
    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone ||
      document.referrer.includes("android-app://");

    if (isStandalone && location.pathname === "/") {
      console.log("📱 PWA Standalone detected, redirecting...");
      if (isAdmin()) {
        navigate("/admin", { replace: true });
      } else if (isDoctor()) {
        navigate("/doctor/dashboard", { replace: true });
      } else {
        navigate("/dashboard", { replace: true });
      }
    }
  }, [location.pathname, navigate, isAdmin, isDoctor]);

  console.log("Rendering App", {
    userEmail: user?.email,
    isAuth: !!user,
    path: location.pathname,
  });

  useEffect(() => {
    console.log("📍 Route Changed:", location.pathname);
    window.scrollTo(0, 0);
  }, [location.pathname]);

  return (
    <div className="min-h-screen bg-[#F9FCF3]">
      <Suspense fallback={<PageLoader />}>
        <Routes>
          {/* Lightweight Public Routes */}
          <Route
            path="/"
            element={
              <SmoothScrollLayout>
                <TakeHeroLanding />
              </SmoothScrollLayout>
            }
          />
          <Route
            path="/updated-landing"
            element={
              <SmoothScrollLayout>
                <UpdatedLandingPage />
              </SmoothScrollLayout>
            }
          />
          <Route
            path="/diabetes-landing"
            element={
              <SmoothScrollLayout>
                <DiabetesLanding />
              </SmoothScrollLayout>
            }
          />
          <Route
            path="/weight-loss"
            element={
              <SmoothScrollLayout>
                <WeightLossLanding />
              </SmoothScrollLayout>
            }
          />
          <Route
            path="/old-landing"
            element={
              <SmoothScrollLayout>
                <LandingPage />
              </SmoothScrollLayout>
            }
          />
          <Route path="/about" element={<AboutUs />} />
          <Route path="/waitlist" element={<WaitlistPage />} />
          <Route path="/admin-login" element={<AdminLogin />} />
          <Route path="/waitlist/join" element={<WaitlistJoin />} />
          <Route path="/waitlist/thank-you" element={<WaitlistThankYou />} />
          {/* Website is info-only (sign-up/login happen in the app). /login and
              /register go to the homepage; staff sign in at /admin-login.
              Vercel also 308-redirects both paths to / (vercel.json). */}
          {/* <Route path="/login" element={user ? getLoginRedirect() : <Navigate to="/admin-login" replace />} /> */}
          {/* <Route path="/register" element={<Navigate to="/waitlist" replace />} /> */}
          <Route path="/login" element={<Navigate to="/" replace />} />
          <Route path="/register" element={<Navigate to="/" replace />} />
          {/* <Route path="/register" element={<Register />} /> */}
          <Route path="/how-it-works" element={<HowItWorks />} />
          <Route path="/release-notes" element={<ReleaseNotes />} />
          {/* <Route path="/pricing" element={<Pricing />} /> */}
          <Route path="/terms-and-conditions" element={<TermsAndCondition />} />
          <Route path="/privacy-policy" element={<PrivacyPolicy />} />
          <Route
            path="/pages/manufacturers-details"
            element={<ManufacturerDetails />}
          />
          <Route path="/delete-account" element={<DeleteAccount />} />
          <Route path="/support" element={<Support />} />
          <Route
            path="/forgot-password"
            element={user ? <Navigate to="/dashboard" /> : <ForgotPassword />}
          />
          <Route path="/demo" element={<DemoPreview />} />
          <Route path="/creator" element={<CreatorApply />} />

          {/* Signed-in routes stay a SPA. Unknown URLs render NotFound
              without loading PrivateApp. Vercel returns HTTP 404 for those. */}
          <Route path="/*" element={<SpaGate />} />
        </Routes>
      </Suspense>

      {/* Help Widget - Only show for authenticated users on internal pages */}
      {user && !isPublicPath(location.pathname) ? <HelpWidget /> : null}
    </div>
  );
}
