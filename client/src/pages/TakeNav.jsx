import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { AnimatePresence, motion, useMotionValueEvent, useReducedMotion, useScroll } from "framer-motion";
import { TYPE, INK } from "./takeType";

/* Home page header.
   - Slides in on load.
   - Once you scroll, it tightens up (shorter, more frosted, stronger shadow).
   - It always stays on screen (it never hides while scrolling).
   - Below 1024px the links move into a menu button with an animated sheet
     (phones and tablets). Respects the iPhone notch / Dynamic Island. */

const BLUE = "#1E48B9";
const NAV = [
  { label: "About us", to: "/about" },
  { label: "How it works", to: "/how-it-works" },
  { label: "Creator Club", to: "/creator" },
  { label: "Shop", href: "https://shop.take.health" }, // TAKE online store, opens in a new tab
];
const SPRING = { type: "spring", stiffness: 380, damping: 38, mass: 0.8 };

/** Internal pages use the router; the shop is a separate website and opens in a new tab. */
function NavItem({ n, children, ...rest }) {
  if (n.href) {
    return <a href={n.href} target="_blank" rel="noopener noreferrer" {...rest}>{children}</a>;
  }
  return <Link to={n.to} {...rest}>{children}</Link>;
}

function MenuIcon({ open }) {
  // Two lines that turn into an X
  return (
    <span className="relative block w-5 h-3.5" aria-hidden="true">
      <motion.span className="absolute left-0 right-0 h-[1.75px] rounded bg-current" style={{ top: 0 }} animate={open ? { top: "50%", rotate: 45, y: "-50%" } : { top: 0, rotate: 0, y: 0 }} transition={SPRING} />
      <motion.span className="absolute left-0 right-0 h-[1.75px] rounded bg-current" style={{ bottom: 0 }} animate={open ? { bottom: "50%", rotate: -45, y: "50%" } : { bottom: 0, rotate: 0, y: 0 }} transition={SPRING} />
    </span>
  );
}

export default function TakeNav() {
  const reduce = useReducedMotion();
  const { pathname } = useLocation();
  const { scrollY } = useScroll();
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  useMotionValueEvent(scrollY, "change", (y) => setScrolled(y > 24));

  // Close the menu on route change and on Escape; stop the page scrolling behind it
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === "Escape" && setOpen(false);
    const root = document.documentElement;
    const prev = root.style.overflow;
    root.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      root.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <>
    {/* Dim the page behind the open menu. Kept outside the header: the header moves with a
        transform, which would trap a fixed overlay inside it. */}
    <AnimatePresence>
      {open && (
        <motion.button
          type="button"
          aria-label="Close menu"
          tabIndex={-1}
          className="lg:hidden fixed inset-0 z-40 bg-[#0B0D1C]/25 backdrop-blur-[2px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => setOpen(false)}
        />
      )}
    </AnimatePresence>
    <motion.header
      initial={reduce ? false : { y: -100, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={reduce ? { duration: 0 } : { y: SPRING, opacity: { duration: 0.6 } }}
      className="fixed inset-x-0 top-0 z-50 px-3 sm:px-4"
      style={{ paddingTop: "max(12px, env(safe-area-inset-top))" }}
    >
      <motion.div
        animate={{
          height: scrolled ? 52 : 58,
          boxShadow: scrolled ? "0 14px 36px -14px rgba(15,23,60,0.28)" : "0 8px 30px -12px rgba(15,23,60,0.18)",
        }}
        transition={reduce ? { duration: 0 } : { duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
        className={`relative max-w-[1280px] mx-auto rounded-2xl border border-white/70 grid grid-cols-[1fr_auto_1fr] items-center px-4 sm:px-6 lg:px-8 transition-[backdrop-filter] duration-300 ${scrolled ? "backdrop-blur-xl" : "backdrop-blur-md"}`}
        style={{ background: `linear-gradient(180deg, rgba(185,255,211,0.4) 0%, rgba(175,181,254,0.4) 100%), rgba(255,255,255,${scrolled ? 0.82 : 0.72})` }}
      >
        {/* Left: links on desktop, menu button on phones/tablets */}
        <nav className="hidden lg:flex items-center gap-7" style={{ ...TYPE.nav, fontWeight: 400, fontSize: "clamp(15px, 1.05vw, 19px)", lineHeight: 1, letterSpacing: 0, color: INK }} aria-label="Main">
          {NAV.map((n) => (
            <NavItem key={n.label} n={n} className="relative inline-flex items-center py-1 hover:text-[#1E48B9] transition-colors after:absolute after:left-0 after:-bottom-0.5 after:h-px after:w-full after:origin-left after:scale-x-0 after:bg-current after:transition-transform after:duration-300 hover:after:scale-x-100">
              {n.label}
            </NavItem>
          ))}
        </nav>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls="tk-mobile-menu"
          aria-label={open ? "Close menu" : "Open menu"}
          className="lg:hidden justify-self-start -ml-1 w-10 h-10 grid place-items-center rounded-xl text-[#0B0D1C] hover:bg-white/60 active:scale-95 transition"
        >
          <MenuIcon open={open} />
        </button>

        <Link to="/" aria-label="Take Health home" className="justify-self-center">
          <img src="/assets/logos/take_logo.png" alt="TAKE" className="h-5 sm:h-6 w-auto" style={{ filter: "brightness(0)" }} />
        </Link>

        <div className="justify-self-end">
          <Link
            to="/waitlist"
            className="tk-sweep relative overflow-hidden inline-grid place-items-center h-9 px-4 sm:px-5 rounded-full text-white text-[12px] sm:text-[13px] font-bold shadow-[0_8px_20px_-8px_rgba(30,72,185,0.7)] hover:brightness-110 active:scale-95 transition"
            style={{ backgroundColor: BLUE }}
          >
            Get App
          </Link>
        </div>
      </motion.div>

      {/* Phone / tablet menu sheet */}
      <AnimatePresence>
        {open && (
            <motion.nav
              id="tk-mobile-menu"
              aria-label="Main"
              data-lenis-prevent
              className="lg:hidden relative max-w-[1280px] mx-auto mt-2 rounded-2xl border border-white/70 bg-white/90 backdrop-blur-xl shadow-[0_24px_60px_-20px_rgba(15,23,60,0.35)] p-3 origin-top"
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: -10, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: -10, scale: 0.97 }}
              transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
            >
              <ul>
                {NAV.map((n, i) => (
                  <motion.li
                    key={n.label}
                    initial={reduce ? false : { opacity: 0, x: -12 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: 0.05 + i * 0.05, duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
                  >
                    <NavItem
                      n={n}
                      onClick={() => setOpen(false)}
                      className="flex items-center justify-between px-4 py-3.5 rounded-xl text-[17px] font-medium text-[#0B0D1C] hover:bg-[#EEF2FB] active:bg-[#E4EAF8] transition-colors"
                      style={{ fontFamily: TYPE.nav.fontFamily }}
                    >
                      {n.label}
                      <span aria-hidden="true" className="text-[#1E48B9]">{n.href ? "↗" : "→"}</span>
                    </NavItem>
                  </motion.li>
                ))}
              </ul>
              <motion.div
                initial={reduce ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.25, duration: 0.35 }}
                className="mt-2 p-2"
              >
                <Link
                  to="/waitlist"
                  onClick={() => setOpen(false)}
                  className="w-full inline-grid place-items-center h-12 rounded-xl text-white text-[15px] font-bold active:scale-[0.98] transition"
                  style={{ backgroundColor: BLUE }}
                >
                  Get the app
                </Link>
              </motion.div>
            </motion.nav>
        )}
      </AnimatePresence>
    </motion.header>
    </>
  );
}
