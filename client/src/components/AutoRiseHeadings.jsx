import { useEffect } from "react";

/* AutoRiseHeadings: gives every heading (h1-h4) inside `rootRef` the "rise up" entrance used on
   the home page. Each heading starts just below its line, hidden, and slides up into place the
   first time it scrolls into view. Headings that load later (lazy sections) are picked up too.
   Nothing happens for visitors who prefer reduced motion. Opt a heading out with data-no-rise. */

const STYLE_ID = "tk-auto-rise-style";
// Hidden state uses only opacity + offset (NOT clip-path): a fully clipped element never counts
// as "in view" for IntersectionObserver. The clip-from-below reveal runs as a keyframe animation
// once the heading is in view.
const CSS = `
.tk-ar{opacity:0;transform:translateY(0.55em)}
.tk-ar.tk-ar-in{animation:tkArIn .95s cubic-bezier(.22,1,.36,1) forwards}
@keyframes tkArIn{
  from{opacity:0;transform:translateY(0.55em);clip-path:inset(100% -5% -25% -5%)}
  to{opacity:1;transform:none;clip-path:inset(-10% -5% -25% -5%)}
}
`;

export default function AutoRiseHeadings({ rootRef }) {
  useEffect(() => {
    const root = rootRef?.current;
    if (!root || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;

    if (!document.getElementById(STYLE_ID)) {
      const tag = document.createElement("style");
      tag.id = STYLE_ID;
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }

    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add("tk-ar-in");
            io.unobserve(e.target);
          }
        });
      },
      { threshold: 0.15, rootMargin: "0px 0px -8% 0px" },
    );

    const seen = new WeakSet();
    const scan = () => {
      root.querySelectorAll("h1, h2, h3, h4").forEach((h) => {
        if (seen.has(h) || h.classList.contains("sr-only") || h.hasAttribute("data-no-rise")) return;
        seen.add(h);
        h.classList.add("tk-ar");
        io.observe(h);
      });
    };
    scan();
    const mo = new MutationObserver(scan);
    mo.observe(root, { childList: true, subtree: true });

    return () => {
      mo.disconnect();
      io.disconnect();
    };
  }, [rootRef]);

  return null;
}
