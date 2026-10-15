import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { submitErrorMessage } from "@/lib/submitForm";
import { attributedArticle } from "@/lib/public-sales";
import { ArrowLeft, CheckCircle2, AlertCircle, Paperclip, X } from "lucide-react";

// Full NDIS intake flow — parity with the live marketing site's /referrals/intakes page.
// Submits as form_type 'ndis_intake' (multipart when an NDIS plan file is attached; the
// submit-form edge fn stores the file in the private intake-uploads bucket).

const SERVICES = [
  "Personal Care & Daily Activities", "Community Participation", "Household Tasks & Home Help",
  "Transport Assistance", "Support Coordination", "Supported Independent Living (SIL)",
  "Short Term Accommodation (STA)", "Life Skills Development", "Group & Centre-Based Activities",
  "Home Modifications", "Other",
];

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const inputCls =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-card p-6">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

function Field({ id, label, required, help, children }: {
  id: string; label: string; required?: boolean; help?: string; children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        {label}{required && <span className="ml-0.5 text-destructive" aria-hidden="true">*</span>}
      </Label>
      {children}
      {help && <p className="text-xs text-muted-foreground">{help}</p>}
    </div>
  );
}

export default function IntakePage() {
  const [values, setValues] = useState<Record<string, string>>({
    completing_for: "Participant", requires_interpreter: "No", has_guardian: "No", consultation_type: "Phone",
  });
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [hp, setHp] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [errorCode, setErrorCode] = useState<string | undefined>();
  const fileRef = useRef<HTMLInputElement>(null);
  const idempotencyKey = useMemo(
    () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `ndis-intake-${Date.now()}`),
    [],
  );

  const set = (name: string, v: string) => setValues((prev) => ({ ...prev, [name]: v }));

  const onFileChange = (f: File | null) => {
    setFileError(null);
    if (!f) { setFile(null); return; }
    if (!/\.(pdf|docx?)$/i.test(f.name)) { setFile(null); setFileError("Only PDF, DOC or DOCX files are accepted."); return; }
    if (f.size > MAX_UPLOAD_BYTES) { setFile(null); setFileError("That file is over 10MB — please attach a smaller copy."); return; }
    setFile(f);
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state === "sending") return;
    setState("sending");
    setErrorCode(undefined);
    try {
      // sourceArticle: the Knowledge Hub article read before this intake (referral attribution).
      const payload = { formType: "ndis_intake", fields: values, hp, idempotencyKey, sourceArticle: attributedArticle() };
      let body: FormData | typeof payload;
      if (file) {
        const fd = new FormData();
        fd.append("payload", JSON.stringify(payload));
        fd.append("file", file);
        body = fd;
      } else {
        body = payload;
      }
      const { data, error } = await supabase.functions.invoke("submit-form", { body });
      if (error) {
        try {
          const ctx = (error as { context?: Response }).context;
          const j = ctx && typeof ctx.json === "function" ? await ctx.json() : null;
          setErrorCode(j?.error ? String(j.error) : "network");
        } catch { setErrorCode("network"); }
        setState("error");
        return;
      }
      if (data?.ok) setState("sent");
      else { setErrorCode(data?.error || "unknown"); setState("error"); }
    } catch {
      setErrorCode("network");
      setState("error");
    }
  };

  const serviceOptions = (includeEmpty: string) => (
    <>
      <option value="">{includeEmpty}</option>
      {SERVICES.map((s) => <option key={s} value={s}>{s}</option>)}
    </>
  );

  return (
    <PublicLayout>
      <Helmet>
        <title>NDIS Intake Form — Protector &amp; Care</title>
        <meta name="description" content="Complete the NDIS intake form to start your personalised support plan with Protector & Care." />
      </Helmet>

      <div className="mx-auto max-w-3xl px-4 py-14">
        <Link to="/refer" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back to refer a participant
        </Link>

        <header className="mt-4 max-w-2xl">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">NDIS registered provider</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">NDIS intake form</h1>
          <p className="mt-4 text-lg leading-relaxed text-foreground/80">
            Complete the intake form below and our team will contact you to begin your personalised support plan.
          </p>
        </header>

        {state === "sent" ? (
          <div className="mt-10 rounded-lg border border-border bg-success/5 p-6" role="status" aria-live="polite">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-success" aria-hidden="true" />
              <div>
                <h2 className="text-lg font-semibold">Intake received — thank you</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Our team will review your details and contact you to begin your support plan, usually within one business day.
                </p>
                <div className="mt-4 flex flex-wrap gap-3">
                  <Button asChild variant="outline" size="sm"><Link to="/">Back to home</Link></Button>
                  <Button asChild variant="ghost" size="sm"><Link to="/contact">Contact us</Link></Button>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="mt-10 space-y-6" noValidate>
            {/* Honeypot — hidden from users and assistive tech; bots fill it and get dropped. */}
            <div aria-hidden="true" className="hidden">
              <label>Company website<input tabIndex={-1} autoComplete="off" value={hp} onChange={(e) => setHp(e.target.value)} /></label>
            </div>

            <Section title="Who is completing this form?">
              <Field id="completing_for" label="I am completing this for">
                <select id="completing_for" className={inputCls} value={values.completing_for} onChange={(e) => set("completing_for", e.target.value)}>
                  {["Participant", "Family Member", "Support Coordinator", "Guardian", "Other"].map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </Field>
            </Section>

            <Section title="Participant details">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="first_name" label="First name" required>
                  <Input id="first_name" required autoComplete="given-name" value={values.first_name || ""} onChange={(e) => set("first_name", e.target.value)} />
                </Field>
                <Field id="last_name" label="Last name" required>
                  <Input id="last_name" required autoComplete="family-name" value={values.last_name || ""} onChange={(e) => set("last_name", e.target.value)} />
                </Field>
                <Field id="date_of_birth" label="Date of birth">
                  <Input id="date_of_birth" type="date" value={values.date_of_birth || ""} onChange={(e) => set("date_of_birth", e.target.value)} />
                </Field>
                <Field id="gender" label="Gender">
                  <select id="gender" className={inputCls} value={values.gender || ""} onChange={(e) => set("gender", e.target.value)}>
                    <option value="">Select…</option>
                    {["Male", "Female", "Non-binary", "Prefer not to say"].map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                </Field>
              </div>
              <Field id="home_address" label="Home address">
                <Input id="home_address" autoComplete="street-address" value={values.home_address || ""} onChange={(e) => set("home_address", e.target.value)} />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="phone" label="Phone number" required>
                  <Input id="phone" type="tel" required autoComplete="tel" value={values.phone || ""} onChange={(e) => set("phone", e.target.value)} />
                </Field>
                <Field id="email" label="Email address" required>
                  <Input id="email" type="email" required autoComplete="email" value={values.email || ""} onChange={(e) => set("email", e.target.value)} />
                </Field>
              </div>
              <Field id="ndis_number" label="NDIS number" help="If you have one — it starts with 43. You can leave this blank.">
                <Input id="ndis_number" inputMode="numeric" value={values.ndis_number || ""} onChange={(e) => set("ndis_number", e.target.value)} />
              </Field>
              <Field id="has_guardian" label="Does the participant have a legal guardian or nominee?">
                <select id="has_guardian" className={inputCls} value={values.has_guardian} onChange={(e) => set("has_guardian", e.target.value)}>
                  <option value="No">No</option><option value="Yes">Yes</option>
                </select>
              </Field>
            </Section>

            <Section title="Cultural details">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="country_of_birth" label="Country of birth">
                  <Input id="country_of_birth" value={values.country_of_birth || ""} onChange={(e) => set("country_of_birth", e.target.value)} />
                </Field>
                <Field id="requires_interpreter" label="Requires interpreter?">
                  <select id="requires_interpreter" className={inputCls} value={values.requires_interpreter} onChange={(e) => set("requires_interpreter", e.target.value)}>
                    <option value="No">No</option><option value="Yes">Yes</option>
                  </select>
                </Field>
              </div>
              <Field id="cultural_considerations" label="Cultural / religious considerations">
                <Textarea id="cultural_considerations" rows={3} value={values.cultural_considerations || ""} onChange={(e) => set("cultural_considerations", e.target.value)} />
              </Field>
              <Field id="atsi_status" label="Aboriginal or Torres Strait Islander?">
                <select id="atsi_status" className={inputCls} value={values.atsi_status || ""} onChange={(e) => set("atsi_status", e.target.value)}>
                  <option value="">Select…</option>
                  {["No", "Aboriginal", "Torres Strait Islander", "Both", "Prefer not to say"].map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </Field>
            </Section>

            <Section title="Services request">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="primary_service" label="Primary service required">
                  <select id="primary_service" className={inputCls} value={values.primary_service || ""} onChange={(e) => set("primary_service", e.target.value)}>
                    {serviceOptions("Select a service…")}
                  </select>
                </Field>
                <Field id="hours_per_week" label="Hours requested (per week)">
                  <Input id="hours_per_week" type="number" min="0" step="0.5" value={values.hours_per_week || ""} onChange={(e) => set("hours_per_week", e.target.value)} />
                </Field>
                <Field id="secondary_service" label="Secondary service">
                  <select id="secondary_service" className={inputCls} value={values.secondary_service || ""} onChange={(e) => set("secondary_service", e.target.value)}>
                    {serviceOptions("Optional")}
                  </select>
                </Field>
                <Field id="additional_service" label="Additional service">
                  <select id="additional_service" className={inputCls} value={values.additional_service || ""} onChange={(e) => set("additional_service", e.target.value)}>
                    {serviceOptions("Optional")}
                  </select>
                </Field>
              </div>
              <Field id="conditions" label="Relevant conditions / disability">
                <Textarea id="conditions" rows={3} value={values.conditions || ""} onChange={(e) => set("conditions", e.target.value)} />
              </Field>
              <Field id="appointment_info" label="Extra information for appointment">
                <Textarea id="appointment_info" rows={3} value={values.appointment_info || ""} onChange={(e) => set("appointment_info", e.target.value)} />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="special_assessments" label="Special assessments / therapies">
                  <Input id="special_assessments" value={values.special_assessments || ""} onChange={(e) => set("special_assessments", e.target.value)} />
                </Field>
                <Field id="practitioner_notes" label="Notes for practitioners">
                  <Input id="practitioner_notes" value={values.practitioner_notes || ""} onChange={(e) => set("practitioner_notes", e.target.value)} />
                </Field>
              </div>
            </Section>

            <Section title="Booking details">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="consultation_type" label="Preferred consultation type">
                  <select id="consultation_type" className={inputCls} value={values.consultation_type} onChange={(e) => set("consultation_type", e.target.value)}>
                    {["Phone", "In-person", "Video"].map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                </Field>
                <Field id="contact_person" label="Who should we contact?">
                  <Input id="contact_person" value={values.contact_person || ""} onChange={(e) => set("contact_person", e.target.value)} />
                </Field>
              </div>
              <Field id="reception_notes" label="Notes for reception">
                <Textarea id="reception_notes" rows={2} value={values.reception_notes || ""} onChange={(e) => set("reception_notes", e.target.value)} />
              </Field>
            </Section>

            <Section title="NDIS plan information">
              <Field id="plan_type" label="NDIS plan type">
                <select id="plan_type" className={inputCls} value={values.plan_type || ""} onChange={(e) => set("plan_type", e.target.value)}>
                  <option value="">Select…</option>
                  {["Self-managed", "Plan-managed", "NDIA-managed", "Not sure"].map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </Field>
              <Field id="plan_file" label="Upload NDIS plan (PDF or DOC)" help="Optional — PDF, DOC or DOCX only. Max 10MB.">
                {file ? (
                  <div className="flex items-center gap-2 rounded-md border border-border bg-secondary/40 px-3 py-2 text-sm">
                    <Paperclip className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="truncate">{file.name}</span>
                    <button
                      type="button"
                      aria-label="Remove attached file"
                      className="ml-auto rounded p-1 text-muted-foreground hover:text-foreground"
                      onClick={() => { onFileChange(null); if (fileRef.current) fileRef.current.value = ""; }}
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <Input
                    id="plan_file"
                    ref={fileRef}
                    type="file"
                    accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                    onChange={(e) => onFileChange(e.target.files?.[0] ?? null)}
                  />
                )}
                {fileError && <p role="alert" className="text-xs text-destructive">{fileError}</p>}
              </Field>
            </Section>

            {state === "error" && (
              <p role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{errorCode === "invalid_file" ? "That file type isn't accepted — please attach a PDF, DOC or DOCX." : errorCode === "file_too_large" ? "That file is over 10MB — please attach a smaller copy." : submitErrorMessage(errorCode)}</span>
              </p>
            )}

            <Button type="submit" size="lg" className="w-full" disabled={state === "sending"}>
              {state === "sending" ? "Sending…" : "Submit intake form"}
            </Button>
            <p className="text-xs text-muted-foreground">
              All information is handled in accordance with the Australian Privacy Principles and the Privacy Act 1988, and used solely to assess and provide services.
            </p>
          </form>
        )}
      </div>
    </PublicLayout>
  );
}
