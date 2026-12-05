/* Typography from the Figma file for the Take Health home page.
   Sizes come from Figma and are scaled by `fs` below, so they shrink with the screen
   and never go below a readable minimum on phones.
   Founders Grotesk and ABC Diatype Expanded are licensed fonts that are not in this
   repo: they show where installed, otherwise the closest Google font is used. */

// Stand-in when Diatype is not installed: Archivo at its widest (expanded) setting. It is the
// closest free match to Diatype Expanded and has a normal "g" (Syne, used before, has a stylised one).
export const DIATYPE = '"ABC Diatype Expanded Unlicensed Trial", "ABC Diatype Expanded", "Archivo", "DM Sans", system-ui, sans-serif';
export const EXPANDED = "125%";
export const FOUNDERS = '"Test Founders Grotesk", "Founders Grotesk", "Space Grotesk", "DM Sans", system-ui, sans-serif';
export const INTER = '"Inter", "DM Sans", system-ui, sans-serif';

export const INK = "#0B0D1C"; // headings and body on light backgrounds
export const BODY = "#3F4352"; // longer paragraphs
export const ACCENT = "#1E2FB8"; // blue words in headings

/** Responsive font size. Measured against the Figma prototype at 1920px wide, the specs show
    at 100% (e.g. "Report Analysis" 74.89px). Full size on a 1920px screen, scaling down with
    the width on smaller screens and never below `min` px on phones. */
const SCALE = 1;
export const fs = (px, min, scale = SCALE) => `clamp(${min}px, ${((px * scale) / 19.2).toFixed(3)}vw, ${(px * scale).toFixed(1)}px)`;

/** Build an inline style from a Figma text spec. lh is a ratio (1.1 = 110%), ls is in px at full size. */
export const t = (family, weight, px, min, lh = 1.1, ls = 0, scale = SCALE) => ({
  fontFamily: family,
  fontStretch: family === DIATYPE ? EXPANDED : undefined,
  fontWeight: weight,
  fontSize: fs(px, min, scale),
  lineHeight: lh,
  letterSpacing: ls ? `${(ls / px).toFixed(4)}em` : undefined,
});

// Named styles used on the page
export const TYPE = {
  nav: t(FOUNDERS, 500, 24, 14, 27.31 / 24),
  worksWith: t(INTER, 600, 23.74, 13, 1.1, -0.24),
  // Longevity is a full-width 1920x923 photo frame, so its text stays at full Figma size (scale 1)
  longevityTitle: t(DIATYPE, 500, 56, 26, 1.1, 0, 1),
  longevitySub: t(DIATYPE, 500, 48, 22, 1.1, 0, 1),
  habit: t(DIATYPE, 500, 33.6, 15, 1.5, -0.5, 1),
  // Problem cards (Figma: title ~48px Medium, text ~22px)
  problemTitle: t(FOUNDERS, 500, 48, 22, 1.05),
  problemText: t(FOUNDERS, 400, 22, 13, 1.3),
  // Marker chips (Figma ~30px)
  chip: t(FOUNDERS, 400, 30, 13, 1),
  // Pill labels. line-height 1 + text-box trimming to the capital letters keeps the text optically
  // centred in its pill (Founders Grotesk has extra space above the caps).
  eyebrow: { ...t(FOUNDERS, 600, 24, 11, 1, 3.17), textTransform: "uppercase", textBox: "trim-both cap alphabetic" },
  problemsLead: t(FOUNDERS, 500, 40, 18, 1.1),
  decodedTitle: t(DIATYPE, 700, 76.5, 34, 1.1, -1.91),
  decodedLead: t(FOUNDERS, 400, 40, 16, 1.2),
  featureTitle: t(DIATYPE, 500, 74.89, 28, 1, -2.25),
  featureText: t(FOUNDERS, 400, 40, 16, 1.1),
  markersTitle: t(FOUNDERS, 400, 84.33, 30, 1.1, -2.53),
  // Figma: ABC Diatype Expanded, style Medium, 80px, 110% line height, centred, capitalised
  sectionTitle: { ...t(DIATYPE, 500, 80, 30, 1.1), textTransform: "capitalize" },
  supportTitle: { ...t(DIATYPE, 700, 64, 28, 1.1), textTransform: "capitalize" },
  supportText: t(FOUNDERS, 400, 32, 15, 1.2),
  compareTitle: t(DIATYPE, 500, 56.22, 28, 51.11 / 56.22, -1.41),
  // Row labels are Regular in the design; the short answers and headings are Medium
  compareRow: t(FOUNDERS, 400, 19.2, 11, 22.23 / 19.2),
  compareHead: t(FOUNDERS, 500, 25.6, 12, 1),
  loopTitle: { ...t(DIATYPE, 700, 80, 30, 1.1), textTransform: "capitalize" },
  // Lead-in "This is continuous health intelligence:" is Medium 500; the rest is Regular 400
  loopText: t(FOUNDERS, 400, 40, 14, 1),
  loopPill: t(INTER, 500, 28, 12, 40 / 28, -0.7),
  reviewsTitle: t(DIATYPE, 500, 75.6, 30, 1.05, -1),
  reviewsSub: t(FOUNDERS, 400, 24, 13, 1.3),
  reviewTitle: t(FOUNDERS, 600, 25.3, 15, 30.87 / 25.3),
  reviewText: t(FOUNDERS, 400, 21, 13, 1.35),
  reviewQuote: t(FOUNDERS, 400, 25.3, 15, 1.3),
  reviewName: t(FOUNDERS, 500, 19.68, 12, 1),
  ctaTitle: t(DIATYPE, 700, 64, 26, 1.1),
  sharpenBook: t(FOUNDERS, 400, 64, 22, 1, -2),
  sharpenButton: { ...t(FOUNDERS, 500, 26.88, 13, 1.2), textTransform: "capitalize" },
  // Sharpen white stage, left copy
  sharpenLead: t(FOUNDERS, 500, 34, 17, 1.15),
  sharpenText: t(FOUNDERS, 400, 26, 14, 1.35),
  hubNote: t(FOUNDERS, 400, 32, 15, 1.15),
  faqTitle: t(DIATYPE, 700, 75.6, 30, 1, -1),
  faqQuestion: t(FOUNDERS, 400, 40, 16, 39.2 / 40),
  faqAnswer: t(FOUNDERS, 400, 24, 13, 34.13 / 24),
};
