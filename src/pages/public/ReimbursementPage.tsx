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
import { CheckCircle2, AlertCircle, Paperclip, X, Receipt } from "lucide-react";

// Public reimbursement claim → form_type 'reimbursement' (multipart with the receipt/invoice).
// The submit-form fn stores the document in the private intake-uploads bucket and links it as the
// claim's evidence; the AI claim-check reads it, and once PRTCAS has trained the flow, clean claims
// auto-approve. No money moves here — it lands as a claim for review.
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export default function ReimbursementPage() {
  const [v, setV] = useState<Record<string, string>>({});
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [hp, setHp] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [errorCode, setErrorCode] = useState<string | undefined>();
  const fileRef = useRef<HTMLInputElement>(null);
  const idempotencyKey = useMemo(() => (crypto?.randomUUID ? crypto.randomUUID() : `reimb-${Date.now()}`), []);
  const set = (n: string, val: string) => setV((p) => ({ ...p, [n]: val }));

  const onFile = (f: File | null) => {
    setFileError(null);
    if (!f) { setFile(null); return; }
    if (!/\.(pdf|jpe?g|png|webp)$/i.test(f.name)) { setFile(null); setFileError("Attach a PDF or an image (JPG/PNG) of the receipt or invoice."); return; }
    if (f.size > MAX_UPLOAD_BYTES) { setFile(null); setFileError("That file is over 10MB — please attach a smaller copy."); return; }
    setFile(f);
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state === "sending") return;
    setState("sending"); setErrorCode(undefined);
    try {
      const payload = { formType: "reimbursement", fields: v, hp, idempotencyKey };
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
        <title>Submit a Reimbursement Claim — Protector &amp; Care</title>
        <meta name="description" content="Submit a reimbursement claim to Protector & Care. Attach your receipt or invoice; we verify and process your claim." />
        <link rel="canonical" href="https://prtcas.com.au/reimbursement" />
      </Helmet>
      <div className="mx-auto max-w-2xl px-4 py-14">
        <header className="max-w-xl">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Claims</p>
          <h1 className="mt-2 flex items-center gap-2 text-3xl font-bold tracking-tight sm:text-4xl"><Receipt className="h-8 w-8 text-primary" /> Submit a reimbursement</h1>
          <p className="mt-4 text-lg leading-relaxed text-foreground/80">Claim back an eligible expense. Attach the receipt or tax invoice — we read it, check it against your claim, and process it. No money moves until your claim is reviewed and approved.</p>
        </header>

        {state === "sent" ? (
          <div className="mt-10 rounded-lg border border-border bg-success/5 p-6" role="status" aria-live="polite">
            <div className="flex items-start gap-3"><CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-success" />
              <div><h2 className="text-lg font-semibold">Claim received</h2>
                <p className="mt-1 text-sm text-muted-foreground">Thank you. We'll verify your claim against the attached document and be in touch. You'll be notified once it's approved.</p>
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
              <div className="space-y-1.5"><Label htmlFor="participant_name">Participant</Label><Input id="participant_name" value={v.participant_name || ""} onChange={(e) => set("participant_name", e.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="supplier">Supplier / merchant</Label><Input id="supplier" placeholder="Who was paid" value={v.supplier || ""} onChange={(e) => set("supplier", e.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="amount">Amount (AUD)<span className="text-destructive">*</span></Label><Input id="amount" required inputMode="decimal" placeholder="0.00" value={v.amount || ""} onChange={(e) => set("amount", e.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="service_date">Date on receipt</Label><Input id="service_date" type="date" value={v.service_date || ""} onChange={(e) => set("service_date", e.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="receipt_number">Receipt / invoice no.</Label><Input id="receipt_number" value={v.receipt_number || ""} onChange={(e) => set("receipt_number", e.target.value)} /></div>
            </div>
            <div className="space-y-1.5"><Label htmlFor="description">What was it for?<span className="text-destructive">*</span></Label>
              <Textarea id="description" required rows={3} placeholder="Briefly describe the expense and how it relates to the participant's supports…" value={v.description || ""} onChange={(e) => set("description", e.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="claim_file">Receipt or tax invoice</Label>
              {file ? (
                <div className="flex items-center gap-2 rounded-md border border-border bg-secondary/40 px-3 py-2 text-sm">
                  <Paperclip className="h-4 w-4 shrink-0 text-muted-foreground" /><span className="truncate">{file.name}</span>
                  <button type="button" aria-label="Remove" className="ml-auto rounded p-1 text-muted-foreground hover:text-foreground" onClick={() => { onFile(null); if (fileRef.current) fileRef.current.value = ""; }}><X className="h-4 w-4" /></button>
                </div>
              ) : (
                <Input id="claim_file" ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/*" onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
              )}
              <p className="text-xs text-muted-foreground">PDF or image. We read it automatically to speed up your claim.</p>
              {fileError && <p role="alert" className="text-xs text-destructive">{fileError}</p>}
            </div>
            {state === "error" && (
              <p role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><span>{errorCode === "invalid_file" ? "That file type isn't accepted — attach a PDF or image." : submitErrorMessage(errorCode)}</span></p>
            )}
            <Button type="submit" size="lg" className="w-full" disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Submit claim"}</Button>
          </form>
        )}
      </div>
    </PublicLayout>
  );
}
