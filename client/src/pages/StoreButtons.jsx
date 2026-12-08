/* App Store and Google Play buttons, shared by the home page and the release notes page. */

// Official TAKE Health app listings (same links as the old landing page and the SEO data)
export const APP_STORE_URL = "https://apps.apple.com/in/app/take-health/id6809424667";
export const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=com.takehealth.app&hl=en_IN";

/** Opens the store listing in a new tab. `onBlue` swaps the blue hover for a darker one so the
    button still stands out when it sits on a blue background. */
export function StoreButton({ icon, small, big, href, onBlue = false }) {
  const hover = onBlue
    ? "hover:bg-black hover:shadow-[0_14px_28px_-10px_rgba(0,0,0,0.6)]"
    : "hover:bg-[#1E48B9] hover:shadow-[0_12px_26px_-10px_rgba(30,72,185,0.7)]";
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${small} ${big}`}
      className={`group flex items-center gap-3.5 h-14 min-w-[168px] pl-5 pr-6 rounded-[14px] bg-[#03030F] text-white ${hover} hover:-translate-y-0.5 active:scale-95 transition-[background-color,transform] duration-300 shadow-[0_10px_24px_-12px_rgba(11,13,28,0.8)] focus:outline-none focus-visible:ring-4 focus-visible:ring-[#1E48B9]/30`}
      style={{ fontFamily: "'DM Sans', system-ui, sans-serif" }}
    >
      <img src={icon} alt="" className="h-[22px] w-auto" />
      <span className="text-left leading-none">
        <span className="block text-[10.5px] font-medium uppercase tracking-[0.02em] text-white/90">{small}</span>
        <span className="block mt-1 text-[17px] font-semibold tracking-[-0.01em]">{big}</span>
      </span>
    </a>
  );
}

export function StoreButtons({ onBlue = false, className = "" }) {
  return (
    <div className={`flex flex-wrap items-center gap-3 ${className}`}>
      <StoreButton icon="/hero/apple-white.png" small="Download on the" big="App Store" href={APP_STORE_URL} onBlue={onBlue} />
      <StoreButton icon="/hero/google-play.png" small="Get it on" big="Google Play" href={PLAY_STORE_URL} onBlue={onBlue} />
    </div>
  );
}
