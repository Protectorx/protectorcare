// Worker design → Worker onboarding (3 steps): verify your mobile, confirm your details, payroll &
// compliance. Nothing is written until the PIN is set (that's what creates the phone session) —
// the answers wait on this phone, then SetupPin saves them.
import { useEffect, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useInvitePreview } from "@/hooks/use-worker-invite";
import { screenPad } from "@/components/mobile/auth-kit";
import { brandVars, dobLabel, loadOnboard, onboardProblems, saveOnboard, sendCode, verifyCode, type OnboardDraft } from "@/lib/worker-auth";

type Sms = { state: "sending" } | { state: "sent" } | { state: "unavailable"; reason: string };

export default function Onboarding() {
  const { token = "" } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { data: inv, isLoading, isError } = useInvitePreview(token);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [d, setD] = useState<OnboardDraft | null>(() => loadOnboard(token));
  const [code, setCode] = useState("");
  const [sms, setSms] = useState<Sms>({ state: "sending" });
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  useEffect(() => {
    if (inv && !d) setD({ name: inv.full_name ?? "", dob: dobLabel(inv.date_of_birth), email: inv.email ?? "", phone: "", bsb: "", acct: "", superFund: "", mobileOk: inv.mobile_verified });
  }, [inv, d]);
  useEffect(() => { if (d) saveOnboard(token, d); }, [token, d]);

  // Step 1: text the code once.
  useEffect(() => {
    if (!inv || step !== 1 || d?.mobileOk) return;
    let live = true;
    sendCode(token).then((r) => {
      if (!live) return;
      if (r.ok && r.body.sent) setSms({ state: "sent" });
      else setSms({ state: "unavailable", reason: r.body.reason ?? "send_failed" });
    }).catch(() => live && setSms({ state: "unavailable", reason: "send_failed" }));
    return () => { live = false; };
  }, [inv, step, token, d?.mobileOk]);

  if (isError) return <Navigate to={`/m/setup/${token}`} replace />;
  if (isLoading || !inv || !d) {
    return <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}><Loader2 className="h-6 w-6 animate-spin" style={{ color: "var(--color-neutral-600)" }} /></div>;
  }

  const set = (k: keyof OnboardDraft) => (e: React.ChangeEvent<HTMLInputElement>) => { setD({ ...d, [k]: e.target.value }); setErrors([]); };
  const smsDown = sms.state === "unavailable";

  async function obNext() {
    if (!d) return;
    if (step === 1) {
      if (d.mobileOk || smsDown) { setStep(2); return; }
      setBusy(true);
      const r = await verifyCode(token, code).catch(() => null);
      setBusy(false);
      if (r?.ok && r.body.ok) { setD({ ...d, mobileOk: true }); setStep(2); return; }
      setErrors([r?.body.error ?? "Couldn’t check the code."]);
      return;
    }
    const problems = onboardProblems(step, d);
    if (problems.length) { setErrors(problems); return; }
    if (step === 2) { setStep(3); return; }
    navigate(`/m/setup/${token}/pin`);
  }

  const resend = () => {
    setSms({ state: "sending" }); setCode("");
    sendCode(token).then((r) => {
      if (r.ok && r.body.sent) { setSms({ state: "sent" }); toast("New code sent"); }
      else setSms({ state: "unavailable", reason: r.body.reason ?? "send_failed" });
    });
  };

  const h = { fontFamily: "var(--font-heading)", fontSize: 17, fontWeight: 700 } as const;
  const sub = { fontSize: 13, color: "var(--color-neutral-700)", marginTop: 4 } as const;

  return (
    <div data-screen-label="Worker onboarding" style={{ ...screenPad, padding: 24, paddingTop: "calc(24px + env(safe-area-inset-top))", ...brandVars(inv.brand_color) }}>
      <div style={{ borderTop: "2px solid var(--color-divider)", paddingTop: 12, display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <div style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 700 }}>Worker onboarding</div>
        <span style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>Step {step} of 3</span>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 3, marginTop: 10 }}>
        {[1, 2, 3].map((n) => <span key={n} style={{ height: 6, background: n <= step ? "var(--color-accent)" : "var(--color-neutral-300)" }} />)}
      </div>

      {step === 1 && (
        <div style={{ marginTop: 20 }}>
          <div style={h}>Verify your mobile</div>
          {d.mobileOk ? (
            <div style={sub}>Your mobile{inv.phone_mask ? ` (${inv.phone_mask})` : ""} is verified.</div>
          ) : sms.state === "sending" ? (
            <div style={sub}>Sending a code to {inv.phone_mask ?? "your mobile"}…</div>
          ) : sms.state === "sent" ? (
            <>
              <div style={sub}>We texted a code to {inv.phone_mask} — the number {inv.provider_name} has on file.</div>
              <div className="field" style={{ marginTop: 14 }}><label htmlFor="ob-code">6-digit code</label>
                <input id="ob-code" className="input" value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, "").slice(0, 6)); setErrors([]); }} inputMode="numeric" autoComplete="one-time-code" style={{ fontFamily: "var(--font-heading)", fontSize: 20, letterSpacing: ".3em" }} /></div>
              <button type="button" className="btn btn-ghost" onClick={resend} style={{ marginTop: 8, minHeight: 44, paddingLeft: 0 }}>Send a new code</button>
            </>
          ) : (
            <>
              <div style={sub}>
                {sms.reason === "no_phone" ? `${inv.provider_name} doesn’t have a mobile for you yet — add it below.`
                  : "We can’t text a code right now — the invite link you opened has confirmed it’s you."} Shift alerts go to this number.
              </div>
              <div className="field" style={{ marginTop: 14 }}><label htmlFor="ob-phone">Mobile</label>
                <input id="ob-phone" className="input" value={d.phone} onChange={set("phone")} inputMode="tel" autoComplete="tel" placeholder={inv.phone_mask ?? "0412 336 902"} /></div>
            </>
          )}
        </div>
      )}

      {step === 2 && (
        <div style={{ marginTop: 20 }}>
          <div style={h}>Confirm your details</div>
          <div style={sub}>Pre-filled from your invite — fix anything that’s wrong.</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 14 }}>
            <div className="field"><label htmlFor="ob-name">Full name</label><input id="ob-name" className="input" value={d.name} onChange={set("name")} autoComplete="name" /></div>
            <div className="field"><label htmlFor="ob-dob">Date of birth</label><input id="ob-dob" className="input" value={d.dob} onChange={set("dob")} placeholder="14 Mar 1994" autoComplete="bday" /></div>
            <div className="field"><label htmlFor="ob-email">Email</label><input id="ob-email" className="input" type="email" value={d.email} onChange={set("email")} autoComplete="email" /></div>
          </div>
        </div>
      )}

      {step === 3 && (
        <div style={{ marginTop: 20 }}>
          <div style={h}>Payroll & compliance</div>
          <div style={sub}>Where your pay goes. Qualifications upload from Profile — AI verifies and files them.</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 14 }}>
            <div style={{ display: "flex", gap: 10 }}>
              <div className="field" style={{ flex: 1 }}><label htmlFor="ob-bsb">BSB</label><input id="ob-bsb" className="input" value={d.bsb} onChange={set("bsb")} inputMode="numeric" autoComplete="off" /></div>
              <div className="field" style={{ flex: 1.4 }}><label htmlFor="ob-acct">Account no.</label><input id="ob-acct" className="input" value={d.acct} onChange={set("acct")} inputMode="numeric" autoComplete="off" /></div>
            </div>
            <div className="field"><label htmlFor="ob-super">Super fund</label><input id="ob-super" className="input" value={d.superFund} onChange={set("superFund")} /></div>
          </div>
          <div style={{ border: "2px solid var(--color-divider)", background: "var(--color-neutral-100)", padding: "10px 12px", marginTop: 14, fontSize: 12, lineHeight: 1.5, color: "var(--color-neutral-700)" }}>Next you’ll set a PIN and fingerprint for quick, secure unlocks on shift.</div>
        </div>
      )}

      {errors.length > 0 && (
        <div role="alert" style={{ marginTop: 12, fontSize: 13, color: "var(--color-accent-700)", lineHeight: 1.5 }}>{errors.map((e) => <div key={e}>{e}</div>)}</div>
      )}
      <div style={{ marginTop: "auto", paddingTop: 16 }}>
        <button className="btn btn-primary btn-block" onClick={obNext} disabled={busy || (step === 1 && !d.mobileOk && (sms.state === "sending" || (sms.state === "sent" && code.length !== 6)))} style={{ minHeight: 48 }}>
          {step === 1 ? (d.mobileOk || smsDown ? "Continue" : busy ? "Checking…" : "Verify code") : step === 2 ? "Looks right" : "Finish onboarding"}
        </button>
      </div>
    </div>
  );
}
