import React, { useRef } from "react";
import { motion, useInView, useReducedMotion } from "framer-motion";

/* RiseText: headings whose words rise smoothly from below, one after another, when the heading
   scrolls into view. Each word sits in a box that hides it until it slides up into place.
   Coloured spans (e.g. the blue "Decoded.") and <br /> line breaks are kept as written.
   With reduced motion the text simply appears. */

const EASE = [0.22, 1, 0.36, 1];

export default function RiseText({ as: Tag = "h2", children, className, style, delay = 0, stagger = 0.06, once = true }) {
  const reduce = useReducedMotion();
  const ref = useRef(null);
  const inView = useInView(ref, { once, amount: 0.35 });
  const show = reduce || inView;
  let index = 0;

  const word = (text, key) => {
    const i = index++;
    return (
      // Extra bottom padding (cancelled by a negative margin) so letters like g, y, p are not clipped
      <span key={key} className="inline-block overflow-hidden align-top pb-[0.14em] -mb-[0.14em]">
        <motion.span
          className="inline-block"
          style={{ willChange: "transform" }}
          initial={reduce ? false : { y: "110%", opacity: 0 }}
          animate={show ? { y: "0%", opacity: 1 } : { y: "110%", opacity: 0 }}
          transition={{ duration: 0.85, ease: EASE, delay: delay + i * stagger }}
        >
          {text}
        </motion.span>
      </span>
    );
  };

  const walk = (node, key) => {
    if (typeof node === "string") {
      return node.split(/(\s+)/).map((part, j) => {
        if (!part) return null;
        if (/^\s+$/.test(part)) return " ";
        return word(part, `${key}-${j}`);
      });
    }
    if (Array.isArray(node)) return node.map((n, j) => walk(n, `${key}.${j}`));
    if (React.isValidElement(node)) {
      if (node.type === "br") return React.cloneElement(node, { key });
      return React.cloneElement(node, { key }, walk(node.props.children, `${key}c`));
    }
    return node;
  };

  return (
    <Tag ref={ref} className={className} style={style}>
      {walk(children, "w")}
    </Tag>
  );
}
