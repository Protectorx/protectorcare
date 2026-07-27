import { useEffect, useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, ShieldCheck, AlertCircle } from "lucide-react";

// MFA enrol / step-up page (A.8.5). Privileged accounts are routed here by ProtectedRoute until the
// session reaches AAL2. If a verified TOTP factor exists → challenge (enter current code); otherwise
// → enrol (scan QR, confirm a code). On success the session upgrades to AAL2 (Supabase fires
// MFA_CHALLENGE_VERIFIED → AuthContext re-reads AAL) and the gate clears.
export default function Mfa() {
  const { refreshMfa, signOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const dest = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname || "/dashboard";

  const [mode, setMode] = useState<"loading" | "enroll" | "challenge">("loading");
  const [factorId, setFactorId] = useState("");
  const [qr, setQr] = useState("");
  const [secret, setSecret] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data: f } = await supabase.auth.mfa.listFactors();
        const totp = (f?.totp ?? []) as Array<{ id: string; status: string }>;
        const verified = totp.find((x) => x.status === "verified");
        if (verified) {
          if (!cancelled) { setFactorId(verified.id); setMode("challenge"); }
          return;
        }
        // Clear stale unverified factors so enroll() returns a fresh QR we can render.
        for (const x of totp.filter((x) => x.status === "unverified")) {
          await supabase.auth.mfa.unenroll({ factorId: x.id });
        }
        const { data: en, error: enErr } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: "prtcas-totp" });
        if (enErr || !en) { if (!cancelled) setError(enErr?.message ?? "Couldn't start MFA setup."); return; }
        if (!cancelled) { setFactorId(en.id); setQr(en.totp.qr_code); setSecret(en.totp.secret); setMode("enroll"); }
      } catch (e) {
        if (!cancelled) setError((e as Error)?.message ?? "MFA setup failed.");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const submit = async () => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const { data: ch, error: ce } = await supabase.auth.mfa.challenge({ factorId });
      if (ce || !ch) { setError(ce?.message ?? "Couldn't start verification."); setBusy(false); return; }
      const { error: ve } = await supabase.auth.mfa.verify({ factorId, challengeId: ch.id, code: code.trim() });
      if (ve) { setError("That code didn't match. Check your authenticator app and try again."); setBusy(false); return; }
      await refreshMfa();
      navigate(dest, { replace: true });
    } catch (e) {
      setError((e as Error)?.message ?? "Verification failed."); setBusy(false);
    }
  };

  const qrSrc = qr ? (qr.startsWith("data:") ? qr : `data:image/svg+xml;utf8,${encodeURIComponent(qr)}`) : "";

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-md rounded-lg border border-border bg-card p-6">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-6 w-6 text-primary" />
          <h1 className="text-xl font-bold tracking-tight">Two-factor authentication required</h1>
        </div>

        {mode === "loading" && <div className="mt-8 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>}

        {mode === "enroll" && (
          <div className="mt-4 space-y-4">
            <p className="text-sm text-muted-foreground">
              Your account has elevated access, so it must be protected with an authenticator app
              (Google Authenticator, 1Password, Authy, …). Scan this code, then enter the 6-digit code to confirm.
            </p>
            {qrSrc && <div className="flex justify-center rounded-md border border-border bg-white p-3"><img src={qrSrc} alt="Authenticator QR code" className="h-44 w-44" /></div>}
            {secret && <p className="text-center text-xs text-muted-foreground">Can't scan? Enter this key manually:<br /><span className="font-mono break-all text-foreground">{secret}</span></p>}
          </div>
        )}

        {mode === "challenge" && (
          <p className="mt-4 text-sm text-muted-foreground">Enter the current 6-digit code from your authenticator app to continue.</p>
        )}

        {mode !== "loading" && (
          <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="mt-4 space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="mfa-code">Authenticator code</Label>
              <Input id="mfa-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={6}
                placeholder="123456" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} autoFocus />
            </div>
            {error && <p role="alert" className="flex items-start gap-2 text-sm text-destructive"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>}
            <Button type="submit" className="w-full" disabled={busy || code.length < 6}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Verify & continue"}</Button>
          </form>
        )}

        <button type="button" onClick={() => void signOut()} className="mt-4 w-full text-center text-xs text-muted-foreground hover:text-foreground">Sign out</button>
      </div>
    </div>
  );
}
