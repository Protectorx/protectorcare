// Shared pieces of the Worker design's sign-in screens: the provider logo slot and the PIN keypad.
import { useCallback, useEffect, useState } from "react";

export function ProviderLogo({ url, size }: { url: string | null | undefined; size: number }) {
  return (
    <img src={url || "/icon-192x192.png"} alt="" style={{ width: size, height: size, flex: "0 0 auto", objectFit: "contain", background: url ? "transparent" : "var(--color-neutral-200)" }} />
  );
}

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"];
const keyStyle: React.CSSProperties = { height: 64, fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 600, background: "var(--color-bg)", border: 0, borderRight: "2px solid var(--color-divider)", borderBottom: "2px solid var(--color-divider)", cursor: "pointer", color: "var(--color-text)" };

/** The design's four dots + 3×4 keypad. Calls onComplete once four digits are in; the hardware
 *  keyboard works too. */
export function PinPad({ onComplete, disabled, resetKey }: { onComplete: (pin: string) => void; disabled?: boolean; resetKey?: unknown }) {
  const [pin, setPin] = useState("");
  useEffect(() => { setPin(""); }, [resetKey]);

  const tap = useCallback((k: string) => {
    if (disabled) return;
    if (k === "⌫") return setPin((p) => p.slice(0, -1));
    if (k === "") return;
    setPin((p) => {
      if (p.length >= 4) return p;
      const next = p + k;
      if (next.length === 4) setTimeout(() => onComplete(next), 120);
      return next;
    });
  }, [disabled, onComplete]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) tap(e.key);
      else if (e.key === "Backspace") tap("⌫");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tap]);

  return (
    <>
      <div style={{ display: "flex", gap: 14, justifyContent: "flex-start", margin: "32px 0 8px" }} aria-label={`${pin.length} of 4 digits entered`} role="status">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} style={{ width: 16, height: 16, border: "2px solid var(--color-text)", background: pin.length > i ? "var(--color-accent)" : "var(--color-bg)", borderColor: pin.length > i ? "var(--color-accent)" : "var(--color-text)" }} />
        ))}
      </div>
      <div style={{ marginTop: "auto", display: "grid", gridTemplateColumns: "repeat(3,1fr)", borderTop: "2px solid var(--color-divider)", borderLeft: "2px solid var(--color-divider)" }}>
        {KEYS.map((k, i) => (
          <button key={i} type="button" className="pc-key" onClick={() => tap(k)} disabled={disabled || k === ""} aria-label={k === "⌫" ? "Delete" : k || undefined} aria-hidden={k === "" ? true : undefined} style={keyStyle}>{k}</button>
        ))}
      </div>
    </>
  );
}

export const screenPad: React.CSSProperties = { flex: 1, display: "flex", flexDirection: "column", padding: "28px 24px", paddingTop: "calc(28px + env(safe-area-inset-top))", paddingBottom: "calc(28px + env(safe-area-inset-bottom))", overflow: "auto" };
export const kicker: React.CSSProperties = { fontFamily: "var(--font-heading)", fontSize: 12, letterSpacing: ".14em", textTransform: "uppercase" };
