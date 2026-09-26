// App lock after the phone has been idle: unlock with the device biometric or the PIN.
// Styled like the design's PIN screen (same keypad).
import { useEffect, useState } from "react";
import { verifyBiometric } from "@/lib/biometric-unlock";
import { pinVerifyMessage, verifyPin } from "@/lib/worker-auth";
import { PinPad, screenPad } from "./auth-kit";

export interface UnlockSession { token: string; employee_id: string; expires_at: string }

export function LockScreen({ email, onUnlock, onSignOut }: { email: string | null; onUnlock: (fresh?: UnlockSession) => void; onSignOut: () => void }) {
  const [mode, setMode] = useState<"bio" | "pin">("bio");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  const tryBio = async () => {
    setBusy(true); setError(null);
    const ok = await verifyBiometric();
    setBusy(false);
    if (ok) onUnlock(); else setError("Didn’t work — try again or use your PIN.");
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void tryBio(); }, []); // prompt straight away

  const tryPin = async (value: string) => {
    if (!email) { onSignOut(); return; }
    setBusy(true); setError(null);
    try {
      const r = await verifyPin(email, value);
      if (r.ok && r.body.ok && r.body.session) { onUnlock(r.body.session); return; }
      setError(r.body.reason === "invalid_credentials" || (r.ok && !r.body.reason) ? `Wrong PIN — ${r.body.remaining_attempts ?? 0} attempts left.` : pinVerifyMessage(r));
      setRound((n) => n + 1);
    } catch {
      setError("Couldn’t reach the server — check your connection.");
      setRound((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-label="App locked" style={{ position: "absolute", inset: 0, zIndex: 50, background: "var(--color-bg)", display: "flex", flexDirection: "column" }}>
      <div style={{ ...screenPad, overflow: "hidden" }}>
        <div style={{ borderTop: "2px solid var(--color-divider)", paddingTop: 14 }}>
          <div style={{ fontFamily: "var(--font-heading)", fontSize: 12, letterSpacing: ".14em", textTransform: "uppercase", color: "var(--color-neutral-600)" }}>App locked</div>
          <div style={{ fontFamily: "var(--font-heading)", fontSize: 26, fontWeight: 700, marginTop: 6 }}>{mode === "bio" ? "Unlock with fingerprint" : "Enter your PIN"}</div>
          {error && <div role="alert" style={{ fontSize: 13, color: "var(--color-accent-700)", marginTop: 6 }}>{error}</div>}
        </div>
        {mode === "bio" ? (
          <>
            <div style={{ margin: "48px 0" }}>
              <svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="var(--color-accent)" strokeWidth="1.5" strokeLinecap="round"><path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4" /><path d="M14 13.12c0 2.38 0 6.38-1 8.88" /><path d="M17.29 21.02c.12-.6.43-2.3.5-3.02" /><path d="M2 12a10 10 0 0 1 18-6" /><path d="M2 16h.01" /><path d="M21.8 16c.2-2 .131-5.354 0-6" /><path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2" /><path d="M8.65 22c.21-.66.45-1.32.57-2" /><path d="M9 6.8a6 6 0 0 1 9 5.2v2" /></svg>
            </div>
            <div style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
              <button className="btn btn-primary btn-block" disabled={busy} onClick={tryBio} style={{ minHeight: 48 }}>{busy ? "Waiting for fingerprint…" : "Unlock"}</button>
              <button className="btn btn-ghost btn-block" onClick={() => { setMode("pin"); setError(null); }} style={{ minHeight: 44 }}>Use PIN instead</button>
              <button className="btn btn-ghost btn-block" onClick={onSignOut} style={{ minHeight: 44 }}>Sign out</button>
            </div>
          </>
        ) : (
          <PinPad onComplete={(v) => void tryPin(v)} disabled={busy} resetKey={round} />
        )}
      </div>
    </div>
  );
}
