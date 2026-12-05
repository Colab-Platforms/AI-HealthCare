import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { motion, useInView, useMotionValue, useReducedMotion, useScroll, useTransform } from "framer-motion";
import { TYPE, INK, DIATYPE, EXPANDED } from "./takeType";
import RiseText from "./TakeText";

/* Scroll-driven home page sections from the Figma file:
   - HeroIntro:  dark curtain that wipes away diagonally on first load
   - HealthHub:  "Your Health Hub Reimagined", cards fly out from the phone
   - SharpenScroll: black -> white -> blue, the tube drops into the hand
   - CtaOrbit:   photos burst out from behind the closing headline
   Images are in /public/hero. Everything sits still when the visitor prefers reduced motion. */

const BLUE = "#1E48B9";
const display = { fontFamily: DIATYPE, fontStretch: EXPANDED };
const EASE = [0.22, 1, 0.36, 1];

function useIsDesktop() {
  const [desk, setDesk] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 768px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const on = () => setDesk(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return desk;
}

/* ── Hero intro: dark curtain, wiped away from the bottom-right corner ── */
export function HeroIntro() {
  const reduce = useReducedMotion();
  const [show, setShow] = useState(() => {
    if (typeof window === "undefined") return false;
    return !sessionStorage.getItem("tkIntroSeen");
  });
  if (!show || reduce) return null;
  return (
    <motion.div
      aria-hidden="true"
      className="fixed inset-0 z-[60] pointer-events-none"
      style={{ background: "radial-gradient(ellipse 70% 55% at 50% 0%, #A4ABBB 0%, #5B606C 45%, #2A2D35 100%)" }}
      initial={{ clipPath: "polygon(0% 0%, 200% 0%, 0% 200%)" }}
      animate={{ clipPath: "polygon(0% 0%, 0% 0%, 0% 0%)" }}
      transition={{ duration: 1.4, delay: 0.45, ease: [0.7, 0, 0.3, 1] }}
      onAnimationComplete={() => {
        sessionStorage.setItem("tkIntroSeen", "1");
        setShow(false);
      }}
    />
  );
}

/* ── Your Health Hub Reimagined ───────────────────────────────── */
// left/top/width are % of the photo stage; "from" is where each card starts, tucked by the phone.
const HUB_CARDS = {
  desktop: [
    { src: "hub-doctor", alt: "Dr. Mehta, MBBS, 12 years experience: reports reviewed. I've reviewed your recent reports. Your Vitamin D levels are lower than optimal.", w: 62, to: [-64, 16], from: [6, 34], bob: 7 },
    { src: "hub-reports", alt: "Reports reviewed: labs, prescriptions and history", w: 50, to: [-42, 60], from: [10, 50], bob: 5 },
    { src: "hub-consult", alt: "Consultation ready: 1-on-1 with a TAKE doctor", w: 52, to: [84, 30], from: [30, 44], bob: 6 },
  ],
  mobile: [
    { src: "hub-doctor", alt: "Dr. Mehta, MBBS, 12 years experience: reports reviewed.", w: 70, to: [-16, -14], from: [10, 30], bob: 5 },
    { src: "hub-reports", alt: "Reports reviewed: labs, prescriptions and history", w: 58, to: [-14, 84], from: [10, 50], bob: 4 },
    { src: "hub-consult", alt: "Consultation ready: 1-on-1 with a TAKE doctor", w: 58, to: [56, 40], from: [30, 44], bob: 5 },
  ],
};

function HubCard({ card, p, reduce }) {
  const left = useTransform(p, [0, 1], [`${card.from[0]}%`, `${card.to[0]}%`]);
  const top = useTransform(p, [0, 1], [`${card.from[1]}%`, `${card.to[1]}%`]);
  const scale = useTransform(p, [0, 1], [0.45, 1]);
  const opacity = useTransform(p, [0, 0.25], [0.7, 1]);
  return (
    <motion.div className="absolute z-20" style={{ left, top, width: `${card.w}%`, scale, opacity, originX: 0, originY: 0 }}>
      <motion.img
        src={`/hero/${card.src}.webp`}
        alt={card.alt}
        loading="lazy"
        className="w-full h-auto drop-shadow-[0_18px_30px_rgba(23,37,84,0.18)]"
        style={{ willChange: "transform", backfaceVisibility: "hidden", WebkitBackfaceVisibility: "hidden" }}
        animate={reduce ? undefined : { y: [0, -Math.round(card.bob * 0.7)] }}
        transition={{ duration: 3 + card.bob * 0.2, repeat: Infinity, repeatType: "mirror", ease: "easeInOut" }}
      />
    </motion.div>
  );
}

export function HealthHub() {
  const reduce = useReducedMotion();
  const desk = useIsDesktop();
  const ref = useRef(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start end", "center center"] });
  const still = useMotionValue(1);
  const p = reduce ? still : scrollYProgress;

  const rectScale = useTransform(p, [0, 1], [0.9, 1]);
  const noteOpacity = useTransform(p, [0.7, 1], [0, 1]);
  const cards = desk ? HUB_CARDS.desktop : HUB_CARDS.mobile;

  return (
    <section ref={ref} className="bg-white py-20 md:py-28 px-5 overflow-hidden">
      <RiseText as="h2" style={{ ...TYPE.sectionTitle, color: INK }} className="text-center">
        Your Health Hub
        <br />
        <span style={{ color: "#1E2FD8" }}>Reimagined</span>
      </RiseText>

      <div className={`relative mx-auto ${desk ? "mt-10 w-[min(34vw,660px)]" : "mt-24 mb-16 w-[64vw]"} aspect-[1.25]`}>
        <motion.div
          aria-hidden="true"
          className="absolute left-[16%] right-0 top-[22%] bottom-0 rounded-[28px]"
          style={{ scale: rectScale, background: "linear-gradient(165deg, #3A78E8 0%, #6FA2EE 55%, #A9C8F4 100%)" }}
        />
        <img
          src="/hero/hub-girl.webp"
          alt="A smiling woman in a lilac sweater checking the TAKE app on her phone"
          loading="lazy"
          className="absolute left-0 bottom-0 w-full h-auto z-10"
          style={{ clipPath: "inset(0 round 0 0 28px 0)" }}
        />
        {cards.map((c) => (
          <HubCard key={c.src} card={c} p={p} reduce={reduce} />
        ))}
      </div>

      {/* A box the same width as the photo stage; inside it the text is indented 16% (the blue
          panel's left edge) so it lines up under the panel. The indent must be a margin inside
          this box: a % padding on the text itself would be measured against the whole section. */}
      <div className={`mx-auto ${desk ? "mt-7 w-[min(34vw,660px)]" : "mt-6 w-[64vw]"}`}>
        <motion.p style={{ ...TYPE.hubNote, opacity: noteOpacity, color: INK }} className="ml-[16%]">
          <b style={{ fontWeight: 600 }}>Where we&rsquo;re headed:</b> our own doctors, one on one, who have already read every report before you say hello.
        </motion.p>
      </div>
    </section>
  );
}

/* ── Sharpen: Coming Soon. Black, then white, then blue with the hand ── */
// The hand is a cut-out (1672x941, transparent), drawn 3% lower than its own framing.
// Final position (matches the approved screenshot): the tube stands upright IN FRONT of the
// hand, 39% of the photo's height, centre 49.75%, top 31.6%: its red end rests on the thumb
// tip and the index fingertip sits beside the lower part of the tube.
const HAND_RATIO = 1672 / 941;

export function SharpenScroll() {
  const reduce = useReducedMotion();
  const desk = useIsDesktop();
  const ref = useRef(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end end"] });
  const still = useMotionValue(0.9);
  const p = reduce ? still : scrollYProgress;

  const blackOpacity = useTransform(p, [0.18, 0.3], [1, 0]);
  const titleOpacity = useTransform(p, [0.12, 0.26], [1, 0]);
  const titleScale = useTransform(p, [0, 0.26], [1, 0.86]);
  const handOpacity = useTransform(p, [0.58, 0.72], [0, 1]);
  const tubeOpacity = useTransform(p, [0.26, 0.36], [0, 1]);
  const tubeTop = useTransform(p, [0.26, 0.58, 0.76], ["10%", "10%", "31.6%"]);
  const tubeLeft = useTransform(p, [0.26, 0.58, 0.76], ["55%", "55%", "49.75%"]);
  const tubeHeight = useTransform(p, [0.26, 0.58, 0.76], ["74%", "74%", "39%"]);
  const tubeRotate = useTransform(p, [0.26, 0.58, 0.76], [-24, -20, 0]);
  const tubeY = useTransform(p, [0.26, 0.4], [60, 0]);
  const leftOpacity = useTransform(p, desk ? [0.32, 0.42, 0.56, 0.64] : [0.32, 0.4, 0.5, 0.56], [0, 1, 1, 0]);
  const leftY = useTransform(p, [0.32, 0.42], [40, 0]);
  const leftY2 = useTransform(p, [0.35, 0.46], [40, 0]);
  const leftO2 = useTransform(p, [0.35, 0.46], [0, 1]);
  const rightOpacity = useTransform(p, desk ? [0.66, 0.78] : [0.62, 0.72], [0, 1]);
  const rightY = useTransform(p, desk ? [0.66, 0.78] : [0.62, 0.72], [24, 0]);

  return (
    <section ref={ref} className="relative bg-white" style={{ height: reduce ? "var(--tk-vh)" : "calc(var(--tk-vh) * 3.6)" }}>
      <h2 className="sr-only">Sharpen: Coming Soon</h2>
      <div className="sticky top-0 h-[var(--tk-vh)] overflow-hidden">
        {/* Light-blue sky for the last stage */}
        <motion.div aria-hidden="true" className="absolute inset-0" style={{ opacity: handOpacity, background: "linear-gradient(180deg, #E1EEFD 0%, #CFE4FC 55%, #B3D8FD 100%)" }} />
        {/* Hand photo layer; the tube lives inside the same box so it always lands in the fingers */}
        <div
          className="absolute bottom-0 left-1/2 -translate-x-1/2"
          // Fit the hand photo to the screen height (never cropped at the top), so the tube on the
          // fingertip stays below the menu bar. Phones get a wider box so the hand stays large.
          style={{ width: `min(160vw, calc(var(--tk-vh) * ${HAND_RATIO}))`, aspectRatio: `${HAND_RATIO}` }}
        >
          <motion.img src="/hero/sharpen-hand.webp" alt="" aria-hidden="true" loading="lazy" className="absolute inset-0 w-full h-full" style={{ opacity: handOpacity, y: "3%" }} />
          {/* Tube in front of the hand, its red end resting on the thumb tip */}
          <motion.div className="absolute" style={{ left: tubeLeft, top: tubeTop, height: tubeHeight, x: "-50%", y: tubeY, rotate: tubeRotate, opacity: tubeOpacity, originY: 1 }}>
            <img src="/hero/sharpen-tube-upright.webp" alt="A TAKE blood sample tube" loading="lazy" className="h-full w-auto drop-shadow-[0_24px_30px_rgba(11,13,28,0.25)]" />
          </motion.div>
        </div>

        {/* Black opening with the silver title */}
        <motion.div className="absolute inset-0 bg-black grid place-items-center" style={{ opacity: blackOpacity }}>
          <motion.p
            aria-hidden="true"
            style={{ ...display, opacity: titleOpacity, scale: titleScale }}
            className="tk-silver text-center px-5 text-[40px] md:text-[6vw] font-medium tracking-tight"
          >
            Sharpen : Coming Soon
          </motion.p>
        </motion.div>

        {/* Copy */}
        <motion.div
          style={{ opacity: leftOpacity, y: leftY }}
          className={desk ? "absolute left-[7%] top-[36%] max-w-[min(30vw,520px)]" : "absolute inset-x-6 top-[9%] text-center"}
        >
          <p style={{ ...TYPE.sharpenLead, color: INK }}>
            Your watch knows how you slept.
            <br />
            Your blood knows why.
          </p>
          <motion.p className="mt-[0.9em]" style={{ ...TYPE.sharpenText, color: "#4B5060", y: leftY2, opacity: leftO2 }}>
            See how your markers move over time, all in the TAKE app.
          </motion.p>
        </motion.div>

        <motion.div
          style={{ opacity: rightOpacity, y: rightY }}
          className={desk ? "absolute left-[58%] top-[33%] max-w-[min(32vw,520px)]" : "absolute inset-x-6 top-[9%] text-center"}
        >
          <p style={{ ...TYPE.sharpenBook, color: INK }}>Book your blood test in the app. Pick a slot, and we collect your sample.</p>
          <Link to="/waitlist" className="mt-6 inline-grid place-items-center px-[1.2em] py-[0.55em] rounded-full text-white hover:scale-105 active:scale-95 transition-transform" style={{ ...TYPE.sharpenButton, backgroundColor: BLUE }}>
            Join the waitlist
          </Link>
        </motion.div>
      </div>
      <style>{`
        .tk-silver{background:linear-gradient(100deg,#6b6b6b 0%,#f5f5f5 30%,#9a9a9a 50%,#ffffff 70%,#6b6b6b 100%);background-size:250% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:tkSilver 4.5s linear infinite}
        @keyframes tkSilver{from{background-position:100% 0}to{background-position:-150% 0}}
        @media (prefers-reduced-motion:reduce){.tk-silver{animation:none}}
      `}</style>
    </section>
  );
}

/* ── Closing CTA: photos burst out from behind the headline ───── */
// Each photo first tries /hero/cta-<key>.webp (export these from Figma), then a stand-in.
const CTA_TILES = [
  { key: "biology", label: "Understand your biology", fallback: "/updated-landing/hitw-bg-1.png", pos: "object-[62%_30%]", desk: [32, 13, -9], mob: [18, 11, -9] },
  { key: "nourish", label: "Nourish Yourself", fallback: "/hero/fruit-bowl.webp", pos: "object-center", desk: [67, 13, 8], mob: [50, 7, 6] },
  { key: "moving", label: "Keep moving", fallback: "/assets/landing/movement.png", pos: "object-[55%_30%]", desk: [12, 50, -7], mob: [82, 11, 8] },
  { key: "recovery", label: "Make room for recovery", fallback: "/hero/longevity.webp", pos: "object-[50%_25%]", desk: [88, 53, 7], mob: [18, 89, 7] },
  { key: "numbers", label: "Know your numbers", fallback: "/hero/blood-hand.webp", pos: "object-center", desk: [30, 86, -8], mob: [50, 93, -6] },
  { key: "intention", label: "Choose with intention", fallback: "/hero/capsule-woman.webp", pos: "object-[82%_40%]", desk: [70, 84, 6], mob: [82, 89, -8] },
];

// Matches the Figma CTA frames. Start: the headline is already showing and the six photos are
// tiny specks clustered just under its middle. When the section reaches the screen they grow
// and spread out to their places (played once, on its own), then their labels fade in.
function CtaTile({ t, i, play, desk, reduce }) {
  const [x, y, r] = desk ? t.desk : t.mob;
  // Tiny cluster around a point just below the headline's centre, each speck nudged toward its
  // final direction so the cluster already hints at where the photo will go.
  const from = { left: `${50 + (x - 50) * 0.05}%`, top: `${57 + (y - 50) * 0.05}%`, scale: 0.08, rotate: 0, opacity: 1 };
  const to = { left: `${x}%`, top: `${y}%`, scale: 1, rotate: r, opacity: 1 };
  return (
    <motion.figure
      className="absolute z-0 flex flex-col items-center"
      style={{ x: "-50%", y: "-50%" }}
      initial={reduce ? to : from}
      animate={play ? to : from}
      transition={{ delay: 0.2 + i * 0.07, type: "spring", stiffness: 60, damping: 15, mass: 0.9 }}
    >
      <motion.div
        className="w-[clamp(70px,12.2vw,235px)] aspect-square rounded-[18px] md:rounded-[24px] overflow-hidden bg-slate-100 shadow-[0_18px_40px_-18px_rgba(11,13,28,0.45)]"
        whileHover={reduce ? undefined : { scale: 1.08, rotate: -r }}
      >
        <motion.img
          src={`/hero/cta-${t.key}.webp`}
          onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.src = t.fallback; }}
          alt=""
          loading="lazy"
          className={`w-full h-full object-cover ${t.pos}`}
          style={{ willChange: "transform", backfaceVisibility: "hidden", WebkitBackfaceVisibility: "hidden" }}
          animate={reduce || !play ? undefined : { y: [0, -3] }}
          transition={{ duration: 2.5 + i * 0.25, repeat: Infinity, repeatType: "mirror", ease: "easeInOut", delay: 1.4 }}
        />
      </motion.div>
      <motion.figcaption
        initial={reduce ? false : { opacity: 0, y: 6 }}
        animate={play ? { opacity: 1, y: 0 } : { opacity: 0, y: 6 }}
        transition={{ duration: 0.45, delay: 0.9 + i * 0.06 }}
        className="mt-2 max-w-[9em] text-center text-[10px] md:text-[clamp(12px,1.15vw,22px)] font-semibold leading-tight text-[#0B0D1C]"
      >
        {t.label}
      </motion.figcaption>
    </motion.figure>
  );
}

export function CtaOrbit() {
  const reduce = useReducedMotion();
  const desk = useIsDesktop();
  const ref = useRef(null);
  // Start when about 45% of the section is visible; play once.
  const inView = useInView(ref, { amount: 0.45, once: true });
  const play = reduce || inView;

  return (
    <section ref={ref} className="relative bg-white overflow-hidden h-[min(760px,calc(var(--tk-vh)+80px))] min-h-[620px] md:h-[clamp(720px,80vw,1300px)] md:min-h-[720px]">
      {CTA_TILES.map((t, i) => (
        <CtaTile key={t.key} t={t} i={i} play={play} desk={desk} reduce={reduce} />
      ))}
      <motion.div
        initial={reduce ? false : { opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.2 }}
        transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
        className="absolute inset-0 z-10 grid place-items-center px-6 pointer-events-none"
      >
        <div className="text-center max-w-[min(720px,90vw)] pointer-events-auto">
          <RiseText as="h2" style={{ ...TYPE.ctaTitle, color: INK }} className="mx-auto max-w-[12.5em]" stagger={0.045}>
            More good years start with how you care for your health today
          </RiseText>
          <p className="mt-[clamp(14px,1.6vw,30px)] text-[14px] md:text-[clamp(15px,1.562vw,30px)] leading-[1.4] text-[#4B5060]" style={{ fontFamily: TYPE.problemText.fontFamily }}>
            Take a more intentional approach
            <br />
            to the years ahead.
          </p>
          <Link
            to="/waitlist"
            className="tk-sweep relative overflow-hidden mt-[clamp(24px,2.6vw,50px)] inline-grid place-items-center h-12 md:h-[clamp(48px,3.95vw,76px)] px-8 md:px-[clamp(32px,2.5vw,48px)] rounded-full text-white text-[14px] md:text-[clamp(15px,1.562vw,30px)] font-bold shadow-[0_12px_26px_-10px_rgba(30,47,216,0.7)] hover:scale-105 active:scale-95 transition-transform"
            style={{ backgroundColor: "#1E48B9" }}
          >
            Download Take Health
          </Link>
        </div>
      </motion.div>
    </section>
  );
}
