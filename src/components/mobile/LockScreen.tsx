// App lock after the phone has been idle: unlock with the device biometric or the PIN.
import { useEffect, useState } from "react";
import { Fingerprint, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PinInput } from "@/components/mobile/PinInput";
import { verifyBiometric } from "@/lib/biometric-unlock";

const PIN_FN = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/worker-mobile-pin-verify`;
const ANON = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

export interface UnlockSession { token: string; employee_id: string; expires_at: string }

export function LockScreen({ email, onUnlock, onSignOut }: { email: string | null; onUnlock: (fresh?: UnlockSession) => void; onSignOut: () => void }) {
  const [mode, setMode] = useState<"bio" | "pin">("bio");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pin, setPin] = useState("");

  const tryBio = async () => {
    setBusy(true); setError(null);
    const ok = await verifyBiometric();
    setBusy(false);
    if (ok) onUnlock(); else setError("Didn’t work — try again or use your PIN.");
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void tryBio(); }, []); // prompt straight away, like the design

  const tryPin = async (value: string) => {
    if (!email) { onSignOut(); return; }
    setBusy(true); setError(null);
    try {
      const res = await fetch(PIN_FN, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: ANON, authorization: `Bearer ${ANON}` },
        body: JSON.stringify({ email, pin: value }),
      });
      const body = await res.json();
      if (res.ok && body.ok && body.session) { onUnlock(body.session as UnlockSession); return; }
      setPin("");
      if (!res.ok) setError(body.error || "Couldn’t unlock.");
      else if (body.reason === "locked") setError("Too many wrong attempts — sign in again later or ask your manager for a new invite.");
      else setError(`Wrong PIN — ${body.remaining_attempts ?? 0} attempts left.`);
    } catch {
      setError("Couldn’t reach the server — check your connection.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-5 bg-background p-6 text-center">
      <div className="text-xl font-bold">ProtectorCare is locked</div>
      {mode === "bio" ? (
        <>
          <Button size="lg" className="min-h-14 gap-2" disabled={busy} onClick={tryBio}>
            {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Fingerprint className="h-5 w-5" />} Unlock
          </Button>
          <button type="button" className="text-sm underline" onClick={() => { setMode("pin"); setError(null); }}>Use PIN instead</button>
        </>
      ) : (
        <div className="w-full max-w-xs space-y-3">
          <p className="text-sm text-muted-foreground">Enter your PIN</p>
          <PinInput value={pin} disabled={busy} onChange={(v) => { setPin(v); if (v.length === 4) void tryPin(v); }} />
          <button type="button" className="text-sm underline" onClick={() => setMode("bio")}>Use biometric</button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <button type="button" className="text-xs text-muted-foreground underline" onClick={onSignOut}>Sign out</button>
    </div>
  );
}
