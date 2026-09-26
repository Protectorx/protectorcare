// Worker design → Biometric ("Unlock faster"). Uses the phone's own fingerprint / face unlock
// (WebAuthn platform authenticator). Phones without one skip straight to Today.
import { useEffect, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { useWorkerBrand } from "@/hooks/use-worker-mobile";
import { biometricEnrolled, enrolBiometric, markActive, platformAuthenticatorAvailable } from "@/lib/biometric-unlock";
import { screenPad } from "@/components/mobile/auth-kit";

export default function Biometric() {
  const navigate = useNavigate();
  const { session } = useWorkerSession();
  const { data: brand } = useWorkerBrand();
  const [supported, setSupported] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { platformAuthenticatorAvailable().then(setSupported); }, []);
  useEffect(() => {
    if (supported === false || (session && biometricEnrolled(session.employee_id))) navigate("/m/today", { replace: true });
  }, [supported, session, navigate]);

  if (!session) return <Navigate to="/m/login" replace />;

  const done = () => { markActive(); navigate("/m/today", { replace: true }); };
  const bioYes = async () => {
    setBusy(true);
    try {
      await enrolBiometric(session.employee_id, brand?.first_name ?? "Worker");
      toast("Fingerprint unlock enabled");
      done();
    } catch {
      toast("Fingerprint wasn’t set up — you can turn it on later in Profile");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-screen-label="Biometric" style={screenPad}>
      <div style={{ borderTop: "2px solid var(--color-divider)", paddingTop: 14 }}>
        <div style={{ fontFamily: "var(--font-heading)", fontSize: 26, fontWeight: 700 }}>Unlock faster</div>
        <div style={{ fontSize: 13, color: "var(--color-neutral-700)", marginTop: 6, lineHeight: 1.5 }}>Use your fingerprint instead of your PIN. Your PIN stays as backup.</div>
      </div>
      <div style={{ margin: "48px 0" }}>
        <svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="var(--color-accent)" strokeWidth="1.5" strokeLinecap="round"><path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4" /><path d="M14 13.12c0 2.38 0 6.38-1 8.88" /><path d="M17.29 21.02c.12-.6.43-2.3.5-3.02" /><path d="M2 12a10 10 0 0 1 18-6" /><path d="M2 16h.01" /><path d="M21.8 16c.2-2 .131-5.354 0-6" /><path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2" /><path d="M8.65 22c.21-.66.45-1.32.57-2" /><path d="M9 6.8a6 6 0 0 1 9 5.2v2" /></svg>
      </div>
      <div style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
        <button className="btn btn-primary btn-block" onClick={bioYes} disabled={busy || supported !== true} style={{ minHeight: 48 }}>{busy ? "Waiting for fingerprint…" : "Enable fingerprint"}</button>
        <button className="btn btn-ghost btn-block" onClick={done} style={{ minHeight: 44 }}>Skip for now</button>
      </div>
    </div>
  );
}
