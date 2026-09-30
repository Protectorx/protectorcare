// Worker design → PIN setup ("Secure your app"): create a 4-digit PIN, then confirm it.
// Two ways in: from an invite (/m/setup/:token/pin — this finishes setup, creates the phone session
// and saves the onboarding answers) or after an email + password sign-in (/m/pin).
import { useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { rpc } from "@/hooks/use-worker-mobile";
import { PinPad, screenPad } from "@/components/mobile/auth-kit";
import { clearOnboard, completeSetup, loadOnboard, parseDob, setPin } from "@/lib/worker-auth";
import { workerMobileError } from "@/lib/worker-mobile";

/** Saves what the worker entered during onboarding; returns what couldn't be saved. */
async function saveOnboarding(sessionToken: string, token: string): Promise<string[]> {
  const d = loadOnboard(token);
  if (!d) return [];
  const failed: string[] = [];
  const { error } = await rpc("worker_mobile_save_onboarding", {
    _session_token: sessionToken, _full_name: d.name.trim(), _date_of_birth: parseDob(d.dob), _email: d.email.trim(), _phone: d.phone.trim() || null,
  });
  if (error) failed.push(`your details (${workerMobileError(error)})`);
  if (d.bsb.trim() && d.acct.trim()) {
    const { error: e } = await rpc("worker_mobile_request_profile_change", {
      _session_token: sessionToken, _section: "bank",
      _changes: { bank_bsb: d.bsb.trim(), bank_account_number: d.acct.replace(/\s/g, ""), bank_account_name: d.name.trim() },
    });
    if (e) failed.push("bank details");
  }
  if (d.superFund.trim()) {
    const { error: e } = await rpc("worker_mobile_request_profile_change", { _session_token: sessionToken, _section: "super", _changes: { super_fund_name: d.superFund.trim() } });
    if (e) failed.push("super fund");
  }
  // Onboarding is done on the phone: it goes to Onboarding approvals for the manager. Today shows
  // what's still missing (tax declaration, emergency contact…) and lets the worker resend it.
  if (!failed.length) {
    const { error: se } = await rpc("worker_mobile_submit_onboarding", { _session_token: sessionToken });
    if (se) failed.push("sending it to your manager (use Today to send it)");
    else clearOnboard(token);
  }
  return failed;
}

export default function SetupPin() {
  const { token } = useParams<{ token?: string }>();
  const navigate = useNavigate();
  const { session, setSession } = useWorkerSession();
  const [stage, setStage] = useState<0 | 1>(0);
  const [pin1, setPin1] = useState("");
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);

  if (!token && !session) return <Navigate to="/m/login" replace />;

  const restart = (msg: string) => { setStage(0); setPin1(""); setRound((r) => r + 1); toast(msg); };

  async function onComplete(pin: string) {
    if (stage === 0) { setPin1(pin); setStage(1); setRound((r) => r + 1); return; }
    if (pin !== pin1) { restart("PINs didn’t match — start again"); return; }
    setBusy(true);
    try {
      if (token) {
        const r = await completeSetup(token, pin);
        if (!r.ok || !r.body.session_token) { restart(r.body.error === "invalid_or_expired" ? "This invite has expired — ask your manager for a new one" : "Couldn’t finish setup — try again"); return; }
        setSession({ token: r.body.session_token, employee_id: r.body.employee_id, expires_at: r.body.expires_at });
        const failed = await saveOnboarding(r.body.session_token, token);
        if (failed.length) toast.error(`Set up — but we couldn’t save ${failed.join(", ")}. Add them from Profile.`);
        else toast("Onboarding sent to your manager — finish the checklist on Today");
      } else {
        const r = await setPin(session!.token, pin);
        if (!r.ok) { restart(r.body.error ?? "Couldn’t save your PIN — try again"); return; }
      }
      navigate("/m/bio", { replace: true });
    } catch {
      restart("Couldn’t reach the server — try again");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-screen-label="PIN setup" style={{ ...screenPad, overflow: "hidden" }}>
      <div style={{ borderTop: "2px solid var(--color-divider)", paddingTop: 14 }}>
        <div style={{ fontFamily: "var(--font-heading)", fontSize: 12, letterSpacing: ".14em", textTransform: "uppercase", color: "var(--color-neutral-600)" }}>Secure your app</div>
        <div style={{ fontFamily: "var(--font-heading)", fontSize: 26, fontWeight: 700, marginTop: 6 }}>{busy ? "Saving your PIN…" : stage === 0 ? "Create a 4-digit PIN" : "Confirm your PIN"}</div>
        <div style={{ fontSize: 13, color: "var(--color-neutral-700)", marginTop: 6 }}>{stage === 0 ? "You’ll use this to unlock the app on shift." : "Enter the same PIN again."}</div>
      </div>
      <PinPad onComplete={onComplete} disabled={busy} resetKey={round} />
    </div>
  );
}
