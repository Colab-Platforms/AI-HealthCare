import React, { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import SEO from "../hooks/useSEO";
import { Problems, Decoded, Markers, Voices, Reviews, Compare, Loop, Support, FAQ } from "./TakeHomeSections";
import TakeFooter from "./TakeFooter";
import { HeroIntro, HealthHub, SharpenScroll, CtaOrbit } from "./TakeHomeMotion";
import { TYPE, INK, DIATYPE, EXPANDED } from "./takeType";
import RiseText from "./TakeText";
import TakeNav from "./TakeNav";

/* Take Health home page: light hero with the app phone and floating insight cards.
   All images are in /public/hero and /public/updated-landing. */

const BLUE = "#1E48B9";
const display = { fontFamily: DIATYPE, fontStretch: EXPANDED };

// Official TAKE Health app listings (same links as the old landing page and the SEO data)
const APP_STORE_URL = "https://apps.apple.com/in/app/take-health/id6809424667";
const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=com.takehealth.app&hl=en_IN";

/** Opens the store listing in a new tab. */
function StoreButton({ icon, small, big, href }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${small} ${big}`}
      className="group flex items-center gap-3.5 h-14 min-w-[168px] pl-5 pr-6 rounded-[14px] bg-[#03030F] text-white hover:bg-[#1E48B9] hover:-translate-y-0.5 active:scale-95 transition-[background-color,transform] duration-300 shadow-[0_10px_24px_-12px_rgba(11,13,28,0.8)] hover:shadow-[0_12px_26px_-10px_rgba(30,72,185,0.7)] focus:outline-none focus-visible:ring-4 focus-visible:ring-[#1E48B9]/30"
    >
      <img src={icon} alt="" className="h-[22px] w-auto" />
      <span className="text-left leading-none">
        <span className="block text-[10.5px] font-medium uppercase tracking-[0.02em] text-white/90">{small}</span>
        <span className="block mt-1 text-[17px] font-semibold tracking-[-0.01em]">{big}</span>
      </span>
    </a>
  );
}

/* Floating card wrapper: gentle bob, still when the user prefers reduced motion.
   The card is promoted to its own GPU layer (will-change: transform) so it moves as one
   finished picture. Without this the browser re-draws the small text at every in-between
   position and snaps it to whole pixels, which makes the letters shimmer and step up and down. */
const GPU_LAYER = { willChange: "transform", backfaceVisibility: "hidden", WebkitBackfaceVisibility: "hidden" };

function Float({ children, className = "", delay = 0, y = 5 }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      whileHover={{ scale: 1.04 }}
      style={GPU_LAYER}
      className={`absolute z-10 bg-white rounded-2xl shadow-[0_18px_40px_-16px_rgba(23,37,84,0.28)] border border-slate-100/80 ${className}`}
      initial={reduce ? false : { opacity: 0, y: 24 }}
      animate={reduce ? { opacity: 1 } : { opacity: 1, y: [0, -y] }}
      transition={reduce ? undefined : { opacity: { duration: 0.6, delay }, y: { duration: 6 + delay * 2, repeat: Infinity, repeatType: "mirror", ease: "easeInOut", delay } }}
    >
      {children}
    </motion.div>
  );
}

function Sparkline() {
  return (
    <svg viewBox="0 0 110 26" className="w-full h-6" aria-hidden="true">
      <path className="tk-draw" d="M0 18 C 10 10, 18 20, 28 14 S 46 6, 56 14 S 76 22, 86 12 S 102 8, 110 10" fill="none" stroke="#5B5FE8" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function Phone() {
  return (
    <img
      src="/hero/phone.webp"
      alt="TAKE app showing a health score of 86"
      className="w-[74vw] sm:w-[470px] max-w-[470px] h-auto select-none"
      draggable="false"
      style={{ maskImage: "linear-gradient(to bottom, #000 78%, transparent)", WebkitMaskImage: "linear-gradient(to bottom, #000 78%, transparent)" }}
    />
  );
}

const PARTNERS = [
  { src: "/hero/apple-watch.png", alt: "Apple Watch" },
  { src: "/hero/whoop.png", alt: "WHOOP" },
  { src: "/hero/noise.png", alt: "noise" },
  { src: "/hero/garmin.png", alt: "Garmin" },
  { src: "/hero/google-health.png", alt: "Google Health" },
];

/* Endless horizontal scroller. The list is repeated so the loop has no gap;
   it keeps moving on hover and can be swiped by hand when motion is reduced. */
function PartnerMarquee() {
  const half = [...PARTNERS, ...PARTNERS];
  return (
    <div className="tk-marquee mt-5 mx-auto max-w-[620px]">
      <style>{`
        .tk-marquee{overflow:hidden;-webkit-mask-image:linear-gradient(90deg,transparent,#000 14%,#000 86%,transparent);mask-image:linear-gradient(90deg,transparent,#000 14%,#000 86%,transparent)}
        .tk-marquee ul{display:flex;width:max-content;animation:tkScroll 22s linear infinite}
        @keyframes tkScroll{from{transform:translateX(0)}to{transform:translateX(-50%)}}
        @media (prefers-reduced-motion:reduce){.tk-marquee{overflow-x:auto}.tk-marquee ul{animation:none}}
      `}</style>
      <ul>
        {[...half, ...half].map((p, i) => (
          <li key={i} className="shrink-0 px-6 h-7 flex items-center" aria-hidden={i >= PARTNERS.length}>
            <img src={p.src} alt={i < PARTNERS.length ? p.alt : ""} className={`w-auto mix-blend-multiply ${p.alt === "Apple Watch" ? "h-[17px]" : "h-[24px]"}`} />
          </li>
        ))}
      </ul>
    </div>
  );
}

const HABITS = ["Better Sleep", "Recovery", "Regular Movement", "Nutrient-Rich Meals", "Low Stress"];
// Phone positions from the mobile Figma (402 x 870): % of the band, rotation in degrees.
const HABITS_ARC = [
  { label: "Better Sleep", x: "60%", y: "41.2%", r: -8 },
  { label: "Recovery", x: "61%", y: "45.8%", r: -5 },
  { label: "Regular Movement", x: "62.5%", y: "49.3%", r: -4 },
  { label: "Nutrient-Rich Meals", x: "62.5%", y: "54.5%", r: 0 },
  { label: "Low Stress", x: "61.5%", y: "59.5%", r: 3 },
];

/* "Longevity" photo band. The habit list is a wheel: the lit habit always sits in the
   same spot, the list rolls up through it, and the neighbours fade and tilt away. */
function Longevity() {
  const reduce = useReducedMotion();
  // n only ever counts up; the lit habit is HABITS[n % 5]. Counting up (not wrapping)
  // lets the wheel keep rolling forward instead of jumping back to the top.
  const [n, setN] = useState(0);
  useEffect(() => {
    if (reduce) return undefined;
    const id = setInterval(() => setN((v) => v + 1), 2000);
    return () => clearInterval(id);
  }, [reduce]);

  const reveal = (x, delay = 0) =>
    reduce ? {} : { initial: { opacity: 0, x }, whileInView: { opacity: 1, x: 0 }, viewport: { once: true, amount: 0.4 }, transition: { duration: 0.9, delay, ease: [0.22, 1, 0.36, 1] } };

  return (
    // Phones (mobile Figma): a tall band in the photo's sky blue, both lines of text at the top,
    // the habit wheel on the right and the photo sitting at the bottom, its top edge faded into
    // the sky. From 768px: the full-width 1920x923 photo with text over it.
    <section className="relative overflow-hidden bg-[linear-gradient(180deg,#135987_0%,#1f65a0_45%,#3a7eab_100%)] md:bg-none md:bg-[#1c6aa6] text-white aspect-[402/870] md:aspect-[1920/923]">
      {/* Phone sizes from the mobile Figma (402 x 870) */}
      <style>{`@media (max-width:767px){.tk-lng-t{font-size:clamp(23px,6.9vw,32px)!important;line-height:1.12!important}.tk-lng-h{font-size:clamp(11px,3.2vw,14px)!important}}`}</style>
      {/* Phones: the cut-out photo (transparent background) sits at the bottom over the blue */}
      <motion.img
        src="/hero/longevity-cutout.webp"
        alt="A woman with grey hair, eyes closed, enjoying the sun against a blue sky"
        loading="lazy"
        className="md:hidden absolute bottom-0 left-[-51%] w-[192%] max-w-none h-auto origin-bottom"
        {...(reduce ? {} : { initial: { scale: 1.08, y: 20 }, whileInView: { scale: 1, y: 0 }, viewport: { once: true }, transition: { duration: 2, ease: "easeOut" } })}
      />
      <div className="max-md:hidden absolute inset-0">
        <motion.img
          src="/hero/longevity.webp"
          alt="A woman with grey hair, eyes closed, enjoying the sun against a blue sky"
          loading="lazy"
          className="block w-full h-full object-cover object-[50%_22%]"
          {...(reduce ? {} : { initial: { scale: 1.12 }, whileInView: { scale: 1 }, viewport: { once: true }, transition: { duration: 2.2, ease: "easeOut" } })}
        />
      </div>
      {/* Phones (mobile Figma): all five habits fanned along an arc beside her face. Drawn over the
          photo so every habit stays readable. */}
      <ul className="md:hidden absolute inset-0 pointer-events-none" aria-label="Daily habits: better sleep, recovery, regular movement, nutrient-rich meals, low stress">
        {HABITS_ARC.map((h, i) => (
          <motion.li
            key={h.label}
            className="absolute whitespace-nowrap text-white origin-left"
            style={{ ...TYPE.habit, fontSize: "clamp(10.5px,3vw,13px)", fontWeight: 500, left: h.x, top: h.y, rotate: h.r }}
            {...(reduce ? {} : { initial: { opacity: 0, x: 18 }, whileInView: { opacity: 1, x: 0 }, viewport: { once: true, amount: 0.5 }, transition: { duration: 0.7, delay: 0.3 + i * 0.12, ease: [0.22, 1, 0.36, 1] } })}
          >
            <motion.span className="block" animate={reduce ? undefined : { opacity: [1, 0.7, 1] }} transition={{ duration: 4, repeat: Infinity, delay: 1.5 + i * 0.8, ease: "easeInOut" }}>
              {h.label}
            </motion.span>
          </motion.li>
        ))}
      </ul>
      <RiseText as="h2" style={TYPE.longevityTitle} className="tk-lng-t absolute left-[7.5%] md:left-[4.9%] top-[4.5%] md:top-[12%] max-w-[9.6em] md:max-w-[8.6em] text-white">
        Longevity doesn't get built at the clinic
      </RiseText>
      <motion.p {...reveal(40, 0.2)} style={TYPE.longevitySub} className="tk-lng-t absolute left-[7.5%] top-[22%] md:left-[69.5%] md:top-[11%] max-w-[9.6em] md:max-w-[7.6em] text-white">
        It gets built on the <strong className="max-md:font-medium md:font-bold">364</strong> days in between
      </motion.p>
      {/* Window shows the lit habit plus two above and two below; nothing can spill out of it */}
      <div
        className="tk-lng-h max-md:hidden absolute left-[59%] md:left-[72%] top-[39%] md:top-[39%] w-[41vw] md:w-[26%] h-[13em] overflow-hidden text-white"
        style={{
          ...TYPE.habit,
          maskImage: "linear-gradient(to bottom, transparent 0%, #000 14%, #000 86%, transparent 100%)",
          WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, #000 14%, #000 86%, transparent 100%)",
        }}
        aria-label="Daily habits: better sleep, recovery, regular movement, nutrient-rich meals, low stress"
      >
        <ul aria-hidden="true">
          {[-3, -2, -1, 0, 1, 2, 3].map((d) => {
            const k = n + d; // absolute position, used as the key so items glide instead of re-rendering
            const dist = Math.abs(d);
            return (
              <li
                key={k}
                className="absolute left-0 top-[5.2em] h-[2.6em] flex items-center whitespace-nowrap origin-left transition-[transform,opacity] duration-700"
                style={{
                  transitionTimingFunction: "cubic-bezier(.22,1,.36,1)",
                  transform: `translateY(${d * 2.6}em) rotate(${d * 2.2}deg)`,
                  opacity: dist === 0 ? 1 : dist === 1 ? 0.5 : dist === 2 ? 0.35 : 0,
                  fontWeight: 500,
                }}
              >
                {HABITS[((k % HABITS.length) + HABITS.length) % HABITS.length]}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

export default function TakeHeroLanding() {
  const reduce = useReducedMotion();
  const rise = (delay = 0) => (reduce ? {} : { initial: { opacity: 0, y: 22 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.7, delay, ease: [0.22, 1, 0.36, 1] } });

  return (
    <div className="min-h-screen bg-white text-slate-900 overflow-x-clip font-['DM_Sans',system-ui,sans-serif]">
      <SEO pageName="home" />
      <style>{`
        @keyframes tkGlow{0%,100%{transform:translate(-50%,0) scale(1);opacity:.55}50%{transform:translate(-50%,24px) scale(1.15);opacity:.9}}
        @keyframes tkShine{0%{background-position:0% 50%}100%{background-position:200% 50%}}
        @keyframes tkSweep{0%,60%{transform:translateX(-130%) skewX(-20deg)}100%{transform:translateX(260%) skewX(-20deg)}}
        @keyframes tkDraw{from{stroke-dashoffset:200}to{stroke-dashoffset:0}}
        .tk-glow{animation:tkGlow 9s ease-in-out infinite}
        .tk-shine{background:linear-gradient(90deg,#1E48B9,#5B8CFF,#1E48B9);background-size:200% auto;-webkit-background-clip:text;background-clip:text;color:transparent;animation:tkShine 5s linear infinite}
        .tk-sweep::after{content:"";position:absolute;inset:0;width:45%;background:linear-gradient(90deg,transparent,rgba(255,255,255,.45),transparent);animation:tkSweep 3.8s ease-in-out infinite}
        .tk-draw{stroke-dasharray:200;animation:tkDraw 2s ease-out .6s both}
        @media (prefers-reduced-motion:reduce){.tk-glow,.tk-shine,.tk-sweep::after,.tk-draw{animation:none}.tk-sweep::after{display:none}}
      `}</style>
      <HeroIntro />
      <TakeNav />

      <section className="relative pt-32 sm:pt-36 pb-12" style={{ background: "radial-gradient(ellipse 70% 42% at 50% 30%, #DCDDFA 0%, #E2EAF8 45%, rgba(255,255,255,0) 80%), linear-gradient(180deg, #E1F5EC 0%, #F3F6FC 40%, #FFFFFF 62%)" }}>
        <div aria-hidden="true" className="tk-glow pointer-events-none absolute left-1/2 top-24 w-[720px] h-[420px] rounded-full blur-3xl" style={{ background: "radial-gradient(closest-side, #CFE6F5, #E3E4FB, transparent)" }} />
        <div className="relative max-w-[1000px] mx-auto px-5 text-center">
          <RiseText as="h1" delay={0.15} style={display} className="text-[clamp(26px,7.6vw,38px)] sm:text-[54px] md:text-[62px] font-bold leading-[1.1] tracking-tight text-[#0B0D1C]">
            More Good Years,
            <br />
            Not Just More Years
          </RiseText>
          <motion.p {...rise(0.1)} className="tk-shine mt-5 text-[15px] sm:text-[17px] font-extrabold tracking-[0.04em]" style={display}>
            PERSONAL HEALTH INTELLIGENCE
          </motion.p>
          <motion.p {...rise(0.18)} className="mt-3 text-[14px] sm:text-[15px] leading-relaxed text-slate-700 max-w-md mx-auto">
            Precision for your biology. Clarity for your choices. Compounding for your years.
          </motion.p>
          <motion.div {...rise(0.26)} className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <StoreButton icon="/hero/apple-white.png" small="Download on the" big="App Store" href={APP_STORE_URL} />
            <StoreButton icon="/hero/google-play.png" small="Get it on" big="Google Play" href={PLAY_STORE_URL} />
          </motion.div>
        </div>

        <div className="relative mx-auto mt-6 sm:mt-14 max-w-[820px] h-[114vw] sm:h-[600px]">
          <div className="absolute inset-0 grid place-items-center">
            <motion.div {...(reduce ? {} : { initial: { opacity: 0, y: 40 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.9, delay: 0.3, ease: [0.22, 1, 0.36, 1] } })}>
              <motion.div style={GPU_LAYER} animate={reduce ? undefined : { y: [0, -8] }} transition={{ duration: 3.5, repeat: Infinity, repeatType: "mirror", ease: "easeInOut", delay: 1.2 }}>
                <Phone />
              </motion.div>
            </motion.div>
          </div>

          <Float className="left-[1.5%] sm:left-4 top-[9%] sm:top-12 w-[27vw] sm:w-[150px] p-2.5 sm:p-3.5" delay={0.2}>
            <div className="flex items-center gap-2">
              <img src="/hero/moon.png" alt="" className="w-6 h-6 rounded-md" />
              <span className="text-[10px] font-semibold text-slate-600">Sleep</span>
            </div>
            <p className="mt-2 text-[26px] font-extrabold leading-none">86 <span className="text-[9px] font-medium text-slate-400">/100</span></p>
            <Sparkline />
          </Float>

          <Float className="left-[5%] sm:left-2 bottom-[9%] sm:bottom-16 w-[38vw] sm:w-[170px] p-3 sm:p-3.5" delay={0.5} y={6}>
            <p className="text-[10px] font-semibold text-slate-500">Health Insights</p>
            <p className="mt-1 text-[14px] font-extrabold">Vitamin D</p>
            <p className="mt-1 text-[10px] font-semibold text-emerald-600">&uarr; Improved <span className="text-slate-400 font-medium">&middot; 32 ng/mL</span></p>
          </Float>

          <Float className="right-[1.5%] sm:right-2 top-[2%] sm:top-24 w-[44vw] sm:w-[190px] p-2 sm:p-2.5 flex items-center gap-2 sm:gap-3" delay={0.35} y={7}>
            <img src="/hero/fruit-bowl.webp" alt="Fruit bowl being scanned" className="w-[13vw] h-[13vw] sm:w-[58px] sm:h-[58px] rounded-xl object-cover shrink-0" />
            <div className="min-w-0">
              <p className="text-[11px] font-extrabold leading-tight">AI Nutrition Scan</p>
              <p className="text-[9px] text-slate-500 leading-tight mt-0.5">Know what's on your plate</p>
              <span className="inline-block mt-1.5 px-2 py-0.5 rounded-full bg-violet-100 text-violet-700 text-[9px] font-bold">Protein 24g</span>
            </div>
          </Float>

          <Float className="right-[2%] sm:right-6 bottom-[18%] sm:bottom-20 w-[34vw] sm:w-[150px] p-3 sm:p-3.5" delay={0.65} y={9}>
            <div className="flex items-center gap-1.5 text-[10px] font-semibold text-slate-500">
              <span className="w-4 h-4 rounded bg-indigo-100 grid place-items-center text-[9px] text-indigo-600">⚡</span> Activity
            </div>
            <div className="flex items-end justify-between mt-1.5">
              <div>
                <p className="text-[20px] font-extrabold leading-none">7,452</p>
                <p className="text-[9px] text-slate-400 mt-0.5">Steps</p>
              </div>
              <img src="/hero/bars.png" alt="" className="h-8 w-auto" />
            </div>
          </Float>
        </div>

        <motion.div
          initial={reduce ? false : { opacity: 0, y: 30 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.7 }}
          className="max-w-[900px] mx-auto px-5 mt-2 text-center"
        >
          <p style={{ ...TYPE.worksWith, color: INK }}>Works with</p>
          <PartnerMarquee />
        </motion.div>
      </section>

      <Longevity />
      <Problems />
      <Decoded />
      <Markers />
      <Voices />
      <Support />
      <HealthHub />
      <SharpenScroll />
      <Reviews />
      <Compare />
      <Loop />
      <FAQ />
      <CtaOrbit />
      <TakeFooter />
    </div>
  );
}
