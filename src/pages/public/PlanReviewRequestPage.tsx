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
import { CheckCircle2, AlertCircle, Paperclip, X, ClipboardList } from "lucide-react";

// Public plan-review / reassessment application → form_type 'plan_review' (multipart with supporting
// documents). submit-form stores the document in the private intake-uploads bucket and quarantines it
// until malware scanning clears it; it links to the participant (NDIS-number match, or the logged-in
// participant's own record) so it shows up under that individual for their provider to action.
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export default function PlanReviewRequestPage() {
  const [v, setV] = useState<Record<string, string>>({});
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [hp, setHp] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [errorCode, setErrorCode] = useState<string | undefined>();
  const fileRef = useRef<HTMLInputElement>(null);
  const idempotencyKey = useMemo(() => (crypto?.randomUUID ? crypto.randomUUID() : `plan-${Date.now()}`), []);
  const set = (n: string, val: string) => setV((p) => ({ ...p, [n]: val }));

  const onFile = (f: File | null) => {
    setFileError(null);
    if (!f) { setFile(null); return; }
    if (!/\.(pdf|docx?|jpe?g|png|webp)$/i.test(f.name)) { setFile(null); setFileError("Attach a PDF, Word document, or image."); return; }
    if (f.size > MAX_UPLOAD_BYTES) { setFile(null); setFileError("That file is over 10MB — please attach a smaller copy."); return; }
    setFile(f);
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state === "sending") return;
    setState("sending"); setErrorCode(undefined);
    try {
      const payload = { formType: "plan_review", fields: v, hp, idempotencyKey };
      let body: FormData | typeof payload = payload;
      if (file) { const fd = new FormData(); fd.append("payload", JSON.stringify(payload)); fd.append("file", file); body = fd; }
      const { data, error } = await supabase.functions.invoke("submit-form", { body });
      if (error) {
        try { const ctx = (error as { context?: Response }).context; const j = ctx?.json ? await ctx.json() : null; setErrorCode(j?.error ? String(j.error) : "network"); } catch { setErrorCode("network"); }
        setState("error"); return;
      }
      if (data?.ok) setState("sent"); else { setErrorCode(data?.error || "unknown"); setState("error"); }
    } catch { setErrorCode("network"); setState("error"); }
  };

  return (
    <PublicLayout>
      <Helmet>
        <title>Apply for a Plan Review / Reassessment — Protector &amp; Care</title>
        <meta name="description" content="Request an NDIS plan review or reassessment with Protector & Care. Tell us what's changed and attach any supporting reports or letters." />
        <link rel="canonical" href="https://prtcas.com.au/request-plan-review" />
      </Helmet>
      <div className="mx-auto max-w-2xl px-4 py-14">
        <header className="max-w-xl">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Plan review</p>
          <h1 className="mt-2 flex items-center gap-2 text-3xl font-bold tracking-tight sm:text-4xl"><ClipboardList className="h-8 w-8 text-primary" /> Apply for a plan review or reassessment</h1>
          <p className="mt-4 text-lg leading-relaxed text-foreground/80">Circumstances change. Tell us what's different and attach any supporting documents — reports, assessments, or a letter from a health professional. Your coordinator reviews it and helps prepare your reassessment.</p>
        </header>

        {state === "sent" ? (
          <div className="mt-10 rounded-lg border border-border bg-success/5 p-6" role="status" aria-live="polite">
            <div className="flex items-start gap-3"><CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-success" />
              <div><h2 className="text-lg font-semibold">Request received</h2>
                <p className="mt-1 text-sm text-muted-foreground">Thank you. Your reassessment request and any attachments have been received. We'll review them and be in touch about the next steps for your plan review.</p>
                <div className="mt-4"><Button asChild variant="outline" size="sm"><Link to="/">Back to home</Link></Button></div>
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="mt-10 rounded-lg border border-border bg-card p-6 space-y-4" noValidate>
            <div aria-hidden="true" className="hidden"><label>Company website<input tabIndex={-1} autoComplete="off" value={hp} onChange={(e) => setHp(e.target.value)} /></label></div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="name">Your name<span className="text-destructive">*</span></Label><Input id="name" required autoComplete="name" value={v.name || ""} onChange={(e) => set("name", e.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="email">Email</Label><Input id="email" type="email" autoComplete="email" value={v.email || ""} onChange={(e) => set("email", e.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="participant_name">Participant name</Label><Input id="participant_name" value={v.participant_name || ""} onChange={(e) => set("participant_name", e.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="ndis_number">NDIS number</Label><Input id="ndis_number" inputMode="numeric" placeholder="Helps us match your record" value={v.ndis_number || ""} onChange={(e) => set("ndis_number", e.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="plan_end_date">Current plan end date</Label><Input id="plan_end_date" type="date" value={v.plan_end_date || ""} onChange={(e) => set("plan_end_date", e.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="review_type">Type of review</Label><Input id="review_type" placeholder="e.g. change of circumstances, scheduled reassessment" value={v.review_type || ""} onChange={(e) => set("review_type", e.target.value)} /></div>
            </div>
            <div className="space-y-1.5"><Label htmlFor="description">What's changed / why do you need a review?<span className="text-destructive">*</span></Label>
              <Textarea id="description" required rows={4} placeholder="Describe the change in circumstances or support needs, and what you're hoping the reassessment will address…" value={v.description || ""} onChange={(e) => set("description", e.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="claim_file">Supporting document (optional)</Label>
              {file ? (
                <div className="flex items-center gap-2 rounded-md border border-border bg-secondary/40 px-3 py-2 text-sm">
                  <Paperclip className="h-4 w-4 shrink-0 text-muted-foreground" /><span className="truncate">{file.name}</span>
                  <button type="button" aria-label="Remove" className="ml-auto rounded p-1 text-muted-foreground hover:text-foreground" onClick={() => { onFile(null); if (fileRef.current) fileRef.current.value = ""; }}><X className="h-4 w-4" /></button>
                </div>
              ) : (
                <Input id="claim_file" ref={fileRef} type="file" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp,application/pdf,image/*" onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
              )}
              <p className="text-xs text-muted-foreground">Reports, assessments, or a professional's letter. Scanned for malware before your coordinator opens it.</p>
              {fileError && <p role="alert" className="text-xs text-destructive">{fileError}</p>}
            </div>
            {state === "error" && (
              <p role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><span>{submitErrorMessage(errorCode)}</span></p>
            )}
            <Button type="submit" size="lg" className="w-full" disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Submit reassessment request"}</Button>
          </form>
        )}
      </div>
    </PublicLayout>
  );
}
