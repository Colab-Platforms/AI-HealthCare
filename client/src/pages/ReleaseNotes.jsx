import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import SEO from "../hooks/useSEO";
import TakeNav from "./TakeNav";
import TakeFooter from "./TakeFooter";
import RiseText from "./TakeText";
import RELEASES from "./releaseNotesData";
import { StoreButtons } from "./StoreButtons";
import { TYPE, DIATYPE, FOUNDERS, INK, BODY } from "./takeType";

/* Release notes in the home page's design language: the hero gradient, the black eyebrow pill,
   Diatype titles and Founders text. The newest release is a large featured card (like the
   Decoded cards, with the app screen); older releases sit on a timeline of tinted cards.
   Phones get a sticky row of version chips; desktop gets a sticky version list.
   Content lives in releaseNotesData.js. */

const BLUE = "#1E48B9";

// Same card tints as the Decoded section (#EBF0F8 with a coloured glow from the bottom right)
const TINTS = [
  "radial-gradient(88.8% 186.78% at 75% 100%, rgba(185,166,255,0.4) 0%, rgba(185,166,255,0.2) 10%, rgba(185,166,255,0) 64%)",
  "radial-gradient(88.8% 186.78% at 75% 100%, rgba(143,211,174,0.4) 0%, rgba(143,211,174,0.2) 10%, rgba(143,211,174,0) 64%)",
  "radial-gradient(88.8% 186.78% at 75% 100%, rgba(131,227,222,0.4) 0%, rgba(131,227,222,0.2) 10%, rgba(131,227,222,0) 64%)",
];

const GROUPS = [
  { key: "new", label: "New", dot: "#1E2FD8", chip: "bg-[#E6E9FF] text-[#1E2FB8]" },
  { key: "improved", label: "Improved", dot: "#16A06A", chip: "bg-[#DFF5EA] text-[#0F6B45]" },
  { key: "fixed", label: "Fixed", dot: "#E0901B", chip: "bg-[#FFF0DA] text-[#8A5200]" },
];

const fmtDate = (iso) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const anchor = (v) => `v${v.replace(/\./g, "-")}`;

function Tick({ color }) {
  return (
    <span aria-hidden="true" className="mt-[0.18em] w-[1.05em] h-[1.05em] shrink-0 rounded-full grid place-items-center" style={{ backgroundColor: color }}>
      <svg viewBox="0 0 12 12" className="w-[62%] h-[62%]" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 6.2 5 8.5l4.5-5" /></svg>
    </span>
  );
}

function Notes({ groups, big }) {
  return (
    <div className={big ? "space-y-7" : "space-y-5"}>
      {GROUPS.filter((g) => groups[g.key]?.length).map((g) => (
        <div key={g.key}>
          <h3 className={`inline-flex items-center px-3 py-1 rounded-full text-[12px] md:text-[13px] font-semibold tracking-[0.06em] uppercase ${g.chip}`} style={{ fontFamily: FOUNDERS }}>
            {g.label}
          </h3>
          <ul className="mt-3 space-y-2.5">
            {groups[g.key].map((item) => (
              <li key={item} className={`flex gap-3 ${big ? "text-[17px] md:text-[clamp(17px,1.15vw,22px)]" : "text-[16px] md:text-[18px]"} leading-[1.4]`} style={{ fontFamily: FOUNDERS, color: BODY }}>
                <Tick color={g.dot} />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

// Which version is on screen, for the version list / chips
function useActiveVersion() {
  const [active, setActive] = useState(RELEASES[0].version);
  useEffect(() => {
    const els = RELEASES.map((r) => document.getElementById(anchor(r.version))).filter(Boolean);
    const io = new IntersectionObserver(
      (entries) => {
        const hit = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (hit) setActive(hit.target.dataset.version);
      },
      { rootMargin: "-35% 0px -55% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
  return active;
}

export default function ReleaseNotes() {
  const reduce = useReducedMotion();
  const active = useActiveVersion();
  const [latest, ...older] = RELEASES;
  // Phones: keep the active version chip in view as the page scrolls
  useEffect(() => {
    const chip = document.querySelector(`[data-chip="${active}"]`);
    const row = chip?.closest("ul");
    if (row && chip) row.scrollTo({ left: chip.offsetLeft - row.clientWidth / 2 + chip.clientWidth / 2, behavior: "smooth" });
  }, [active]);
  const rise = (delay = 0) =>
    reduce ? {} : { initial: { opacity: 0, y: 28 }, whileInView: { opacity: 1, y: 0 }, viewport: { once: true, amount: 0.15 }, transition: { duration: 0.7, delay, ease: [0.22, 1, 0.36, 1] } };

  return (
    <div className="min-h-screen bg-white text-[#0B0D1C] overflow-x-clip" style={{ fontFamily: FOUNDERS }}>
      <SEO pageName="releaseNotes" />
      <style>{`
        .tk-shine{background:linear-gradient(90deg,#1E48B9,#5B8CFF,#1E48B9);background-size:200% auto;-webkit-background-clip:text;background-clip:text;color:transparent;animation:tkShine 5s linear infinite}
        @keyframes tkShine{to{background-position:200% center}}
        .tk-chips{scrollbar-width:none}.tk-chips::-webkit-scrollbar{display:none}
        @media (prefers-reduced-motion:reduce){.tk-shine{animation:none}}
      `}</style>
      <TakeNav />

      {/* Hero: same gradient as the home page hero */}
      <header
        className="relative pt-32 md:pt-[clamp(150px,10vw,190px)] pb-14 md:pb-20 px-5 text-center"
        style={{ background: "radial-gradient(ellipse 70% 55% at 50% 30%, #DCDDFA 0%, #E2EAF8 45%, rgba(255,255,255,0) 80%), linear-gradient(180deg, #E1F5EC 0%, #F3F6FC 45%, #FFFFFF 100%)" }}
      >
        <motion.span {...rise()} className="inline-flex items-center justify-center px-[1em] py-[0.65em] rounded-[6px] bg-[#0B0D1C] text-white" style={{ ...TYPE.eyebrow, paddingRight: "calc(1em - 0.132em)" }}>
          Release Notes
        </motion.span>
        <RiseText as="h1" delay={0.1} className="mt-6 mx-auto max-w-[13em] max-md:!text-[clamp(26px,7.6vw,34px)]" style={{ ...TYPE.sectionTitle, color: INK }}>
          What&rsquo;s New In TAKE
        </RiseText>
        <motion.p {...rise(0.15)} className="tk-shine mt-5 text-[15px] md:text-[18px] font-bold tracking-[0.04em] uppercase" style={{ fontFamily: DIATYPE }}>
          Version {latest.version} &middot; {fmtDate(latest.date)}
        </motion.p>
        <motion.p {...rise(0.2)} className="mt-3 mx-auto max-w-[34em] text-[16px] md:text-[clamp(17px,1.15vw,22px)] leading-[1.35]" style={{ color: BODY }}>
          Every update to the TAKE app, newest first. Keep the app updated to get the latest features and fixes.
        </motion.p>
      </header>

      {/* Chips + releases share one wrapper so the sticky chips stop at the end of the list */}
      <div>
      {/* Phones: sticky row of version chips */}
      <nav aria-label="Versions" className="lg:hidden sticky top-[76px] z-20 -mt-4 mb-2 px-4 md:px-[4%]">
        <ul className="tk-chips flex gap-2 overflow-x-auto py-2 px-1 md:w-fit md:mx-auto md:max-w-full rounded-full bg-white/80 backdrop-blur-md shadow-[0_8px_24px_-14px_rgba(11,13,28,0.35)]">
          {RELEASES.map((r) => (
            <li key={r.version} className="shrink-0">
              <a
                href={`#${anchor(r.version)}`}
                data-chip={r.version}
                className={`block px-3.5 py-1.5 rounded-full text-[14px] font-medium transition-colors ${active === r.version ? "bg-[#0B0D1C] text-white" : "text-slate-500"}`}
              >
                v{r.version}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <main className="max-w-[1400px] mx-auto px-4 md:px-[4%] pb-20 md:pb-28 lg:grid lg:grid-cols-[170px_1fr] lg:gap-[clamp(32px,4vw,72px)]">
        {/* Desktop: sticky version list */}
        <nav aria-label="Versions" className="hidden lg:block">
          <ul className="sticky top-32 space-y-1">
            {RELEASES.map((r, i) => {
              const on = active === r.version;
              return (
                <li key={r.version}>
                  <a href={`#${anchor(r.version)}`} className={`flex items-center gap-2.5 py-2 text-[16px] transition-colors ${on ? "text-[#0B0D1C] font-semibold" : "text-slate-400 hover:text-[#0B0D1C]"}`}>
                    <span className={`w-2 h-2 rounded-full transition-all ${on ? "bg-[#1E2FD8] scale-125" : "bg-slate-300"}`} />
                    v{r.version}
                    {i === 0 && <span className="ml-1 text-[12px] font-normal tracking-[0.02em] px-2 py-0.5 rounded-full text-white" style={{ backgroundColor: BLUE }}>Latest</span>}
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="min-w-0">
          {/* Latest release: featured card with the app screen, like the Decoded cards */}
          <motion.article
            {...rise()}
            id={anchor(latest.version)}
            data-version={latest.version}
            className="scroll-mt-36 relative overflow-hidden rounded-[28.8px] border border-white shadow-[0_30px_70px_-40px_rgba(30,47,184,0.45)] grid md:grid-cols-[1.2fr_0.8fr] gap-6 md:gap-6 p-6 sm:p-7 md:p-[clamp(36px,3.5vw,64px)]"
            style={{ backgroundColor: "#EBF0F8", backgroundImage: TINTS[0] }}
          >
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="px-3 py-1 rounded-full text-[14px] font-normal tracking-[0.02em] text-white" style={{ backgroundColor: BLUE }}>Latest</span>
                <span className="px-3 py-1 rounded-full text-[13px] font-semibold bg-[#0B0D1C] text-white">v{latest.version}</span>
                <time dateTime={latest.date} className="text-[15px] text-slate-500">{fmtDate(latest.date)}</time>
              </div>
              <h2 className="mt-5" style={{ ...TYPE.featureTitle, color: INK }}>{latest.title}</h2>
              <div className="mt-7">
                <Notes groups={latest.groups} big />
              </div>
            </div>
            <div className="relative flex items-end justify-center max-md:h-[min(78vw,340px)] max-md:overflow-hidden max-md:-mb-6 sm:max-md:-mb-7">
              <img src="/hero/app-vault.webp" alt="The Health Vault screen in the TAKE app" loading="lazy" className="max-md:self-start w-[min(62%,250px)] md:w-[min(78%,340px)] h-auto drop-shadow-[0_30px_40px_rgba(11,13,28,0.25)]" />
            </div>
          </motion.article>

          {/* Older releases on a timeline */}
          <ol className="relative mt-14 md:mt-20">
            <span aria-hidden="true" className="absolute left-[6px] md:left-[9px] top-2 bottom-2 w-px bg-gradient-to-b from-[#1E2FD8]/40 via-slate-200 to-transparent" />
            {older.map((r, i) => (
              <motion.li
                key={r.version}
                {...rise()}
                id={anchor(r.version)}
                data-version={r.version}
                className="scroll-mt-36 relative pl-6 sm:pl-8 md:pl-12 pb-9 md:pb-14 last:pb-0"
              >
                <span aria-hidden="true" className={`absolute left-0 top-1.5 w-[13px] h-[13px] md:w-[19px] md:h-[19px] rounded-full border-[3px] border-white shadow-[0_0_0_1px_rgba(30,47,216,0.35)] transition-colors ${active === r.version ? "bg-[#1E2FD8]" : "bg-[#C9D2F5]"}`} />
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="px-3 py-1 rounded-full text-[13px] font-semibold bg-[#0B0D1C] text-white">v{r.version}</span>
                  <time dateTime={r.date} className="text-[15px] text-slate-500">{fmtDate(r.date)}</time>
                </div>
                <div
                  className="mt-4 rounded-[20px] md:rounded-[24px] border border-white shadow-[0_24px_60px_-44px_rgba(11,13,28,0.45)] p-5 sm:p-6 md:p-[clamp(28px,2.6vw,44px)]"
                  style={{ backgroundColor: "#EBF0F8", backgroundImage: TINTS[(i + 1) % TINTS.length] }}
                >
                  <h2 className="text-[clamp(21px,5.8vw,24px)] md:text-[clamp(26px,2.1vw,40px)] font-medium leading-[1.1] tracking-[-0.02em]" style={{ fontFamily: DIATYPE, color: INK }}>
                    {r.title}
                  </h2>
                  <div className="mt-5">
                    <Notes groups={r.groups} />
                  </div>
                </div>
              </motion.li>
            ))}
          </ol>
        </div>
      </main>

      </div>

      {/* Closing band: get the latest version */}
      <section className="px-4 md:px-[4%] pb-20 md:pb-28">
        <motion.div
          {...rise()}
          className="relative overflow-hidden max-w-[1400px] mx-auto rounded-[24px] md:rounded-[28.8px] px-6 sm:px-7 py-10 sm:py-12 md:px-[6%] md:py-[clamp(48px,5vw,90px)] text-white flex flex-col md:flex-row md:items-center md:justify-between gap-8"
          style={{ background: "radial-gradient(70% 120% at 85% 100%, rgba(120,170,255,0.55) 0%, rgba(120,170,255,0) 60%), linear-gradient(135deg, #1E2FB8 0%, #1E48B9 55%, #2F7FE0 100%)" }}
        >
          <div>
            <h2 style={{ ...TYPE.supportTitle, color: "white" }}>Get The Latest Version</h2>
            <p className="mt-3 max-w-[30em] text-[16px] md:text-[clamp(17px,1.15vw,22px)] text-white/85">Update TAKE from your app store to get every new feature and fix.</p>
          </div>
          <StoreButtons onBlue className="shrink-0" />
        </motion.div>
      </section>

      <TakeFooter />
    </div>
  );
}
