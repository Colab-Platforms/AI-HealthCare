import { useEffect, useRef } from "react";
import Lenis from "lenis";

/**
 * SmoothScrollLayout
 *
 * Wrap any landing page with this component to get the bevel.health-style
 * smooth momentum scrolling. Lenis hijacks the native scroll and replaces it
 * with a physics-based ease-out animation.
 *
 * Usage:
 *   <SmoothScrollLayout>
 *     <YourPage />
 *   </SmoothScrollLayout>
 */
export default function SmoothScrollLayout({ children }) {
  const lenisRef = useRef(null);

  useEffect(() => {
    // Visitors who ask their device for less motion get normal scrolling.
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;

    const lenis = new Lenis({
      // lerp gives an even, frame-rate independent glide (smoother than a fixed duration
      // on 120Hz screens such as MacBook ProMotion and newer iPhones/Androids)
      lerp: 0.1,
      orientation: "vertical",
      gestureOrientation: "vertical",
      smoothWheel: true,
      wheelMultiplier: 1,
      // Phones and tablets keep their own native momentum scrolling, which feels right on
      // iOS and Android; Lenis only smooths mouse wheels and trackpads.
      syncTouch: false,
      touchMultiplier: 1,
      // In-page links such as #faq glide to their section, leaving room for the header.
      anchors: { offset: -90 },
    });

    lenisRef.current = lenis;

    // Drive Lenis on every animation frame
    let rafId;
    function raf(time) {
      lenis.raf(time);
      rafId = requestAnimationFrame(raf);
    }
    rafId = requestAnimationFrame(raf);

    // Cleanup on unmount / route change
    return () => {
      cancelAnimationFrame(rafId);
      lenis.destroy();
    };
  }, []);

  return <>{children}</>;
}
