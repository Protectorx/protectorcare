import { orgDateOf, orgToday } from "@/lib/org-date";
import { useState, useEffect } from "react";
import { Building2, ArrowRight, ArrowLeft, Loader2, Check, Users, FileText, DollarSign, UserPlus, Calendar, Play, SkipForward } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { AlertCircle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";
import { planTypeSegment, terminologyFor } from "@/lib/segment-config";

interface GuidedOnboardingWizardProps {
  onComplete: () => void;
}

const STEPS = [
  { title: "Welcome to ProtectorCare", description: "Let's set up your workspace step by step.", icon: Building2 },
  { title: "Company Setup", description: "Create your organisation workspace.", icon: Building2 },
  { title: "Add First Client", description: "Register your first participant or client.", icon: Users },
  { title: "Care Plan", description: "Upload or configure a care plan.", icon: FileText },
  { title: "Configure Pricing", description: "Select your funding model and pricing.", icon: DollarSign },
  { title: "Add First Worker", description: "Register your first support worker.", icon: UserPlus },
  { title: "Assign First Shift", description: "Create a shift assignment.", icon: Calendar },
  { title: "Ready to Go!", description: "Your workspace is set up and ready.", icon: Play },
];

export function GuidedOnboardingWizard({ onComplete }: GuidedOnboardingWizardProps) {
  const { user, tenant } = useAuth();
  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(false);
  const [errorState, setErrorState] = useState<{ message: string; canRetry: boolean } | null>(null);

  // Step 1 - Company
  const [companyName, setCompanyName] = useState(() => user?.user_metadata?.company_name || "");
  const [fullName, setFullName] = useState(() => user?.user_metadata?.full_name || "");

  // Step 2 - Client
  const [clientName, setClientName] = useState("");
  const [clientEmail, setClientEmail] = useState("");
  const [clientPhone, setClientPhone] = useState("");

  // Step 3 - Care Plan
  const [planType, setPlanType] = useState("ndis");
  // The programme the chosen plan type files under (C17C): aged care for an aged care plan, otherwise 'ndis'.
  const planSegment = planTypeSegment(planType);
  const [ndisNumber, setNdisNumber] = useState("");

  // Step 4 - Pricing
  const [fundingModel, setFundingModel] = useState("ndis");

  // Step 5 - Worker
  const [workerName, setWorkerName] = useState("");
  const [workerEmail, setWorkerEmail] = useState("");
  const [workerPhone, setWorkerPhone] = useState("");

  // Step 6 - Shift
  const [shiftDate, setShiftDate] = useState(() => orgToday());
  const [shiftStart, setShiftStart] = useState("09:00");
  const [shiftEnd, setShiftEnd] = useState("17:00");

  // Progress tracking
  const [completedSteps, setCompletedSteps] = useState<Set<number>>(new Set());
  const [createdClientId, setCreatedClientId] = useState<string | null>(null);
  const [createdWorkerId, setCreatedWorkerId] = useState<string | null>(null);

  // tenant_settings is one row per tenant with a `settings` jsonb column (there
  // is no key/value model). Merge a patch into settings without clobbering other
  // keys: read current settings, merge, upsert on tenant_id.
  const mergeTenantSetting = async (patch: Record<string, unknown>) => {
    if (!tenant) return;
    const { data: existing } = await dbUntyped
      .from("tenant_settings")
      .select("settings")
      .eq("tenant_id", tenant.id)
      .maybeSingle();
    const settings = { ...((existing?.settings as Record<string, unknown>) ?? {}), ...patch };
    await dbUntyped
      .from("tenant_settings")
      .upsert({ tenant_id: tenant.id, settings }, { onConflict: "tenant_id" });
  };

  // Load saved progress
  useEffect(() => {
    if (!tenant) return;
    dbUntyped
      .from("tenant_settings")
      .select("settings")
      .eq("tenant_id", tenant.id)
      .maybeSingle()
      .then(({ data }: any) => {
        const progress = data?.settings?.onboarding_progress;
        if (progress) {
          if (progress.step) setStep(progress.step);
          if (progress.completed) setCompletedSteps(new Set(progress.completed));
        }
      });
  }, [tenant]);

  const saveProgress = async (currentStep: number, completed: Set<number>) => {
    await mergeTenantSetting({ onboarding_progress: { step: currentStep, completed: Array.from(completed) } });
  };

  const markDone = (stepIdx: number) => {
    const updated = new Set(completedSteps);
    updated.add(stepIdx);
    setCompletedSteps(updated);
    return updated;
  };

  const handleCompanySetup = async () => {
    if (!user) return;
    setLoading(true);
    setErrorState(null);
    try {
      // Pass the plan chosen on /pricing so the tenant is created on the paid
      // tier (not silently free).
      const pendingPlan = (() => {
        try { return sessionStorage.getItem("protectorcare:pending_plan"); } catch { return null; }
      })();
      const { data, error } = await supabase.functions.invoke("atomic-onboard", {
        body: { company_name: companyName, full_name: fullName, plan: pendingPlan || "free" },
      });
      if (error) {
        // The real reason lives in the response body (error.context), not the
        // generic FunctionsHttpError.message. Read it so the user sees the cause.
        let body: { error?: string; detail?: string; tenant_id?: string } = {};
        try { body = await (error as { context?: Response }).context?.json?.() ?? {}; } catch { /* no body */ }
        const msg = body.detail || body.error || error.message || "Setup issue";
        if (body.tenant_id || /already|exists/i.test(msg)) {
          toast.info("Looks like your workspace is already set up. Reloading…");
          setTimeout(() => window.location.reload(), 600);
          return;
        }
        setErrorState({ message: msg, canRetry: true });
        return;
      }
      if (data?.error) {
        if (data.tenant_id) {
          toast.info("Workspace already exists. Reloading…");
          setTimeout(() => window.location.reload(), 600);
          return;
        }
        setErrorState({ message: data.error, canRetry: true });
        return;
      }
      toast.success("Workspace created!");
      const done = markDone(1);
      setStep(2);
      await saveProgress(2, done);
      setTimeout(() => window.location.reload(), 500);
    } catch (e: any) {
      setErrorState({ message: e?.message ?? "Something went wrong setting up your workspace.", canRetry: true });
    } finally {
      setLoading(false);
    }
  };

  const handleAddClient = async () => {
    if (!tenant) return;
    setLoading(true);
    try {
      const data = await insertMutation("clients", {
        tenant_id: tenant.id,
        name: clientName,
        email: clientEmail || null,
        phone: clientPhone || null,
        status: "active",
      }, { select: "id", single: true }) as any;
      setCreatedClientId(data.id);
      toast.success("Client added!");
      const done = markDone(2);
      setStep(3);
      await saveProgress(3, done);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setLoading(false);
    }
  };

  const handleCarePlan = async () => {
    if (!tenant || !createdClientId) {
      const done = markDone(3);
      setStep(4);
      await saveProgress(4, done);
      return;
    }
    setLoading(true);
    try {
      // C17C: the client was created before the plan type was chosen, with the default segment 'ndis'. An aged care
      // client filed as NDIS has their shifts screened as NDIS supports, so file the client under their programme
      // first (a retry after a failure here inserts no second plan, and a retry with another plan type refiles them).
      // A private plan leaves the client as they are.
      if (planType !== "private") await updateMutation("clients", createdClientId, { segment: planSegment });
      await insertMutation("care_plans", {
        tenant_id: tenant.id,
        client_id: createdClientId,
        plan_type: planType,
        ndis_number: ndisNumber || null,
        plan_start_date: orgToday(),
        plan_end_date: orgDateOf(Date.now() + 365 * 86400000),
        status: "active",
        // Audit fix: was "hcp", a segment string nothing else uses — every segment-scoped
        // funding-bucket lookup ('aged_care' everywhere else) silently missed forever.
        segment: planSegment,
        total_budget: 0,
      });
      toast.success("Care plan created!");
      const done = markDone(3);
      setStep(4);
      await saveProgress(4, done);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setLoading(false);
    }
  };

  const handlePricing = async () => {
    if (!tenant) return;
    setLoading(true);
    try {
      await mergeTenantSetting({ funding_model: fundingModel });
      toast.success("Pricing configured!");
      const done = markDone(4);
      setStep(5);
      await saveProgress(5, done);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setLoading(false);
    }
  };

  const handleAddWorker = async () => {
    if (!tenant) return;
    setLoading(true);
    try {
      const data = await insertMutation("employees", {
        tenant_id: tenant.id,
        full_name: workerName,
        email: workerEmail || null,
        phone: workerPhone || null,
        department: "Care",
        is_active: true,
      }, { select: "id", single: true }) as any;
      setCreatedWorkerId(data.id);
      toast.success("Worker added!");
      const done = markDone(5);
      setStep(6);
      await saveProgress(6, done);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setLoading(false);
    }
  };

  const handleAssignShift = async () => {
    if (!tenant || !createdClientId || !createdWorkerId) {
      const done = markDone(6);
      setStep(7);
      await saveProgress(7, done);
      return;
    }
    setLoading(true);
    try {
      const { error } = await dbUntyped.from("client_shifts").insert({
        tenant_id: tenant.id,
        client_id: createdClientId,
        employee_id: createdWorkerId,
        shift_date: shiftDate,
        // Audit fix: start_time/end_time are `time` columns; the old value interpolated the DATE
        // into them (`2026-08-07T09:00:00`), which Postgres rejects — this insert failed on
        // every run and the wizard's "Shift assigned!" step never actually created a shift.
        start_time: `${shiftStart}:00`,
        end_time: `${shiftEnd}:00`,
        status: "scheduled",
        // C17C: the shift's programme is the client's (the column's default is 'ndis'); a private plan stays 'ndis'
        segment: planSegment,
      });
      if (error) throw error;
      toast.success("Shift assigned!");
      const done = markDone(6);
      setStep(7);
      await saveProgress(7, done);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setLoading(false);
    }
  };

  const handleFinish = async () => {
    await mergeTenantSetting({ onboarding_completed: true });
    toast.success("Onboarding complete! Welcome to ProtectorCare.");
    onComplete();
  };

  const canSkip = step >= 2 && step <= 6;
  const handleSkip = async () => {
    const next = step + 1;
    setStep(next);
    await saveProgress(next, completedSteps);
  };

  const StepIcon = STEPS[step]?.icon || Building2;

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <Card className="w-full max-w-lg">
        <CardContent className="pt-8 pb-6 px-8">
          <div className="flex items-center justify-center mb-4">
            <div className="h-12 w-12 rounded-xl bg-primary flex items-center justify-center">
              <StepIcon className="h-6 w-6 text-primary-foreground" />
            </div>
          </div>

          <div className="text-center mb-4">
            <h2 className="text-xl font-bold">{STEPS[step].title}</h2>
            <p className="text-sm text-muted-foreground mt-1">{STEPS[step].description}</p>
          </div>

          {/* Progress */}
          <div className="flex items-center justify-center gap-1.5 mb-6">
            {STEPS.map((_, i) => (
              <div
                key={i}
                className={`h-2 rounded-full transition-all ${
                  i === step ? "w-6 bg-primary" : completedSteps.has(i) ? "w-2 bg-primary" : i < step ? "w-2 bg-primary/40" : "w-2 bg-muted"
                }`}
              />
            ))}
          </div>

          {errorState && (
            <Alert variant="destructive" className="mb-4">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>Setup issue</AlertTitle>
              <AlertDescription>
                <p className="mb-3">{errorState.message}</p>
                <div className="flex flex-wrap gap-2">
                  {errorState.canRetry && (
                    <Button size="sm" variant="outline" onClick={() => { setErrorState(null); handleCompanySetup(); }}>
                      Try again
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" asChild>
                    <a href="mailto:hello@prtcas.com.au?subject=Onboarding%20issue">Email support</a>
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          )}

          {/* Step 0 - Welcome */}
          {step === 0 && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground text-center">
                We'll guide you through setting up your care management workspace: company, clients, workers, pricing, and your first shift.
              </p>
              <Button className="w-full" onClick={() => { setStep(1); saveProgress(1, completedSteps); }}>
                Get Started <ArrowRight className="h-4 w-4 ml-2" />
              </Button>
            </div>
          )}

          {/* Step 1 - Company */}
          {step === 1 && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Company Name</Label>
                <Input value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="Care Services Pty Ltd" autoFocus />
              </div>
              <div className="space-y-2">
                <Label>Your Full Name</Label>
                <Input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Jane Smith" />
              </div>
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={() => setStep(0)}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
                <Button className="flex-1" onClick={handleCompanySetup} disabled={loading || companyName.length < 2 || fullName.length < 2}>
                  {loading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Check className="h-4 w-4 mr-2" />}Create Workspace
                </Button>
              </div>
            </div>
          )}

          {/* Step 2 - Add Client */}
          {step === 2 && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Client / Participant Name</Label>
                <Input value={clientName} onChange={(e) => setClientName(e.target.value)} placeholder="John Doe" autoFocus />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label>Email</Label>
                  <Input value={clientEmail} onChange={(e) => setClientEmail(e.target.value)} placeholder="john@example.com" />
                </div>
                <div className="space-y-2">
                  <Label>Phone</Label>
                  <Input value={clientPhone} onChange={(e) => setClientPhone(e.target.value)} placeholder="0400 000 000" />
                </div>
              </div>
              <NavigationButtons step={step} setStep={setStep} onNext={handleAddClient} loading={loading} disabled={clientName.length < 2} canSkip={canSkip} onSkip={handleSkip} />
            </div>
          )}

          {/* Step 3 - Care Plan */}
          {step === 3 && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Plan Type</Label>
                <Select value={planType} onValueChange={setPlanType}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {/* Values are the stored vocabulary ('hcp' normalises to aged_care in
                        segment-config); only the labels follow the live programme, which has
                        been Support at Home since 2025-11-01. */}
                    <SelectItem value="ndis">NDIS</SelectItem>
                    <SelectItem value="hcp">Aged Care ({terminologyFor("aged_care").program})</SelectItem>
                    <SelectItem value="private">Private</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {planType === "ndis" && (
                <div className="space-y-2">
                  <Label>{terminologyFor("ndis").identifier}</Label>
                  <Input value={ndisNumber} onChange={(e) => setNdisNumber(e.target.value)} placeholder="43XXXXXXXX" />
                </div>
              )}
              <NavigationButtons step={step} setStep={setStep} onNext={handleCarePlan} loading={loading} canSkip={canSkip} onSkip={handleSkip} />
            </div>
          )}

          {/* Step 4 - Pricing */}
          {step === 4 && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Primary Funding Model</Label>
                <Select value={fundingModel} onValueChange={setFundingModel}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ndis">NDIS (National Disability Insurance Scheme)</SelectItem>
                    <SelectItem value="hcp">Aged Care — {terminologyFor("aged_care").program}</SelectItem>
                    <SelectItem value="chsp">CHSP (Commonwealth Home Support)</SelectItem>
                    <SelectItem value="private">Private / Self-funded</SelectItem>
                    <SelectItem value="mixed">Mixed Funding</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <p className="text-xs text-muted-foreground">
                This determines your default pricing guides. You can configure per-client pricing later.
              </p>
              <NavigationButtons step={step} setStep={setStep} onNext={handlePricing} loading={loading} canSkip={canSkip} onSkip={handleSkip} />
            </div>
          )}

          {/* Step 5 - Add Worker */}
          {step === 5 && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Worker Full Name</Label>
                <Input value={workerName} onChange={(e) => setWorkerName(e.target.value)} placeholder="Sarah Johnson" autoFocus />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label>Email</Label>
                  <Input value={workerEmail} onChange={(e) => setWorkerEmail(e.target.value)} placeholder="sarah@example.com" />
                </div>
                <div className="space-y-2">
                  <Label>Phone</Label>
                  <Input value={workerPhone} onChange={(e) => setWorkerPhone(e.target.value)} placeholder="0400 000 000" />
                </div>
              </div>
              <NavigationButtons step={step} setStep={setStep} onNext={handleAddWorker} loading={loading} disabled={workerName.length < 2} canSkip={canSkip} onSkip={handleSkip} />
            </div>
          )}

          {/* Step 6 - Assign Shift */}
          {step === 6 && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Shift Date</Label>
                <Input type="date" value={shiftDate} onChange={(e) => setShiftDate(e.target.value)} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label>Start Time</Label>
                  <Input type="time" value={shiftStart} onChange={(e) => setShiftStart(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>End Time</Label>
                  <Input type="time" value={shiftEnd} onChange={(e) => setShiftEnd(e.target.value)} />
                </div>
              </div>
              {(!createdClientId || !createdWorkerId) && (
                <p className="text-xs text-warning-emphasis">You skipped adding a client or worker — this step will be skipped automatically.</p>
              )}
              <NavigationButtons step={step} setStep={setStep} onNext={handleAssignShift} loading={loading} canSkip={canSkip} onSkip={handleSkip} />
            </div>
          )}

          {/* Step 7 - Complete */}
          {step === 7 && (
            <div className="space-y-4 text-center">
              <div className="flex flex-wrap justify-center gap-1.5 mb-2">
                {STEPS.slice(1, 7).map((s, i) => (
                  <Badge key={i} variant={completedSteps.has(i + 1) ? "default" : "outline"} className="text-xs">
                    {completedSteps.has(i + 1) ? <Check className="h-3 w-3 mr-1" /> : null}
                    {s.title}
                  </Badge>
                ))}
              </div>
              <p className="text-sm text-muted-foreground">
                Your workspace is configured. You can always add more clients, workers, and shifts from the main application.
              </p>
              <Button className="w-full" onClick={handleFinish}>
                <Play className="h-4 w-4 mr-2" /> Enter ProtectorCare
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function NavigationButtons({
  step, setStep, onNext, loading, disabled, canSkip, onSkip,
}: {
  step: number; setStep: (s: number) => void; onNext: () => void;
  loading: boolean; disabled?: boolean; canSkip?: boolean; onSkip?: () => void;
}) {
  return (
    <div className="flex gap-2">
      <Button variant="outline" size="sm" onClick={() => setStep(step - 1)}>
        <ArrowLeft className="h-4 w-4 mr-1" />Back
      </Button>
      {canSkip && (
        <Button variant="ghost" size="sm" onClick={onSkip}>
          <SkipForward className="h-4 w-4 mr-1" />Skip
        </Button>
      )}
      <Button className="flex-1" onClick={onNext} disabled={loading || disabled}>
        {loading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <ArrowRight className="h-4 w-4 mr-2" />}
        Continue
      </Button>
    </div>
  );
}
