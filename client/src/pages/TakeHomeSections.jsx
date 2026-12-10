import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useMotionValueEvent, useReducedMotion, useScroll, useTransform } from "framer-motion";
import { ChevronLeft, ChevronRight, Play } from "lucide-react";

/* Home page sections below the hero. Images are in /public/hero. */
import { TYPE, INK, BODY, ACCENT, DIATYPE, EXPANDED } from "./takeType";
import RiseText from "./TakeText";

const BLUE = "#1E48B9";
const display = { fontFamily: DIATYPE, fontStretch: EXPANDED };

function useReveal() {
  const reduce = useReducedMotion();
  return (delay = 0, y = 34) =>
    reduce
      ? {}
      : { initial: { opacity: 0, y }, whileInView: { opacity: 1, y: 0 }, viewport: { once: true, amount: 0.25 }, transition: { duration: 0.8, delay, ease: [0.22, 1, 0.36, 1] } };
}

/* ── Four problems: sideways card scroller ─────────────────── */
const PROBLEMS = [
  { img: "p-blood", title: "Diagnosis is late", text: "We test only when we're sick, so problems are found after they've built up." },
  { img: "p-data", title: "Data is scattered", text: "Labs, wearables and apps don't talk to each other, so no one sees the whole picture." },
  { img: "p-report", title: "Interpretation is absent", text: "Reports get filed, not understood. Most people read only the numbers marked in red." },
  { img: "p-doctor", title: "Action is generic", text: "Eat healthy, exercise more is not a protocol." },
];

export function Problems() {
  const reveal = useReveal();
  const reduce = useReducedMotion();
  const outer = useRef(null);
  const track = useRef(null);
  // Pinned sideways scroll on desktop; a normal swipe row on phones or with reduced motion.
  const [pinned, setPinned] = useState(false);
  const [distance, setDistance] = useState(0);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const measure = () => {
      const on = mq.matches && !reduce;
      setPinned(on);
      if (track.current) setDistance(on ? Math.max(track.current.scrollWidth - window.innerWidth, 0) : 0);
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (track.current) ro.observe(track.current);
    window.addEventListener("resize", measure);
    mq.addEventListener?.("change", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
      mq.removeEventListener?.("change", measure);
    };
  }, [reduce]);

  // Page scroll through the tall outer box moves the cards from right to left.
  const { scrollYProgress } = useScroll({ target: outer, offset: ["start start", "end end"] });
  const x = useTransform(scrollYProgress, [0, 1], [0, -distance]);

  const step = () => Math.min(420, window.innerWidth * 0.4);
  const slide = (dir) => {
    if (pinned) window.scrollBy({ top: dir * step(), behavior: "smooth" });
    else track.current?.scrollBy({ left: dir * Math.min(420, track.current.clientWidth * 0.85), behavior: "smooth" });
  };

  return (
    <section ref={outer} className="relative bg-white" style={pinned ? { height: `calc(var(--tk-vh) + ${distance}px)` } : undefined}>
      <div className={pinned ? "sticky top-0 h-[var(--tk-vh)] flex flex-col justify-center overflow-hidden" : "py-16"}>
        <motion.div {...reveal()} className="text-center px-5">
          <span className="tkm-eyebrow-wide inline-flex items-center justify-center px-[1em] py-[0.65em] rounded-[6px] bg-[#0B0D1C] text-white" style={{ ...TYPE.eyebrow, paddingRight: "calc(1em - 0.132em)" }}>Four silent, compounding problems</span>
          <RiseText as="p" className="tkm-plead mt-5" style={{ ...TYPE.problemsLead, color: INK }} delay={0.1}>The real reason we aren’t living healthier, longer lives.</RiseText>
        </motion.div>

        <motion.div
          ref={track}
          style={pinned ? { x } : undefined}
          className={`mt-10 flex gap-4 px-5 md:px-[5%] pb-4 ${
            pinned ? "w-max" : "max-md:flex-col max-md:gap-3 md:overflow-x-auto md:snap-x md:snap-mandatory md:scroll-px-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          }`}
        >
          {PROBLEMS.map((p, i) => (
            <motion.article key={p.title} {...reveal(i * 0.1)} className="group relative shrink-0 snap-start w-full md:w-[430px] lg:w-[39.6vw] lg:max-w-[760px] aspect-[760/515] rounded-[clamp(20px,1.67vw,32px)] overflow-hidden bg-slate-900 text-white">
              <img src={`/hero/${p.img}.webp`} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover transition-transform duration-700 group-hover:scale-110" />
              {/* Soft blend: the blur and a dark gradient both fade in from the middle of the photo,
                  so there is no hard top edge on the caption area */}
              <div
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 h-[58%] backdrop-blur-md"
                style={{
                  maskImage: "linear-gradient(to bottom, transparent 0%, #000 55%)",
                  WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, #000 55%)",
                  background: "linear-gradient(to bottom, rgba(8,10,20,0) 0%, rgba(8,10,20,0.35) 45%, rgba(8,10,20,0.72) 100%)",
                }}
              />
              <div className="absolute inset-x-0 bottom-0 px-6 md:px-[10.5%] pb-6 md:pb-[6.5%]">
                <h3 className="tkm-ptitle" style={TYPE.problemTitle}>{p.title}</h3>
                <p className="tkm-ptext mt-[0.7em] text-white/85 max-w-[30em]" style={TYPE.problemText}>{p.text}</p>
              </div>
            </motion.article>
          ))}
          {/* Spacer so the last card keeps the same gap on the right */}
          <span aria-hidden="true" className="max-md:hidden shrink-0 w-px md:w-[calc(5vw-16px)]" />
        </motion.div>

        <div className="max-md:hidden mt-3 flex justify-center gap-3">
          {[[ChevronLeft, -1, "Previous card"], [ChevronRight, 1, "Next card"]].map(([Icon, dir, label]) => (
            <button key={label} type="button" aria-label={label} onClick={() => slide(dir)} className="w-10 h-10 rounded-full border border-slate-200 grid place-items-center text-slate-700 hover:bg-[#0B0D1C] hover:text-white transition-colors">
              <Icon className="w-5 h-5" />
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ── Your Biology. Decoded. : one card that changes while you scroll ──
   The card stays pinned in place. As the page scrolls through this section, the card's
   colour, text and phone screen switch to the next feature (no stacking cards). */
// Backgrounds from Figma: #EBF0F8 with a coloured glow from the bottom right.
// (Figma lists the solid colour first, but it sits underneath, so it goes last in CSS.)
const FEATURES = [
  { title: "Report Analysis", img: "app-report", tint: "radial-gradient(88.8% 186.78% at 75% 100%, rgba(185, 166, 255, 0.4) 0%, rgba(185, 166, 255, 0.4) 10%, rgba(185, 166, 255, 0) 64%)", text: "Upload your health reports and get AI-powered insights that explain key health markers in simpler terms, helping you better understand your results" },
  { title: "Medical Vault", img: "app-vault", tint: "radial-gradient(88.8% 186.78% at 75% 100%, rgba(185, 166, 255, 0.4) 0%, rgba(185, 166, 255, 0.2) 10%, rgba(185, 166, 255, 0) 64%)", text: "Store all your health reports and medical records in one secure place, and easily share them with your doctors through a link whenever needed." },
  { title: "Diet Plan", img: "app-diet", tint: "radial-gradient(88.8% 186.78% at 75% 100%, rgba(143, 211, 174, 0.4) 0%, rgba(143, 211, 174, 0.2) 10%, rgba(143, 211, 174, 0) 64%)", text: "Personalised meal recommendations tailored to your health goals, nutritional needs and daily lifestyle." },
  { title: "Health Score", img: "app-score", tint: "radial-gradient(88.8% 186.78% at 75% 100%, rgba(131, 227, 222, 0.4) 0%, rgba(131, 227, 222, 0.2) 10%, rgba(131, 227, 222, 0) 64%)", text: "Get a clear picture of your overall health through individual scores for Nutrition, Sleep, Fitness and Recovery." },
];
const STEP_VH = 70; // page scroll (in % of screen height) spent on each feature

export function Decoded() {
  const reveal = useReveal();
  const reduce = useReducedMotion();
  const track = useRef(null);
  const [active, setActive] = useState(0);
  const { scrollYProgress } = useScroll({ target: track, offset: ["start start", "end end"] });
  useMotionValueEvent(scrollYProgress, "change", (v) => {
    const i = Math.min(FEATURES.length - 1, Math.max(0, Math.floor(v * FEATURES.length)));
    setActive((a) => (a === i ? a : i));
  });
  const f = FEATURES[active];



  const swap = reduce
    ? { initial: false, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : { initial: { opacity: 0, y: 28 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: -28 }, transition: { duration: 0.45, ease: [0.22, 1, 0.36, 1] } };

  const intro = (
    <motion.div {...reveal()} className="text-center max-w-[900px] mx-auto">
      <RiseText as="h2" style={{ ...TYPE.decodedTitle, color: INK }}>
        Your Biology.
        <br />
        <span style={{ color: ACCENT }}>Decoded.</span>
      </RiseText>
      <p className="mt-5 max-w-[min(900px,92vw)] mx-auto text-center" style={{ ...TYPE.decodedLead, color: BODY }}>
        The TAKE app reads your lab reports, syncs your wearables, logs your meals and uses AI to turn it all into one clear picture of your health.
      </p>
    </motion.div>
  );

  return (
    <section id="services" className="bg-[#EFEFEF] pt-[clamp(32px,2.92vw,56px)] px-5 scroll-mt-24">
      {intro}

      {/* Tall scroll track; the card inside stays pinned while the page moves through it */}
      <div ref={track} className="relative" style={{ height: `calc(var(--tk-vh) + ${(FEATURES.length - 1) * STEP_VH} * var(--tk-vh) / 100)` }}>
        <div className="sticky top-0 h-[var(--tk-vh)] flex items-center pt-[84px] sm:pt-[90px] pb-4 sm:pb-5">
          <article className="relative w-full max-w-[min(356px,92vw)] md:max-w-[min(1565px,96vw)] mx-auto rounded-[28.8px] overflow-hidden shadow-[0_20px_50px_-30px_rgba(23,37,84,0.35)] h-[min(calc(var(--tk-vh)-104px),700px)] md:h-auto md:aspect-[1565/744] md:max-h-[calc(var(--tk-vh)-110px)]">
            {/* One colour layer per feature, cross-fading so the card colour changes smoothly. Each
                glow drifts slowly around the card (background-position animation) so it feels alive. */}
            <style>{`
              .tk-glow-drift{animation:tkGlowDrift 14s ease-in-out infinite alternate}
              @keyframes tkGlowDrift{
                0%{background-position:100% 100%}
                35%{background-position:60% 80%}
                70%{background-position:85% 40%}
                100%{background-position:30% 70%}
              }
              @media (prefers-reduced-motion:reduce){.tk-glow-drift{animation:none}}
            `}</style>
            {FEATURES.map((x, i) => (
              <div
                key={x.title}
                aria-hidden="true"
                className="tk-glow-drift absolute inset-0 transition-opacity duration-700"
                style={{
                  backgroundColor: "#EBF0F8",
                  backgroundImage: x.tint,
                  backgroundRepeat: "no-repeat",
                  backgroundSize: "150% 150%",
                  opacity: i === active ? 1 : 0,
                }}
              />
            ))}

            <div className="relative h-full grid grid-rows-[auto_1fr] md:grid-rows-none md:grid-cols-[1.15fr_1fr] items-start md:items-center gap-[clamp(24px,6vh,50px)] md:gap-6 p-8 md:p-0 md:pl-[6%] md:pr-[4%]">
              <div aria-live="polite">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div key={f.title} {...swap}>
                    <h3 className="tkm-ftitle" style={{ ...TYPE.featureTitle, color: INK }}>{f.title}</h3>
                    <p className="tkm-ftext mt-[0.8em] max-w-[19em]" style={{ ...TYPE.featureText, color: BODY }}>{f.text}</p>
                  </motion.div>
                </AnimatePresence>
              </div>

              <div className="relative h-full min-h-[240px] md:h-[90%] self-stretch md:self-center">
                <AnimatePresence initial={false}>
                  <motion.img
                    key={f.img}
                    src={`/hero/${f.img}.webp`}
                    alt={`${f.title} screen in the TAKE app`}
                    className="absolute inset-0 m-auto h-full w-auto object-contain"
                    initial={reduce ? { opacity: 0 } : { opacity: 0, y: 60, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={reduce ? { opacity: 0 } : { opacity: 0, y: -60, scale: 0.96 }}
                    transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
                  />
                </AnimatePresence>
              </div>
            </div>
          </article>
        </div>
      </div>
      {/* Preload the other phone screens so each swap is instant */}
      <div aria-hidden="true" className="hidden">
        {FEATURES.map((x) => <img key={x.img} src={`/hero/${x.img}.webp`} alt="" />)}
      </div>
    </section>
  );
}

/* ── Markers: three rows scrolling in alternate directions ─── */
const ROWS = [
  ["Diabetes", "Prediabetes", "Heart Disease", "High Cholesterol", "High Blood Pressure", "Stroke Risk", "Atherosclerosis", "Insulin Resistance"],
  ["PCOS Risk", "Cognitive Decline", "Brain Fog", "Chronic Inflammation", "Autoimmune Disease", "Cancer Risk", "Low Testosterone", "Thyroid Disorder"],
  ["Immune Dysfunction", "Vitamin D Deficiency", "Iron Deficiency", "Magnesium Deficiency", "Vitamin B12 Deficiency", "Obesity"],
];

export function Markers() {
  const reveal = useReveal();
  return (
    <section className="max-md:hidden bg-[#EEF2F8] py-16 md:py-[clamp(40px,3vw,60px)] overflow-hidden">
      <style>{`
        @keyframes tkRow{from{transform:translateX(0)}to{transform:translateX(-50%)}}
        .tk-row{display:flex;width:max-content;animation:tkRow 40s linear infinite}
        @media (prefers-reduced-motion:reduce){.tk-row{animation:none}.tk-row-wrap{overflow-x:auto}}
      `}</style>
      <RiseText as="h2" stagger={0.035} className="px-5 md:px-[5%] max-w-[min(1500px,86vw)]" style={{ ...TYPE.markersTitle, color: INK }}>
        Explore the markers, patterns and everyday factors that contribute to your health.
      </RiseText>
      <div className="mt-9 md:mt-[clamp(24px,1.8vw,36px)] space-y-[clamp(10px,1.3vw,25px)]">
        {ROWS.map((row, r) => (
          <div key={r} className="tk-row-wrap overflow-hidden">
            <div className="tk-row" style={{ animationDirection: r % 2 ? "reverse" : "normal", animationDuration: `${38 + r * 6}s` }}>
              {[...row, ...row, ...row, ...row].map((m, i) => (
                <span key={i} aria-hidden={i >= row.length} className="mr-[clamp(10px,1.35vw,26px)] px-[0.8em] py-[0.55em] rounded-full bg-[#E3E7EE] text-[#4A4F5C] whitespace-nowrap hover:bg-[#1E48B9] hover:text-white transition-colors" style={TYPE.chip}>
                  {m}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ── Testimonials: real videos ─────────────────────────────────
   Files are web-sized copies in /public/voices (720x1280 MP4 + a poster image each).
   Desktop: hovering a card plays a silent preview. Click / tap: opens the video large with
   sound in a pop-up player (Esc, the close button or a click outside closes it). */
// voice-7 (the cliff-top video) was removed from the site on request.
const VOICES = Array.from({ length: 6 }, (_, i) => ({ src: `/voices/voice-${i + 1}.mp4`, poster: `/voices/voice-${i + 1}.jpg` }));

function VoiceCard({ v, i, onOpen, reveal, copy = false }) {
  const ref = useRef(null);
  const preview = (on) => {
    const el = ref.current;
    if (!el || !window.matchMedia("(hover: hover)").matches) return;
    if (on) {
      el.muted = true;
      el.play().catch(() => {});
    } else {
      el.pause();
      el.currentTime = 0;
    }
  };
  return (
    <motion.button
      type="button"
      {...reveal(i * 0.06)}
      whileHover={{ y: -8 }}
      onMouseEnter={() => preview(true)}
      onMouseLeave={() => preview(false)}
      onFocus={() => preview(true)}
      onBlur={() => preview(false)}
      onClick={() => onOpen(i)}
      aria-label={`Play customer video ${i + 1}`}
      // The second copy in the endless row is only there to make the loop seamless
      aria-hidden={copy || undefined}
      tabIndex={copy ? -1 : undefined}
      className="group relative shrink-0 w-[56vw] md:w-[clamp(220px,18.5vw,355px)] aspect-[9/16] rounded-xl overflow-hidden bg-[#5E6870] focus:outline-none focus-visible:ring-4 focus-visible:ring-[#1E48B9]/40"
    >
      <video
        ref={ref}
        src={v.src}
        poster={v.poster}
        muted
        loop
        playsInline
        preload="none"
        className="absolute inset-0 w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
      />
      <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-black/45 to-transparent" />
      <span className="absolute left-3 bottom-3 w-9 h-9 rounded-full bg-white/25 backdrop-blur-sm grid place-items-center text-white group-hover:bg-white group-hover:text-[#1E48B9] transition-colors" aria-hidden="true">
        <Play className="w-3.5 h-3.5 fill-current" />
      </span>
    </motion.button>
  );
}

export function Voices() {
  const reveal = useReveal();
  const [open, setOpen] = useState(-1);
  const playerRef = useRef(null);

  useEffect(() => {
    if (open < 0) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") setOpen(-1);
      if (e.key === "ArrowRight") setOpen((n) => (n + 1) % VOICES.length);
      if (e.key === "ArrowLeft") setOpen((n) => (n - 1 + VOICES.length) % VOICES.length);
    };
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
    <section className="bg-white py-16 md:py-24 overflow-hidden">
      <RiseText as="h2" style={{ ...TYPE.sectionTitle, color: INK }} className="text-center px-5">
        This Is What People
        <br />
        Say About <span style={{ color: ACCENT }}>TAKE</span>
      </RiseText>
      {/* Endless sideways row: the cards are listed twice and the row slides by exactly one
          set, so it loops without a jump. It keeps moving on hover. */}
      <style>{`
        .tk-voices-row{display:flex;gap:8px;width:max-content;animation:tkVoices 55s linear infinite}
        @keyframes tkVoices{from{transform:translateX(0)}to{transform:translateX(calc(-50% - 4px))}}
        @media (prefers-reduced-motion:reduce){.tk-voices-wrap{overflow-x:auto}.tk-voices-row{animation:none}}
      `}</style>
      <div className="tk-voices-wrap mt-10 overflow-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="tk-voices-row">
          {[0, 1].map((copy) =>
            VOICES.map((v, i) => (
              <VoiceCard key={`${copy}-${v.src}`} v={v} i={i} onOpen={setOpen} reveal={reveal} copy={copy === 1} />
            )),
          )}
        </div>
      </div>

      {/* Pop-up player */}
      <AnimatePresence>
        {open >= 0 && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Customer video"
            data-lenis-prevent
            className="fixed inset-0 z-[70] bg-[#0B0D1C]/85 backdrop-blur-sm grid place-items-center p-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setOpen(-1)}
          >
            <motion.div
              key={open}
              className="relative h-[min(86svh,860px)] aspect-[9/16] max-w-[92vw] rounded-2xl overflow-hidden bg-black shadow-2xl"
              initial={{ scale: 0.92, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
            >
              <video ref={playerRef} src={VOICES[open].src} poster={VOICES[open].poster} controls autoPlay playsInline className="w-full h-full object-contain bg-black" />
            </motion.div>
            <button type="button" aria-label="Close video" onClick={() => setOpen(-1)} className="absolute top-[max(16px,env(safe-area-inset-top))] right-4 w-11 h-11 rounded-full bg-white/15 hover:bg-white/25 text-white text-2xl leading-none grid place-items-center">
              &times;
            </button>
            <button type="button" aria-label="Previous video" onClick={(e) => { e.stopPropagation(); setOpen((n) => (n - 1 + VOICES.length) % VOICES.length); }} className="hidden sm:grid absolute left-4 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-white/15 hover:bg-white/25 text-white place-items-center">
              <ChevronLeft className="w-5 h-5" />
            </button>
            <button type="button" aria-label="Next video" onClick={(e) => { e.stopPropagation(); setOpen((n) => (n + 1) % VOICES.length); }} className="hidden sm:grid absolute right-4 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-white/15 hover:bg-white/25 text-white place-items-center">
              <ChevronRight className="w-5 h-5" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

/* ── Health starts with what you take ──────────────────────── */
const PRODUCTS = [
  { img: "product-berberine", name: "99% PURE Berberine HCL", line: "Berberine that's easy on your gut.", bg: "#FFB0B0", sub: "#6B5F5F", cta: "SHOP", to: "https://shop.take.health" },
  { img: "product-magnesium", name: "Magnesium 300 mg", line: "Magnesium glycinate for muscle relaxation and restful sleep.", bg: "#F8C6EE", sub: "#6D5A69", cta: "NOTIFY ME", to: "https://shop.take.health" },
  { img: "product-coq10", name: "CoQ10 200 mg", line: "Ubiquinone for heart health and cellular energy.", bg: "#FFD3A1", sub: "#6E5D4B", cta: "NOTIFY ME", to: "https://shop.take.health" },
];

/* One product at a time; it changes every few seconds and pauses while hovered or focused. */
function ProductCarousel() {
  const reduce = useReducedMotion();
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (reduce || paused) return undefined;
    const id = setInterval(() => setI((n) => (n + 1) % PRODUCTS.length), 3800);
    return () => clearInterval(id);
  }, [reduce, paused]);
  const p = PRODUCTS[i];
  return (
    <motion.div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      animate={{ backgroundColor: p.bg }}
      transition={{ duration: 0.6 }}
      className="mt-8 w-full max-w-[min(545px,100%)] rounded-[clamp(36px,4.8vw,92px)] px-4 sm:px-[clamp(20px,2vw,38px)] pt-[clamp(14px,1.6vw,30px)] pb-[clamp(10px,1vw,18px)]"
      aria-roledescription="carousel"
      aria-label="TAKE products"
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={p.name}
          initial={reduce ? false : { opacity: 0, x: 30 }}
          animate={{ opacity: 1, x: 0 }}
          exit={reduce ? undefined : { opacity: 0, x: -30 }}
          transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
          className="flex items-center gap-3 sm:gap-4"
          aria-live="polite"
        >
          <img src={`/hero/${p.img}.webp`} alt={p.name} className="w-16 h-16 sm:w-[clamp(72px,5.3vw,102px)] sm:h-[clamp(72px,5.3vw,102px)] shrink-0 rounded-[22px] object-cover bg-white" />
          <div className="flex-1 min-w-0">
            <p className="text-[13px] sm:text-[clamp(14px,0.9vw,17px)] font-semibold text-black leading-snug">{p.name}</p>
            <p className="mt-1.5 text-[12px] sm:text-[clamp(13px,0.9vw,17px)] leading-snug" style={{ color: p.sub }}>{p.line}</p>
          </div>
          <a
            href={p.to}
            {...(p.to.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
            className={`shrink-0 px-4 sm:px-5 py-3 rounded-2xl text-[13px] sm:text-[clamp(14px,1.05vw,20px)] font-medium text-[#1E2FD8] hover:scale-105 active:scale-95 transition-transform ${p.cta === "SHOP" ? "bg-white" : "bg-transparent tracking-wide"}`}
          >
            {p.cta}
          </a>
        </motion.div>
      </AnimatePresence>
      <div className="mt-3 flex justify-center items-center gap-1">
        {PRODUCTS.map((x, n) => (
          <button
            key={x.name}
            type="button"
            aria-label={`Show ${x.name}`}
            aria-current={n === i}
            onClick={() => setI(n)}
            className={`h-[5px] rounded-full bg-black transition-all duration-300 ${n === i ? "w-6" : "w-[5px] opacity-60 hover:opacity-100"}`}
          />
        ))}
      </div>
    </motion.div>
  );
}

export function Support() {
  const reveal = useReveal();
  const reduce = useReducedMotion();
  return (
    <section className="relative overflow-hidden bg-[#EBEBEA] flex flex-col lg:block lg:aspect-[2.76/1] lg:min-h-[460px]">
      <motion.img
        src="/hero/capsule-woman.webp"
        alt="A woman holding two capsules"
        loading="lazy"
        className="order-2 lg:order-none w-full h-[360px] md:h-[460px] object-cover object-[78%_30%] lg:absolute lg:inset-0 lg:h-full lg:object-[right_30%]"
        {...(reduce ? {} : { initial: { scale: 1.1 }, whileInView: { scale: 1 }, viewport: { once: true }, transition: { duration: 1.8, ease: "easeOut" } })}
      />
      <motion.div {...reveal()} className="order-1 lg:order-none relative px-5 md:px-[5%] py-10 md:py-14 lg:py-0 lg:h-full lg:flex lg:flex-col lg:justify-center lg:max-w-[min(900px,52vw)]">
        <span className="self-start inline-flex items-center justify-center px-[0.9em] py-[0.8em] rounded-md bg-[#0B0D1C] max-md:bg-[#1E2FB8] text-white" style={{ ...TYPE.eyebrow, paddingRight: "calc(0.9em - 0.132em)" }}>Support</span>
        <RiseText as="h2" className="mt-5" style={{ ...TYPE.supportTitle, color: INK }}>
          Health Starts With
          <br />
          What You <span style={{ color: ACCENT }}>Take</span>
        </RiseText>
        <p className="mt-4 max-w-[19em]" style={{ ...TYPE.supportText, color: BODY }}>
          We act on what your data says, with <b style={{ fontWeight: 500, color: INK }}>TAKE+</b> and our own science-backed formulations, starting with TAKE Liposomal Berberine HCL.
        </p>
        <ProductCarousel />
      </motion.div>
    </section>
  );
}

/* ── Girl with phone ───────────────────────────────────────── */
export function Moment() {
  const reveal = useReveal();
  const reduce = useReducedMotion();
  return (
    <section className="bg-white py-20 md:py-28 px-5 flex justify-center">
      <motion.div {...reveal(0, 50)}>
        <motion.img
          src="/hero/girl-phone.webp"
          alt="A smiling woman using the TAKE app on her phone"
          loading="lazy"
          className="w-[min(600px,90vw)] h-auto"
          animate={reduce ? undefined : { y: [0, -12, 0] }}
          transition={{ duration: 6, repeat: Infinity, ease: "easeInOut" }}
        />
      </motion.div>
    </section>
  );
}

/* ── Sharpen: coming soon (blood test) ─────────────────────── */
export function Sharpen() {
  const reveal = useReveal();
  const reduce = useReducedMotion();
  const side = (x, delay) =>
    reduce ? {} : { initial: { opacity: 0, x }, whileInView: { opacity: 1, x: 0 }, viewport: { once: true, amount: 0.4 }, transition: { duration: 0.9, delay, ease: [0.22, 1, 0.36, 1] } };
  const fade = "radial-gradient(ellipse 62% 70% at 50% 55%, #000 62%, transparent 100%)";

  return (
    <>
    <section className="bg-black overflow-hidden">
      <h2 className="sr-only">Sharpen : Coming Soon</h2>
      <motion.img
        src="/hero/sharpen-title.webp"
        alt=""
        loading="lazy"
        className="block w-full max-w-[1600px] mx-auto h-auto"
        {...(reduce ? {} : { initial: { opacity: 0, scale: 0.9 }, whileInView: { opacity: 1, scale: 1 }, viewport: { once: true, amount: 0.4 }, transition: { duration: 1.4, ease: [0.22, 1, 0.36, 1] } })}
      />
    </section>
    <section className="relative overflow-hidden pt-16 md:pt-20" style={{ background: "radial-gradient(ellipse 70% 70% at 50% 30%, #F3F8FF 0%, #D9EAFD 55%, #BFDCFB 100%)" }}>
      <motion.h2 {...reveal()} style={display} className="text-center text-[28px] md:text-[44px] font-bold px-5">
        <span className="text-[#1E2FB8]">Sharpen</span> : Coming Soon
      </motion.h2>

      <div className="max-w-[1040px] mx-auto mt-8 px-5 grid md:grid-cols-[1fr_260px_1fr] gap-6 items-start">
        <motion.div {...side(-40, 0.1)} className="order-1 md:pt-10 text-center md:text-left">
          <p className="text-[16px] font-bold leading-snug">
            Your watch knows how you slept.
            <br />
            Your blood knows why.
          </p>
          <p className="mt-5 text-[15px] leading-relaxed text-slate-700">See how your markers move over time, all in the TAKE app.</p>
        </motion.div>

        <motion.div {...reveal(0.2, 80)} className="order-3 md:order-2 self-end flex justify-center">
          <motion.img
            src="/hero/blood-hand.webp"
            alt="A hand holding a blood sample tube"
            loading="lazy"
            className="w-[230px] md:w-full h-auto mix-blend-multiply"
            style={{ maskImage: fade, WebkitMaskImage: fade }}
            animate={reduce ? undefined : { y: [8, -4, 8], rotate: [-1, 1, -1] }}
            transition={{ duration: 7, repeat: Infinity, ease: "easeInOut" }}
          />
        </motion.div>

        <motion.div {...side(40, 0.25)} className="order-2 md:order-3 md:pt-6 text-center md:text-left">
          <p className="text-[22px] md:text-[28px] leading-[1.25] tracking-tight">Book your blood test in the app. Pick a slot, and we collect your sample.</p>
          <span className="mt-5 inline-grid place-items-center h-11 px-6 rounded-full text-white text-[13px] font-bold cursor-default select-none" style={{ backgroundColor: BLUE }}>
            Coming Soon
          </span>
        </motion.div>
      </div>
    </section>
    </>
  );
}

/* ── Thousands of 5 star reviews: endless sliding cards ─────── */
const REVIEWS = [
  { text: "Uploaded my thyroid report at 11pm and finally understood what TSH actually means. No more googling at midnight.", name: "Priya S.", city: "Pune" },
  { text: "My dad's reports were in four WhatsApp chats and one plastic folder. Now they're all in one place. The doctor was impressed.", name: "Arjun M.", city: "Thane" },
  { text: "I clicked a photo of my dal chawal expecting nothing. It broke down the protein properly. Little bit shocked honestly.", name: "Sneha K.", city: "Bengaluru" },
  { text: "Connected my Apple Watch in two minutes. The Health Score makes sense of the data I'd been ignoring for a year.", name: "Rahul D.", city: "Mumbai" },
  { text: "Vitamin D said 14 on my report. TAKE explained it in plain words and what to ask my doctor next. That's all I wanted.", name: "Meera J.", city: "Ahmedabad" },
  { text: "Was skeptical. Another health app. But the report explanation is genuinely the clearest I've seen.", name: "Karan V.", city: "Delhi" },
  { text: "I use WHOOP for recovery and TAKE to see it next to my blood work. Different picture altogether.", name: "Aditya R.", city: "Gurugram" },
  { text: "My mom is 62 and she uses it herself. That says everything about how simple it is.", name: "Nikita P.", city: "Nagpur" },
  { text: "The diet plan doesn't tell me to eat quinoa every day. It actually knows what an Indian kitchen looks like.", name: "Fatima Q.", city: "Hyderabad" },
  { text: "I don't own a smartwatch. Still got a lot out of it just from my reports and meals.", name: "Vikram S.", city: "Jaipur" },
  { text: "Got my lipid profile in the morning, had it explained by lunch. Saved me one confused doctor visit.", name: "Ananya B.", city: "Kolkata" },
  { text: "Health Coach answered my question on HbA1c without making me feel stupid for asking.", name: "Siddharth N.", city: "Chennai" },
  { text: "Logging meals used to feel like homework. Here it's one photo and done.", name: "Ritika G.", city: "Chandigarh" },
  { text: "Found my 2022 report in five seconds when my new doctor asked for it. Small thing, big relief.", name: "Manish T.", city: "Navi Mumbai" },
  { text: "Body Signals picked up that my sleep drops every time I eat late. I knew it, but seeing it made me change it.", name: "Tanvi L.", city: "Mumbai" },
  { text: "Clean app. No ads, no noise. Feels premium without trying too hard.", name: "Rohit A.", city: "Indore" },
  { text: "Shared my report summary with my wife so she could actually follow along. Very useful.", name: "Deepak H.", city: "Lucknow" },
  { text: "Started for my reports, stayed for the Health Score. I check it every morning now.", name: "Ishita C.", city: "Bengaluru" },
];

function Stars() {
  return (
    <span className="flex gap-0.5 text-[#F59E5B]" aria-label="5 out of 5 stars">
      {Array.from({ length: 5 }).map((_, i) => (
        <svg key={i} viewBox="0 0 20 20" className="w-[clamp(13px,0.95vw,18px)] h-[clamp(13px,0.95vw,18px)] fill-current" aria-hidden="true">
          <path d="M10 1.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L10 14.9l-5.2 2.7 1-5.8L1.5 7.7l5.9-.9z" />
        </svg>
      ))}
    </span>
  );
}

export function Reviews() {
  const reveal = useReveal();
  const loop = [...REVIEWS, ...REVIEWS];
  return (
    // Figma frame: 1920 wide, 56px top and bottom padding, ~70px between heading and cards
    <section id="reviews" className="bg-white pt-14 pb-14 overflow-hidden scroll-mt-24">
      <style>{`
        .tk-reviews ul{display:flex;width:max-content;animation:tkReviews 130s linear infinite}
        @keyframes tkReviews{from{transform:translateX(0)}to{transform:translateX(-50%)}}
        @media (prefers-reduced-motion:reduce){.tk-reviews{overflow-x:auto}.tk-reviews ul{animation:none}}
      `}</style>
      <motion.div {...reveal()} className="text-center px-5">
        <RiseText as="h2" className="tkm-rtitle" style={{ ...TYPE.reviewsTitle, color: INK }}>
          Thousands Of
          <br />
          <span style={{ color: ACCENT }}>5 Star</span> Reviews
        </RiseText>
        <p className="tkm-rsub mt-4" style={{ ...TYPE.reviewsSub, color: INK }}>Reviews from Take customers that have seen health improvements</p>
      </motion.div>

      <div className="tk-reviews mt-[clamp(32px,3.66vw,70px)]">
        <ul>
          {loop.map((r, i) => (
            <li
              key={i}
              aria-hidden={i >= REVIEWS.length}
              className="shrink-0 w-[clamp(220px,14.5vw,290px)] min-h-[clamp(170px,11vw,215px)] mx-[clamp(6px,0.45vw,9px)] rounded-[clamp(10px,0.7vw,14px)] bg-[#F3F2F0] p-[clamp(16px,1.1vw,22px)] flex flex-col hover:-translate-y-1.5 transition-transform duration-300"
            >
              <Stars />
              <p className="mt-[1em]" style={{ ...TYPE.reviewQuote, color: INK }}>&ldquo;{r.text}&rdquo;</p>
              <p className="mt-auto pt-3" style={{ ...TYPE.reviewName, color: INK }}>
                {r.name} <span style={{ fontWeight: 400, color: "#6B7080" }}>{r.city}</span>
              </p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/* ── Take Health Compares: glass table over a blurred photo ─── */
const YES = "yes";
const NO = "no";
const COMPARE = [
  ["Lab reports explained in plain language", YES, "Rarely", "A PDF you can't read"],
  ["All your reports and prescriptions in one private vault", YES, NO, "Folders and WhatsApp downloads"],
  ["Snap your plate, and your meals are read beside your markers", YES, "Calories only", NO],
  ["Apple Watch and WHOOP sync directly", YES, "One device", NO],
  ["Other wearables through Apple Health or Google Health Connect", YES, "Sometimes", NO],
  ["One Health Score across fitness, recovery, sleep and nutrition", YES, "One metric", NO],
  ["Diet plan and health coach built on your own data", YES, "Generic plans", NO],
  ["Body Signals that spot patterns over time", YES, NO, NO],
  ["Clear questions to take to your doctor", YES, NO, NO],
];

function Cell({ v }) {
  if (v === YES) return <span aria-label="Yes" className="text-white text-[1.2em]">✓</span>;
  if (v === NO) return <span aria-label="No" className="text-white/55 text-[1.1em]">×</span>;
  return <span className="text-white" style={{ fontWeight: 500 }}>{v}</span>;
}

export function Compare() {
  const reveal = useReveal();
  const reduce = useReducedMotion();
  return (
    <section className="relative overflow-hidden py-[clamp(32px,2.92vw,56px)] px-4">
      <motion.img
        src="/hero/compare-bg.webp"
        alt=""
        aria-hidden="true"
        loading="lazy"
        className="absolute inset-0 w-full h-full object-cover"
        {...(reduce ? {} : { animate: { scale: [1, 1.08, 1] }, transition: { duration: 18, repeat: Infinity, ease: "easeInOut" } })}
      />

      <motion.div
        {...reveal(0, 50)}
        className="relative max-w-[min(1570px,92vw)] mx-auto rounded-[28px] backdrop-blur-xl border border-white/25 shadow-[0_30px_80px_-30px_rgba(0,0,0,0.5)] px-4 sm:px-10 md:px-[clamp(40px,4vw,76px)] py-[clamp(32px,2.92vw,56px)]"
        style={{ background: "linear-gradient(180deg, rgba(0, 0, 0, 0.1792) 0%, rgba(0, 0, 0, 0.56) 100%)" }}
      >
        <RiseText as="h2" style={TYPE.compareTitle} className="tkm-ctitle text-center text-white">Take Health Compares</RiseText>

        <div className="mt-[clamp(28px,2.93vw,56.22px)] overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:[scrollbar-width:thin]">
          <div className="group/cmp relative min-w-[560px] md:min-w-[620px]">
          {/* TAKE column highlight: grey glass, and on hover a blue fill with an arched top rises up it */}
          <div aria-hidden="true" className="absolute top-0 bottom-0 left-[46%] w-[13%] rounded-2xl overflow-hidden bg-white/20">
            <span
              className="absolute inset-0 translate-y-full [@media(hover:hover)]:group-hover/cmp:translate-y-0 rounded-t-[50%_56px] [@media(hover:hover)]:group-hover/cmp:rounded-t-2xl transition-[transform,border-radius] duration-700 motion-reduce:transition-none"
              style={{ background: "linear-gradient(180deg,#2347C9 0%,#1E2F8F 55%,#1A1745 100%)", transitionTimingFunction: "cubic-bezier(0.22,1,0.36,1)" }}
            />
          </div>
          <table className="tkm-crow relative w-full table-fixed text-white border-collapse [overflow-wrap:break-word]" style={TYPE.compareRow}>
            <caption className="sr-only">TAKE compared with other health apps and the usual way</caption>
            <thead>
              <tr>
                <th scope="col" className="w-[46%]" />
                <th scope="col" className="w-[13%] py-4" style={{ ...TYPE.compareHead, letterSpacing: "0.018em" }}>TAKE</th>
                <th scope="col" className="w-[17%] py-4" style={TYPE.compareHead}>Other<br />health apps</th>
                <th scope="col" className="w-[24%] py-4 text-left pl-3" style={TYPE.compareHead}>The usual way</th>
              </tr>
            </thead>
            <tbody>
              {COMPARE.map(([label, take, other, usual], i) => (
                <motion.tr
                  key={label}
                  className="border-t border-white/25"
                  {...(reduce ? {} : { initial: { opacity: 0, x: -16 }, whileInView: { opacity: 1, x: 0 }, viewport: { once: true }, transition: { duration: 0.5, delay: 0.1 + i * 0.06 } })}
                >
                  <th scope="row" className="text-left font-normal py-[0.9em] pr-4">{label}</th>
                  <td className="text-center"><Cell v={take} /></td>
                  <td className="text-center"><Cell v={other} /></td>
                  <td className="text-left pl-3"><Cell v={usual} /></td>
                </motion.tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      </motion.div>
    </section>
  );
}

/* ── The Loop That Keeps You Young: steps light up around a circle ── */
// Measured from the Figma frame (1920 x 1442). The ring is 1174px across (61.15% of the width),
// its top 420px down the section, so only its upper half shows. Each step has a dot on the ring
// (angle: 0 = right, clockwise) and a label offset from that dot (% of the ring's width).
// On phones the whole ring shows, so each step has its own spot (m: [angle, dx, dy]).
const LOOP = [
  { label: "Diagnose", angle: 180, dx: -12.4, dy: 0, m: [148, 0, -8.6] },
  { label: "Interpret", angle: 243.7, dx: -3.5, dy: -5.6, m: [192, 1.5, -8.6] },
  { label: "Personalise", angle: 298.1, dx: 11, dy: -3.3, m: [32, 0, 10.5] },
  { label: "Act", angle: 353, dx: 8, dy: -0.4, m: [324, 3, -10] },
  { label: "Measure", angle: 25.3, dx: 11.1, dy: 0, m: [270, 0, -8.6] },
];
const ringPoint = (deg) => {
  const rad = (deg * Math.PI) / 180;
  return [50 + 50 * Math.cos(rad), 50 + 50 * Math.sin(rad)];
};

function usePhone() {
  const q = "(max-width: 767px)";
  const [phone, setPhone] = React.useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  React.useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setPhone(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return phone;
}

export function Loop() {
  const reduce = useReducedMotion();
  const reveal = useReveal();
  const phone = usePhone();
  const [active, setActive] = React.useState(0);
  React.useEffect(() => {
    if (reduce) return undefined;
    const id = setInterval(() => setActive((a) => (a + 1) % LOOP.length), 1600);
    return () => clearInterval(id);
  }, [reduce]);

  return (
    <section className="relative overflow-hidden bg-[#2F7FE0] text-white aspect-[402/632] md:aspect-[1920/1442]">
      {/* Phones: tall sky behind, the photo sits at the bottom and fades into it */}
      <img src="/hero/loop-sky.webp" alt="" aria-hidden="true" className="md:hidden absolute inset-0 w-full h-full object-cover" />
      <motion.img
        src="/hero/loop.webp"
        alt="A father carrying his laughing son on his shoulders under a blue sky"
        loading="lazy"
        className="md:hidden absolute left-[-37%] bottom-[-5%] w-[178%] max-w-none h-auto [mask-image:linear-gradient(to_bottom,transparent_0%,black_30%)] [-webkit-mask-image:linear-gradient(to_bottom,transparent_0%,black_30%)]"
        {...(reduce ? {} : { initial: { scale: 1.06 }, whileInView: { scale: 1 }, viewport: { once: true }, transition: { duration: 2, ease: "easeOut" } })}
      />
      <motion.img
        src="/hero/loop.webp"
        alt="A father carrying his laughing son on his shoulders under a blue sky"
        loading="lazy"
        className="max-md:hidden absolute inset-0 w-full h-full object-cover object-[50%_55%]"
        {...(reduce ? {} : { initial: { scale: 1.1 }, whileInView: { scale: 1 }, viewport: { once: true }, transition: { duration: 2, ease: "easeOut" } })}
      />
      <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-b from-[#1E64D8]/35 via-transparent to-transparent" />
      <style>{`
        .tk-orbit{animation:tkOrbit 40s linear infinite;will-change:transform}
        .tk-orbit-rev{transform-origin:0 0;animation:tkOrbit 40s linear infinite reverse}
        @keyframes tkOrbit{to{transform:rotate(360deg)}}
        @media (prefers-reduced-motion:reduce){.tk-orbit,.tk-orbit-rev{animation:none}}
      `}</style>

      <div className="relative px-5 md:px-[6.25%] pt-[clamp(36px,11vw,56px)] md:pt-[5.1%] flex flex-col md:flex-row md:items-start md:justify-between gap-4 md:gap-8">
        <RiseText as="h2" style={TYPE.loopTitle} className="max-w-[11em] md:max-w-[9em]">
          The Loop That Keeps You Young
        </RiseText>
        <motion.p {...reveal(0.15)} className="md:w-[38%] md:shrink-0 max-md:max-w-[88%] md:pt-[0.35em]" style={{ ...TYPE.loopText, ...(phone ? { fontSize: "clamp(17px,5.3vw,23px)", lineHeight: 1.18 } : {}) }}>
          <b style={{ fontWeight: phone ? 600 : 500 }}>This is continuous health intelligence:</b> every action is measured, and every measurement shapes the next action
        </motion.p>
      </div>

      {/* Large ring, only its top half in view. It draws itself in when the section appears;
          the five steps then light up one after another. */}
      <div className="absolute left-1/2 -translate-x-1/2 top-[50.5%] md:top-[29.1%] w-[82vw] md:w-[61.15%] aspect-square">
        <svg viewBox="0 0 100 100" className="absolute inset-0 w-full h-full overflow-visible" aria-hidden="true">
          <motion.circle
            cx="50" cy="50" r="49.8" fill="none" stroke="white" strokeWidth="0.28" strokeLinecap="round"
            transform="rotate(180 50 50)"
            initial={reduce ? false : { pathLength: 0, opacity: 0 }}
            whileInView={{ pathLength: 1, opacity: 0.95 }}
            viewport={{ once: true, amount: 0.3 }}
            transition={{ duration: 2, ease: [0.22, 1, 0.36, 1] }}
          />
        </svg>
        <ol>
          {LOOP.map((s, i) => {
            const [x, y] = ringPoint(phone ? s.m[0] : s.angle);
            const [dx, dy] = phone ? [s.m[1], s.m[2]] : [s.dx, s.dy];
            const on = i === active || reduce;
            return (
              <motion.li
                key={s.label}
                initial={reduce ? false : { opacity: 0, scale: 0.85 }}
                whileInView={{ opacity: 1, scale: 1 }}
                viewport={{ once: true, amount: 0.3 }}
                transition={{ duration: 0.6, delay: 0.6 + i * 0.15, ease: [0.22, 1, 0.36, 1] }}
              >
                {/* Dot on the ring */}
                <span aria-hidden="true" className="absolute w-0 h-0" style={{ left: `${x}%`, top: `${y}%` }}>
                  <span className={`absolute -translate-x-1/2 -translate-y-1/2 w-[clamp(14px,1.98vw,38px)] h-[clamp(14px,1.98vw,38px)] rounded-full grid place-items-center transition-colors duration-500 ${on ? "bg-white/55" : "bg-white/30"}`}>
                    <span className="w-[30%] h-[30%] rounded-full bg-white" />
                  </span>
                </span>
                {/* Label beside its dot */}
                <span className="absolute w-0 h-0" style={{ left: `${x + dx}%`, top: `${y + dy}%` }}>
                  <span
                    style={TYPE.loopPill}
                    className={`absolute left-0 top-0 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap px-[1.15em] py-[0.4em] rounded-full backdrop-blur-md transition-[background-color,color] duration-500 ${
                      on ? "bg-white text-[#1E48B9]" : "bg-white/25 text-white"
                    }`}
                  >
                    {s.label}
                  </span>
                </span>
              </motion.li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

/* ── Frequently Asked Questions: one answer open at a time ──── */
// Approved FAQ copy. "Is my health data safe?" is left out until the wording on encryption,
// storage and data sharing is confirmed; add it here as { q, a } when it arrives.
const FAQS = [
  { q: "What is TAKE?", a: "One app for your whole health picture. Your lab reports, wearable data and daily nutrition sit in one place, so you can see how your health is trending over time, not one report at a time." },
  { q: "How do I add my blood reports?", a: "Upload the PDF or a photo of your lab report. TAKE explains your results in plain language and lines them up with your past reports, so you can spot what’s changing." },
  { q: "Do you collect blood samples?", a: "Not right now. Get your test done at the lab you prefer and upload the report to TAKE." },
  { q: "Which wearables does TAKE work with?", a: "Apple Watch and WHOOP connect directly. Other watches and bands, like Fitbit, Garmin or Samsung, connect through Apple Health on iPhone or Health Connect on Android." },
  { q: "Do I need a smartwatch to use TAKE?", a: "No. Reports and the Nutrition Log work without one. A wearable adds your sleep, activity and recovery data." },
  { q: "What is Body Signals?", a: "Body Signals spots patterns across your sleep, activity and meals, like how a late dinner shows up in your sleep, so you can see what’s actually changing for you." },
  { q: "Is TAKE free?", a: "Yes, the core app is free. TAKE+ starts at an introductory ₹299 a month and adds AI explanations of every biomarker in your reports, an AI Health Coach, meal recommendations and food analysis from a photo." },
  { q: "Does TAKE replace my doctor?", a: "No. TAKE helps you understand your numbers and walk into appointments with better questions. Diagnosis and treatment stay with your doctor." },
];

export function FAQ() {
  const reveal = useReveal();
  const [open, setOpen] = React.useState(0);
  return (
    <section id="faq" className="bg-[#F1F5F9] py-[clamp(32px,2.92vw,56px)] px-5 scroll-mt-24">
      <RiseText as="h2" style={{ ...TYPE.faqTitle, color: INK }} className="text-center">
        Frequently
        <br />
        Asked <span style={{ color: ACCENT }}>Questions</span>
      </RiseText>

      <div className="mt-[clamp(20px,1.67vw,32px)] max-w-[min(1060px,92vw)] mx-auto space-y-[clamp(10px,1vw,20px)]">
        {FAQS.map((f, i) => {
          const isOpen = open === i;
          const id = `faq-${i}`;
          return (
            <motion.div
              key={f.q}
              {...reveal(i * 0.06, 20)}
              className={`rounded-[24px] transition-[background-color,box-shadow] duration-300 ${
                isOpen ? "bg-white shadow-[0_12px_32px_-20px_rgba(30,47,184,0.35)]" : "bg-[#E8EDF5] hover:bg-[#E1E8F2]"
              }`}
            >
              <h3>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={id}
                  onClick={() => setOpen(isOpen ? -1 : i)}
                  className="w-full flex items-center justify-between gap-4 text-left px-5 md:px-6 py-4 md:py-5 rounded-[24px] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E2FB8] tkm-faqq"
                  style={{ ...TYPE.faqQuestion, color: INK }}
                >
                  {f.q}
                  {/* + turns into x by rotating 45 degrees; the circle goes light blue when open */}
                  <span
                    aria-hidden="true"
                    className={`shrink-0 w-8 h-8 md:w-9 md:h-9 rounded-full grid place-items-center transition-all duration-300 ${isOpen ? "bg-[#DFE6F3] rotate-45" : "bg-white"}`}
                  >
                    <svg viewBox="0 0 14 14" className="w-3.5 h-3.5" fill="none" stroke={INK} strokeWidth="1.4" strokeLinecap="round">
                      <path d="M7 1.5v11M1.5 7h11" />
                    </svg>
                  </span>
                </button>
              </h3>
              <motion.div
                id={id}
                role="region"
                initial={false}
                animate={{ height: isOpen ? "auto" : 0, opacity: isOpen ? 1 : 0 }}
                transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
                className="overflow-hidden"
              >
                <p className="tkm-faqa px-5 md:px-6 pb-6 max-w-[92%]" style={{ ...TYPE.faqAnswer, color: "#5B6475" }}>{f.a}</p>
              </motion.div>
            </motion.div>
          );
        })}
      </div>
    </section>
  );
}
