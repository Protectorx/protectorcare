import { useEffect, useState } from "react";
import { Building2, ArrowRight, Loader2, Check, Sparkles, ShieldCheck, Heart } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { GuidedOnboardingWizard } from "@/components/onboarding/GuidedOnboardingWizard";
import { onboardingDemoToast } from "@/lib/demo-seed-status";
import { describeAbnProblem, normalizeAbn } from "@/lib/abn";
import { ndisRegistrationNumberProblem, normalizeRegistrationNumber } from "@/lib/ndis-bulk-claim";

type Capability = "care.ndis" | "care.aged_care";
const CAPABILITY_OPTIONS: { id: Capability; title: string; desc: string; icon: typeof ShieldCheck }[] = [
  { id: "care.ndis", title: "NDIS", desc: "Plan-managed and self-managed NDIS supports.", icon: ShieldCheck },
  { id: "care.aged_care", title: "Aged Care", desc: "Home Care Packages and aged-care services.", icon: Heart },
];

interface OnboardingWizardProps {
  onComplete: () => void;
}

/**
 * Entry point: if tenant already exists, show the guided 7-step wizard.
 * Otherwise show the original 3-step workspace creation flow, which
 * will reload and then show the guided wizard on next mount.
 */
export function OnboardingWizard({ onComplete }: OnboardingWizardProps) {
  const { user, tenant } = useAuth();

  // If tenant exists, show guided onboarding
  if (tenant) {
    return <GuidedOnboardingWizard onComplete={onComplete} />;
  }

  return <InitialSetupWizard onComplete={onComplete} />;
}

function InitialSetupWizard({ onComplete }: OnboardingWizardProps) {
  const { user } = useAuth();
  const isDemo = typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("demo") === "1";

  const [step, setStep] = useState(0);
  const [companyName, setCompanyName] = useState(
    () => user?.user_metadata?.company_name || ""
  );
  const [fullName, setFullName] = useState(
    () => user?.user_metadata?.full_name || ""
  );
  // Optional. PRTCAS's own ABN joins its support login to the existing PRTCAS organisation (atomic-onboard
  // → svc_platform_claim); any other ABN is stored on the new organisation.
  const [abn, setAbn] = useState("");
  const abnProblem = describeAbnProblem(abn, { required: false });
  const [loading, setLoading] = useState(false);
  // Signup creates a free workspace, which includes ONE care segment. Default
  // to a single selection; more segments unlock after upgrading, in
  // Settings -> Care Services.
  const [selectedCaps, setSelectedCaps] = useState<Capability[]>(["care.ndis"]);
  // Registration: NDIS/aged-care signups declare whether they're registered (→ their own registered
  // provider org, claim directly) or unregistered (→ operate under the Protector & Care umbrella and
  // claim through it).
  const [regStatus, setRegStatus] = useState<"registered" | "unregistered" | "">("");
  const [regNumber, setRegNumber] = useState("");
  const CAP_TO_PROGRAM: Record<Capability, "ndis" | "aged_care" | null> = {
    "care.ndis": "ndis", "care.aged_care": "aged_care",
  };
  const program = CAP_TO_PROGRAM[selectedCaps[0]] ?? null;
  // An NDIS number the bulk claim file would refuse is refused here, before it can be verified.
  const ndisNumberProblem = program === "ndis" && regStatus === "registered" ? ndisRegistrationNumberProblem(regNumber) : null;
  const programLabel = program === "ndis" ? "NDIS" : program === "aged_care" ? "Aged Care" : "";
  const needsRegistration = !!program;

  const steps = [
    { title: isDemo ? "Welcome to your ProtectorCare demo" : "Welcome to ProtectorCare",
      description: isDemo
        ? "We'll set up a workspace pre-filled with realistic sample data so you can explore everything immediately."
        : "Let's set up your workspace in a few steps." },
    { title: "Your Company", description: "What's your company or organization name?" },
    { title: "Your Name", description: "How should we address you?" },
    { title: "Which service do you provide?", description: "Pick your primary care segment. Your free workspace includes one — add more after upgrading, in Settings → Care Services." },
    ...(needsRegistration ? [{ title: `Are you a registered ${programLabel} provider?`, description: `Registered providers run their own organisation and claim ${programLabel} directly. If you're not registered, you'll operate under the Protector & Care umbrella and claim through it.` }] : []),
  ];

  const toggleCap = (cap: Capability) => {
    // Free signup = a single care segment, so this is single-select. Picking a
    // segment replaces the current choice rather than adding to it.
    setSelectedCaps([cap]);
  };

  // Auto-advance demo flow if metadata already has the values
  useEffect(() => {
    if (isDemo && companyName.length >= 2 && fullName.length >= 2 && step === 0) {
      // give the welcome screen one render, then jump to finish
    }
  }, [isDemo, companyName, fullName, step]);

  const handleFinish = async () => {
    if (!user) return;
    setLoading(true);
    try {
      // Plan chosen on /pricing (stashed under the same key Pricing writes).
      // Passing it lets atomic-onboard set tenants.plan + entitlements at
      // creation — previously this was omitted, so every paid signup landed
      // on the free tier.
      const pendingPlan = (() => {
        try { return sessionStorage.getItem("protectorcare:pending_plan"); } catch { return null; }
      })();

      const { data, error } = await supabase.functions.invoke("atomic-onboard", {
        body: {
          company_name: companyName,
          full_name: fullName,
          plan: pendingPlan || "free",
          seed_demo_data: isDemo,
          selected_capabilities: selectedCaps,
          ...(normalizeAbn(abn) ? { abn: normalizeAbn(abn) } : {}),
        },
      });

      if (error) {
        // supabase-js FunctionsHttpError.message is always the generic
        // "Edge Function returned a non-2xx status code" — the real reason is in
        // the response body (error.context). Read it so users see the actual cause
        // and the "already has a workspace" (409) path is detected correctly.
        let body: { error?: string; detail?: string; tenant_id?: string } = {};
        try { body = await (error as { context?: Response }).context?.json?.() ?? {}; } catch { /* no body */ }
        const reason = body.detail || body.error || error.message || "";
        if (body.tenant_id || /already|exists/i.test(reason)) {
          toast.info("Looks like your workspace is already set up. Reloading…");
          setTimeout(() => window.location.reload(), 600);
          return;
        }
        toast.error(reason || "Setup issue. Please try again or email hello@prtcas.com.au.");
        return;
      }

      if (data?.error) {
        if (data.tenant_id) {
          toast.info("Workspace already exists. Reloading…");
          setTimeout(() => window.location.reload(), 600);
        } else {
          toast.error(data.error);
        }
        return;
      }

      // PRTCAS's support login joined the existing PRTCAS organisation: nothing of this wizard's (plan,
      // registration) applies to it.
      if (data?.joined_platform) {
        toast.success(`You've joined ${data.tenant_name ?? "Protector & Care Advocacy Services"} as its support operator. Reloading…`);
        setTimeout(() => window.location.reload(), 1000);
        return;
      }

      // Plan is now applied by atomic-onboard at tenant creation (see body.plan
      // above). Clear the stash so a later signup doesn't inherit it.
      try {
        window.sessionStorage.removeItem("protectorcare:pending_plan");
      } catch {
        /* non-fatal */
      }

      // Record the registration declaration for the chosen program. atomic-onboard has already set the
      // caller's tenant, so set_tenant_registration resolves it server-side. Unregistered → auto-linked
      // to the Protector & Care umbrella; registered → their own registered org. Non-fatal: it can also
      // be set later in Admin → Registration.
      if (program && regStatus) {
        try {
          await supabase.rpc("set_tenant_registration" as any, {
            _program: program, _status: regStatus,
            _registration_number: regStatus === "registered"
              ? (program === "ndis" ? normalizeRegistrationNumber(regNumber) : regNumber.trim()) : null,
          });
        } catch { /* non-fatal — surfaced again as "Not declared" in Admin → Registration */ }
      }

      if (isDemo) {
        // Success only when the whole sample set landed; otherwise say what didn't (the demo banner
        // keeps showing it after the reload).
        const t = onboardingDemoToast(data);
        if (t.kind === "success") toast.success(t.title);
        else toast.warning(t.title, { description: t.description, duration: 8000 });
        setTimeout(() => window.location.reload(), t.kind === "success" ? 1000 : 5000);
      } else {
        toast.success("Workspace created! Reloading…");
        setTimeout(() => window.location.reload(), 1000);
      }
    } catch (err) {
      toast.error("Something went wrong");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardContent className="pt-8 pb-6 px-8">
          <div className="flex items-center justify-center mb-6">
            <div className="h-12 w-12 rounded-xl bg-primary flex items-center justify-center">
              <Building2 className="h-6 w-6 text-primary-foreground" />
            </div>
          </div>

          <div className="text-center mb-6">
            <h2 className="text-xl font-bold">{steps[step].title}</h2>
            <p className="text-sm text-muted-foreground mt-1">{steps[step].description}</p>
          </div>

          {/* Progress dots */}
          <div className="flex items-center justify-center gap-2 mb-6">
            {steps.map((_, i) => (
              <div key={i} className={`h-2 rounded-full transition-all ${i === step ? "w-6 bg-primary" : i < step ? "w-2 bg-primary" : "w-2 bg-muted"}`} />
            ))}
          </div>

          {step === 0 && (
            <div className="space-y-4">
              {isDemo && (
                <div className="flex items-start gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
                  <Sparkles className="h-4 w-4 text-primary mt-0.5 shrink-0" />
                  <p className="text-xs text-muted-foreground">
                    Your workspace will be pre-loaded with sample clients, shifts, invoices, employees and more — so you can explore every module instantly.
                  </p>
                </div>
              )}
              <p className="text-sm text-muted-foreground text-center">
                ProtectorCare is a compliance-first care operations platform. You'll set up your workspace, invite your team, and start managing your clients.
              </p>
              <Button className="w-full" onClick={() => setStep(1)}>
                Get Started <ArrowRight className="h-4 w-4 ml-2" />
              </Button>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Company Name</Label>
                <Input value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="Acme Corporation" autoFocus />
              </div>
              <div className="space-y-2">
                <Label htmlFor="onboarding-company-abn">ABN (optional)</Label>
                <Input id="onboarding-company-abn" value={abn} onChange={(e) => setAbn(e.target.value)} placeholder="51 824 753 556"
                  inputMode="numeric" aria-invalid={!!abnProblem} aria-describedby={abnProblem ? "onboarding-company-abn-problem" : undefined} />
                {abnProblem && <p id="onboarding-company-abn-problem" className="text-xs text-destructive">{abnProblem}</p>}
              </div>
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={() => setStep(0)}>Back</Button>
                <Button className="flex-1" onClick={() => setStep(2)} disabled={companyName.length < 2 || !!abnProblem}>
                  Continue <ArrowRight className="h-4 w-4 ml-2" />
                </Button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Your Full Name</Label>
                <Input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="John Doe" autoFocus />
              </div>
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={() => setStep(1)}>Back</Button>
                <Button className="flex-1" onClick={() => setStep(3)} disabled={fullName.length < 2}>
                  Continue <ArrowRight className="h-4 w-4 ml-2" />
                </Button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              {/* One choice (a free workspace has one care segment): a radio group of cards, each card a single
                  control named by its title. The mark is drawn, not a second button inside the card. */}
              <div className="space-y-2" role="radiogroup" aria-label="Care segment">
                {CAPABILITY_OPTIONS.map((opt, idx) => {
                  const Icon = opt.icon;
                  const checked = selectedCaps.includes(opt.id);
                  // One Tab stop for the group (the chosen card, or the first); the arrow keys move the choice.
                  const tabStop = checked || (idx === 0 && !CAPABILITY_OPTIONS.some((o) => selectedCaps.includes(o.id)));
                  const domId = `care-segment-${opt.id.replace(/\W/g, "-")}`;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      aria-labelledby={`${domId}-title`}
                      aria-describedby={`${domId}-desc`}
                      tabIndex={tabStop ? 0 : -1}
                      onClick={() => toggleCap(opt.id)}
                      onKeyDown={(e) => {
                        const n = CAPABILITY_OPTIONS.length;
                        const next = e.key === "ArrowDown" || e.key === "ArrowRight" ? (idx + 1) % n
                          : e.key === "ArrowUp" || e.key === "ArrowLeft" ? (idx - 1 + n) % n
                          : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
                        if (next < 0) return;
                        e.preventDefault();
                        toggleCap(CAPABILITY_OPTIONS[next].id);
                        const radios = e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]');
                        radios?.[next]?.focus();
                      }}
                      className={`w-full text-left flex items-start gap-3 rounded-lg border p-3 transition-colors ${
                        checked
                          ? "border-primary bg-primary/5"
                          : "border-border hover:bg-muted/40"
                      }`}
                    >
                      <span aria-hidden="true" className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${checked ? "border-primary" : "border-muted-foreground/50"}`}>
                        {checked && <span className="h-2 w-2 rounded-full bg-primary" />}
                      </span>
                      <Icon className="h-4 w-4 text-primary mt-0.5 shrink-0" aria-hidden="true" />
                      <div className="min-w-0">
                        <div id={`${domId}-title`} className="text-sm font-medium">{opt.title}</div>
                        <div id={`${domId}-desc`} className="text-xs text-muted-foreground">{opt.desc}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
              {selectedCaps.length === 0 && (
                <p className="text-xs text-destructive">Pick at least one care segment.</p>
              )}
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={() => setStep(2)}>Back</Button>
                {needsRegistration ? (
                  <Button className="flex-1" onClick={() => setStep(4)} disabled={selectedCaps.length === 0}>
                    Continue <ArrowRight className="h-4 w-4 ml-2" />
                  </Button>
                ) : (
                  <Button className="flex-1" onClick={handleFinish} disabled={loading || selectedCaps.length === 0}>
                    {loading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Check className="h-4 w-4 mr-2" />}
                    Create Workspace
                  </Button>
                )}
              </div>
            </div>
          )}

          {step === 4 && needsRegistration && (
            <div className="space-y-4">
              <div className="space-y-2">
                <button type="button" onClick={() => { setRegStatus("registered"); }}
                  className={`w-full text-left flex items-start gap-3 rounded-lg border p-3 transition-colors ${regStatus === "registered" ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"}`}>
                  <ShieldCheck className="h-4 w-4 text-primary mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-sm font-medium">Yes — we're a registered {programLabel} provider</div>
                    <div className="text-xs text-muted-foreground">Run your own organisation and claim {programLabel} directly.</div>
                  </div>
                </button>
                <button type="button" onClick={() => { setRegStatus("unregistered"); }}
                  className={`w-full text-left flex items-start gap-3 rounded-lg border p-3 transition-colors ${regStatus === "unregistered" ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"}`}>
                  <Building2 className="h-4 w-4 text-primary mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-sm font-medium">No — we're not registered</div>
                    <div className="text-xs text-muted-foreground">Operate under the Protector & Care umbrella and claim through it.</div>
                  </div>
                </button>
              </div>

              {regStatus === "registered" && (
                <div className="space-y-2">
                  <Label>{program === "ndis" ? "NDIS registration number" : "Provider registration number (Aged Care Quality and Safety Commission)"}</Label>
                  <Input value={regNumber} onChange={(e) => setRegNumber(e.target.value)}
                    placeholder={program === "ndis" ? "e.g. 4050012345" : "Provider registration number"} autoFocus
                    aria-invalid={ndisNumberProblem ? true : undefined} />
                  {ndisNumberProblem && regNumber.trim() !== "" && (
                    <p className="text-xs text-destructive">{ndisNumberProblem}</p>
                  )}
                </div>
              )}

              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={() => setStep(3)}>Back</Button>
                <Button className="flex-1" onClick={handleFinish}
                  disabled={loading || !regStatus || (regStatus === "registered" && (regNumber.trim().length < 2 || !!ndisNumberProblem))}>
                  {loading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Check className="h-4 w-4 mr-2" />}
                  Create Workspace
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
