import { useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Loader2, ClipboardCheck, ShieldCheck, HeartHandshake, Users, Briefcase, HomeIcon, UserCog } from "lucide-react";
import { toast } from "sonner";
import { describeAbnProblem, normalizeAbn } from "@/lib/abn";
import { errorId, fieldA11y } from "@/lib/form-feedback";
import { TurnstileWidget, type TurnstileHandle } from "@/components/security/TurnstileWidget";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  REGISTERED_PROVIDER_REFUSAL, SUBCONTRACTOR_RULE_TEXT, SUBCONTRACTOR_RULE_TITLE,
  subcontractorRegistrationProblem, type RegistrationStatus,
} from "@/lib/subcontractor-eligibility";

// One portal, every actor type — but a distinct flow per type, and EVERY onboarding is reviewed
// and approved by ProtectorCare (the platform owner/operator) before it goes live.
// BR-1 (docs/business-rules.md): provider / PM / SC sign-ups here are PRTCAS subcontractors, and a
// subcontractor must be a NON-registered provider. The applicant states it; register-business-entity
// and the database enforce it.
type Kind = "pm" | "sc" | "provider";

/**
 * supabase-js turns any non-2xx from an edge function into a FunctionsHttpError whose message is the
 * useless "Edge Function returned a non-2xx status code" — the body, where the endpoint put the
 * sentence the registrant can act on ("That ABN fails the ATO checksum…"), is left unread on
 * `error.context`. Dig it out; fall back to the generic message if it isn't JSON.
 */
async function readEdgeError(error: unknown, fallback: string): Promise<string> {
  const res = (error as { context?: Response } | null)?.context;
  if (res && typeof res.json === "function") {
    try {
      const body = (await res.json()) as { detail?: string; error?: string } | null;
      const message = body?.detail || body?.error;
      if (message) return message;
    } catch { /* not JSON, or the body was already consumed — fall through */ }
  }
  return (error as Error | null)?.message || fallback;
}

export default function JoinPortal() {
  // ?as=provider|pm|sc opens that flow directly (e.g. from the pricing page).
  const [params] = useSearchParams();
  const initial = params.get("as");
  const [signup, setSignup] = useState<Kind | null>(initial === "provider" || initial === "pm" || initial === "sc" ? initial : null);
  const emptyForm = { legal_name: "", trading_name: "", abn: "", contact_email: "", registration_status: "" as RegistrationStatus | "" };
  const [form, setForm] = useState(emptyForm);
  const [submitting, setSubmitting] = useState(false);
  // Cloudflare Turnstile token (verified by register-business-entity; single-use).
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const captcha = useRef<TurnstileHandle>(null);

  // The ABN is optional on this form (PRTCAS chases a missing one at review) but it must be a real
  // one if given — "11 digits" would wave 12345678901 through, and this is the first record the
  // umbrella has of a business it may later pay. The edge function and a CHECK constraint on
  // business_entities enforce the same ATO checksum; this is here so the registrant sees the problem
  // beside the field instead of as a rejected submission.
  const abnProblem = describeAbnProblem(form.abn, { required: false });
  const registrationProblem = subcontractorRegistrationProblem({ registration_status: form.registration_status });
  const declaredRegistered = form.registration_status === "registered";
  const canSubmit =
    form.legal_name.trim().length >= 2 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.contact_email) &&
    !abnProblem &&
    !registrationProblem &&
    !!captchaToken;

  const submit = async () => {
    if (!signup || !canSubmit) return;
    setSubmitting(true);
    try {
      // Send the digits, not the spaces and hyphens people paste.
      const payload = { ...form, abn: normalizeAbn(form.abn) };
      const { data, error } = await supabase.functions.invoke("register-business-entity", { body: { entity_type: signup, ...payload, turnstile_token: captchaToken } });
      // `detail` first: the server sends the sentence a registrant can act on, `error` is the code.
      if (error) throw new Error(await readEdgeError(error, "Registration failed"));
      const failure = data as { error?: string; detail?: string } | null;
      if (failure?.error) throw new Error(failure.detail || failure.error);
      toast.success("Registration submitted — ProtectorCare will review and approve your account.");
      setSignup(null);
      setForm(emptyForm);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      captcha.current?.reset();
      setSubmitting(false);
    }
  };

  const roles = [
    { icon: ClipboardCheck, title: "Plan Manager", desc: "Plan-manage NDIS participants under our umbrella registration.", cta: "Register your business", onClick: () => setSignup("pm") },
    { icon: ShieldCheck, title: "Support Coordinator", desc: "Coordinate supports for participants under our umbrella.", cta: "Register your business", onClick: () => setSignup("sc") },
    { icon: Briefcase, title: "Provider", desc: "Not registered with the NDIS Commission or as an aged care provider? Deliver supports as a PRTCAS subcontractor under our registration.", cta: "Register your business", onClick: () => setSignup("provider") },
    { icon: HeartHandshake, title: "Participant", desc: "Get support with your NDIS plan and choose your own plan manager and coordinator.", cta: "Refer yourself", to: "/refer" },
    { icon: UserCog, title: "Support worker", desc: "Join a provider's team. Your provider invites you to set up your worker account.", cta: "Contact us", to: "/contact" },
    { icon: Users, title: "Family / nominee", desc: "Access a participant's portal as a nominated representative.", cta: "Contact us", to: "/contact" },
  ];

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-4xl mx-auto px-4 py-12">
        <div className="flex items-center justify-between mb-8">
          <div>
            <h1 className="text-3xl font-bold">Join ProtectorCare</h1>
            <p className="text-muted-foreground mt-1">One place for everyone. Choose how you're joining — each has its own quick onboarding.</p>
          </div>
          <Button variant="outline" asChild><Link to="/login">Sign in</Link></Button>
        </div>

        <div className="rounded-md border border-primary/30 bg-primary/5 p-3 mb-6 flex items-start gap-2 text-sm">
          <ShieldCheck className="h-4 w-4 text-primary mt-0.5 shrink-0" />
          <p>Every onboarding is reviewed and <strong>approved by ProtectorCare</strong> before it goes live. Plan Management and Support Coordination operate as separate businesses under our umbrella — participants choose their own, so there's no conflict of interest.</p>
        </div>

        <div className="rounded-md border border-warning/40 bg-warning/5 p-3 mb-6 text-sm" data-testid="subcontractor-rule">
          <p className="font-semibold">{SUBCONTRACTOR_RULE_TITLE}</p>
          <p className="mt-1 text-muted-foreground">{SUBCONTRACTOR_RULE_TEXT}</p>
          <p className="mt-1 text-muted-foreground">Registered provider? <Link to="/signup" className="underline">Sign up for your own tenancy</Link> instead.</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {roles.map((r) => (
            <Card key={r.title}>
              <CardContent className="p-4 flex flex-col h-full">
                <div className="flex items-center gap-2 mb-1"><r.icon className="h-5 w-5 text-primary" /><h2 className="font-semibold">{r.title}</h2></div>
                <p className="text-sm text-muted-foreground flex-1">{r.desc}</p>
                <div className="mt-3">
                  {r.to
                    ? <Button size="sm" variant="outline" asChild><Link to={r.to}>{r.cta}</Link></Button>
                    : <Button size="sm" onClick={r.onClick}>{r.cta}</Button>}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        <p className="text-xs text-muted-foreground mt-6 flex items-center gap-1"><HomeIcon className="h-3 w-3" /> Already have an account? <Link to="/login" className="underline">Sign in here</Link>.</p>
      </div>

      <Dialog open={!!signup} onOpenChange={(o) => { if (!o) setSignup(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Register as a {signup === "pm" ? "Plan Manager" : signup === "sc" ? "Support Coordinator" : "Provider"}</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">Tell us about your business. ProtectorCare reviews every registration before activating your account.</p>
          <p className="text-xs rounded-md border border-warning/40 bg-warning/5 p-2"><strong>{SUBCONTRACTOR_RULE_TITLE}.</strong> {SUBCONTRACTOR_RULE_TEXT}</p>
          <div className="space-y-3">
            <div className="space-y-1"><Label className="text-xs">Legal business name *</Label><Input value={form.legal_name} onChange={(e) => setForm((f) => ({ ...f, legal_name: e.target.value }))} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1"><Label className="text-xs">Trading name</Label><Input value={form.trading_name} onChange={(e) => setForm((f) => ({ ...f, trading_name: e.target.value }))} /></div>
              <div className="space-y-1">
                <Label className="text-xs" htmlFor="join-abn">ABN</Label>
                <Input
                  value={form.abn}
                  onChange={(e) => setForm((f) => ({ ...f, abn: e.target.value }))}
                  placeholder="51 824 753 556"
                  inputMode="numeric"
                  {...fieldA11y(abnProblem ? { abn: abnProblem } : null, "abn", "join-abn")}
                />
                {abnProblem && <p id={errorId("join-abn")} className="text-xs text-destructive">{abnProblem}</p>}
              </div>
            </div>
            <div className="space-y-1"><Label className="text-xs">Contact email *</Label><Input type="email" value={form.contact_email} onChange={(e) => setForm((f) => ({ ...f, contact_email: e.target.value }))} /></div>
            <fieldset className="space-y-2">
              <legend className="text-xs font-medium">Is your business registered with the NDIS Quality and Safeguards Commission, or an approved aged care provider? *</legend>
              <RadioGroup
                value={form.registration_status}
                onValueChange={(v) => setForm((f) => ({ ...f, registration_status: v as RegistrationStatus }))}
                aria-describedby={declaredRegistered ? errorId("join-registration") : undefined}
              >
                <div className="flex items-center gap-2"><RadioGroupItem value="unregistered" id="join-reg-no" /><Label htmlFor="join-reg-no" className="text-xs font-normal">No — not registered for NDIS or aged care</Label></div>
                <div className="flex items-center gap-2"><RadioGroupItem value="registered" id="join-reg-yes" /><Label htmlFor="join-reg-yes" className="text-xs font-normal">Yes — registered for NDIS and/or aged care</Label></div>
              </RadioGroup>
              {declaredRegistered && (
                <p id={errorId("join-registration")} role="alert" className="text-xs text-destructive">
                  {REGISTERED_PROVIDER_REFUSAL} <Link to="/signup" className="underline">Sign up as a registered provider</Link>.
                </p>
              )}
            </fieldset>
          </div>
          <TurnstileWidget ref={captcha} action="business_registration" onToken={setCaptchaToken} />
          <DialogFooter><Button onClick={submit} disabled={submitting || !canSubmit}>{submitting && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Submit registration</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
