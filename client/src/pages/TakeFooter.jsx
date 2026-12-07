import { Link } from "react-router-dom";
import { motion, useReducedMotion } from "framer-motion";
import { FOUNDERS } from "./takeType";

/* Home page footer from the Figma file: logo and tagline on the left, page links on the
   right, then copyright and social links. Dark navy, Founders Grotesk. */

const LINKS = [
  { label: "Home", to: "/" },
  { label: "About Us", to: "/about" },
  { label: "How it Works", to: "/how-it-works" },
  { label: "Creator’s Club", to: "/creator" },
  { label: "Release Notes", to: "/release-notes" },
  { label: "Shop", href: "https://shop.take.health", external: true },
];

const LINKEDIN_URL = "https://www.linkedin.com/company/take-ltd/";
const SOCIAL = [
  { label: "X (Twitter)", href: "https://x.com/Take_Limited" },
  { label: "Instagram", href: "https://www.instagram.com/takehealth_/" },
  { label: "LinkedIn", href: LINKEDIN_URL },
].filter((s) => s.href);

const linkClass = "relative text-white/80 hover:text-white transition-colors after:absolute after:left-0 after:-bottom-0.5 after:h-px after:w-full after:origin-left after:scale-x-0 after:bg-white after:transition-transform after:duration-300 hover:after:scale-x-100";

export default function TakeFooter() {
  const reduce = useReducedMotion();
  const rise = reduce ? {} : { initial: { opacity: 0, y: 20 }, whileInView: { opacity: 1, y: 0 }, viewport: { once: true, amount: 0.3 }, transition: { duration: 0.7, ease: [0.22, 1, 0.36, 1] } };

  return (
    <footer className="bg-[#03030F] text-white" style={{ fontFamily: FOUNDERS }}>
      <motion.div {...rise} className="max-w-[1760px] mx-auto px-6 md:px-[5.2%] pt-12 md:pt-[clamp(36px,2.6vw,50px)] pb-16 md:pb-[clamp(60px,6vw,115px)]">
        <div className="flex flex-col items-center text-center md:text-left md:flex-row md:items-end md:justify-between gap-8">
          <div className="flex flex-col items-center md:items-start">
            <Link to="/" aria-label="Take Health home">
              <img src="/assets/logos/take_logo.png" alt="TAKE" className="h-10 md:h-[clamp(28px,2.2vw,42px)] w-auto" style={{ filter: "brightness(0) invert(1)" }} />
            </Link>
            <p className="mt-4 md:mt-3 text-[17px] md:text-[clamp(13px,1.146vw,22px)] text-white/70">Your health companion</p>
          </div>
          <nav aria-label="Footer" className="flex flex-col items-center md:flex-row md:flex-wrap gap-x-7 md:gap-x-[clamp(24px,2vw,38px)] gap-y-5 md:gap-y-3 text-[17px] md:text-[clamp(14px,1.146vw,22px)] font-medium">
            {LINKS.map((l) =>
              l.to ? (
                <Link key={l.label} to={l.to} className={linkClass}>{l.label}</Link>
              ) : (
                <a key={l.label} href={l.href} className={linkClass} {...(l.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>{l.label}</a>
              ),
            )}
          </nav>
        </div>

        <div className="mt-10 md:mt-[clamp(60px,6.5vw,125px)] flex flex-col-reverse items-center text-center md:text-left md:flex-row md:items-center md:justify-between gap-6 md:gap-4 text-[14px] md:text-[clamp(12px,0.885vw,17px)] text-white/50">
          <p>&copy;{new Date().getFullYear()}, All rights reserved by Take Health</p>
          <ul className="flex flex-col items-center gap-5 md:flex-row md:gap-6">
            {SOCIAL.map((s) => (
              <li key={s.label}>
                <a href={s.href} target="_blank" rel="noopener noreferrer" className="hover:text-white transition-colors">{s.label}</a>
              </li>
            ))}
          </ul>
        </div>
      </motion.div>
    </footer>
  );
}
