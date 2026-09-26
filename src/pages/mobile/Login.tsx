// Worker design → Login. One sign-in: email + password for workers with a login (the phone then
// asks for a PIN), or email + the 4-digit PIN for workers set up from an invite link.
// Participants, family contacts and coordinators with a caseload sign in with the same form and go
// to their own portal (/m/p, /m/f, /m/c). The design's "Demo account" role picker is a prototype
// control and isn't shipped.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { ProviderLogo } from "@/components/mobile/auth-kit";
import { useQueryClient } from "@tanstack/react-query";
import { brandVars, pinVerifyMessage, rememberedBrand, verifyPin } from "@/lib/worker-auth";
import { portalHomePath, type PortalContext } from "@/lib/mobile-portal";

type SessionRow = { session_token: string; employee_id: string; expires_at: string; has_pin: boolean };
type LoginRpc = (fn: string, a: object) => Promise<{ data: SessionRow[] | null; error: { message: string } | null }>;
type ContextRpc = (fn: string, a: object) => Promise<{ data: PortalContext | null; error: { message: string } | null }>;

export default function MobileLogin() {
  const navigate = useNavigate();
  const { setSession } = useWorkerSession();
  const qc = useQueryClient();
  const brand = rememberedBrand();
  const provider = brand?.provider_name ?? "ProtectorCare";
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function doLogin(e: React.FormEvent) {
    e.preventDefault();
    const em = email.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { setError("Enter your email."); return; }
    if (!pw) { setError("Enter your password."); return; }
    setBusy(true); setError(null);
    try {
      // Invite-link workers sign in with their PIN.
      if (/^\d{4}$/.test(pw)) {
        const r = await verifyPin(em, pw);
        if (r.ok && r.body.ok && r.body.session) {
          setSession(r.body.session);
          navigate("/m/bio", { replace: true });
          return;
        }
        setError(pinVerifyMessage(r));
        return;
      }
      const { error: authErr } = await supabase.auth.signInWithPassword({ email: em, password: pw });
      if (authErr) { setError("Email or password isn’t right."); return; }
      const { data, error: rpcErr } = await (supabase.rpc as unknown as LoginRpc)(
        "worker_mobile_session_from_login", { _device_info: { user_agent: navigator.userAgent } });
      const row = Array.isArray(data) ? data[0] : null;
      if (rpcErr || !row) {
        if (rpcErr?.message.includes("not_a_worker")) {
          // Not a worker: participants, family contacts and coordinators with a caseload keep this
          // login and go to their own portal — the credentials decide what they see.
          const { data: ctx } = await (supabase.rpc as unknown as ContextRpc)("mportal_context", {});
          const dest = portalHomePath(ctx);
          if (dest) {
            await qc.invalidateQueries({ queryKey: ["mp-context"] });
            navigate(dest, { replace: true });
            return;
          }
        }
        await supabase.auth.signOut({ scope: "local" });
        setError(rpcErr?.message.includes("not_a_worker")
          ? "This login isn’t linked to a worker, participant or family profile. Providers, plan managers and admins use the browser workspace."
          : "Couldn’t sign you in. Try again.");
        return;
      }
      // The worker app runs on its own session; don't leave a browser login behind on the phone.
      await supabase.auth.signOut({ scope: "local" });
      setSession({ token: row.session_token, employee_id: row.employee_id, expires_at: row.expires_at });
      navigate("/m/pin", { replace: true });
    } catch {
      setError("Couldn’t reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form data-screen-label="Login" onSubmit={doLogin} noValidate
      style={{ flex: 1, display: "flex", flexDirection: "column", padding: "28px 24px", paddingTop: "calc(28px + env(safe-area-inset-top))", paddingBottom: "calc(28px + env(safe-area-inset-bottom))", overflow: "auto", ...brandVars(brand?.brand_color) }}>
      <div style={{ marginTop: 32, borderTop: "2px solid var(--color-divider)", paddingTop: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <ProviderLogo url={brand?.logo_url} size={76} />
          <div style={{ fontFamily: "var(--font-heading)", fontSize: 13, letterSpacing: ".16em", textTransform: "uppercase", color: "var(--color-accent-700)" }}>{provider}</div>
        </div>
        <div style={{ fontFamily: "var(--font-heading)", fontSize: 34, fontWeight: 700, lineHeight: 1.05, marginTop: 12 }}>Sign in</div>
      </div>
      <div style={{ marginTop: 18, display: "flex", flexDirection: "column", gap: 16 }}>
        <div className="field"><label htmlFor="wm-email">Email</label>
          <input id="wm-email" className="input" type="email" inputMode="email" autoComplete="username" value={email} onChange={(e) => { setEmail(e.target.value); setError(null); }} /></div>
        <div className="field"><label htmlFor="wm-pw">Password</label>
          <input id="wm-pw" className="input" type="password" autoComplete="current-password" value={pw} onChange={(e) => { setPw(e.target.value); setError(null); }} /></div>
      </div>
      {error && <div role="alert" style={{ marginTop: 12, fontSize: 13, color: "var(--color-accent-700)", lineHeight: 1.5 }}>{error}</div>}
      <button type="submit" className="btn btn-primary btn-block" disabled={busy} style={{ marginTop: 20, minHeight: 48 }}>{busy ? "Signing in…" : "Sign in"}</button>
      <div style={{ marginTop: 14, fontSize: 12, color: "var(--color-neutral-600)", lineHeight: 1.5 }}>One login for everyone — your credentials decide what you see: worker, participant or family. Providers, plan managers and admins use the browser workspace.</div>
      <div style={{ marginTop: "auto", paddingTop: 16, fontSize: 11, color: "var(--color-neutral-500)" }}>© {new Date().getFullYear()} {provider}</div>
    </form>
  );
}
