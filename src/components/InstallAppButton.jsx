import { useEffect, useState } from "react";
import { Download } from "lucide-react";

/**
 * Listens for the browser's native "Add to Home Screen" prompt (PWA install)
 * and shows a button to trigger it. Works on Android/desktop Chrome; iOS
 * Safari has no JS install API, so we show manual instructions there instead.
 *
 * Ported from Dukaan Manager's InstallAppButton — same pattern, restyled to
 * AgriSense's dark palette. This lets the app be installed straight from the
 * browser (desktop, or a phone in the field) with no terminal, npm, or build
 * step — just open the site and tap "Install App".
 */
export default function InstallAppButton({ colors }) {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [installed, setInstalled] = useState(
    typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || false)
  );
  const isIos = typeof window !== "undefined" && /iphone|ipad|ipod/i.test(window.navigator.userAgent);
  const [showIosHint, setShowIosHint] = useState(false);

  useEffect(() => {
    const handler = (e) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    window.addEventListener("beforeinstallprompt", handler);
    window.addEventListener("appinstalled", () => setInstalled(true));
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  if (installed) return null;

  const handleClick = async () => {
    if (isIos) {
      setShowIosHint((v) => !v);
      return;
    }
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    setDeferredPrompt(null);
  };

  if (!deferredPrompt && !isIos) return null; // nothing to offer yet

  const C = colors;

  return (
    <div className="relative">
      <button
        onClick={handleClick}
        className="flex items-center gap-1.5 text-[11px] font-mono px-2.5 py-1.5 rounded-md"
        style={{ border: `1px solid ${C.border}`, color: C.veg }}
        title="Install AgriSense as an app — no terminal needed"
      >
        <Download size={12} /> Install App
      </button>
      {showIosHint && (
        <div
          className="absolute right-0 mt-2 w-64 rounded-md p-3 text-[11px] leading-relaxed z-50"
          style={{ background: C.panel, border: `1px solid ${C.border}`, color: C.textMuted }}
        >
          On iPhone: tap the <b style={{ color: C.text }}>Share</b> icon in Safari, then{" "}
          <b style={{ color: C.text }}>"Add to Home Screen."</b>
        </div>
      )}
    </div>
  );
}
