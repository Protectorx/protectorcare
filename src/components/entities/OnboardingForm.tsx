import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Loader2, Building2, Landmark, FileCheck2, Upload, CheckCircle2, AlertTriangle, Clock } from "lucide-react";
import { toast } from "sonner";
import { describeAbnProblem, normalizeAbn } from "@/lib/abn";
import { errorId, fieldA11y } from "@/lib/form-feedback";
import { SUBCONTRACTOR_RULE_TEXT, SUBCONTRACTOR_RULE_TITLE } from "@/lib/subcontractor-eligibility";

export type Requirement = { doc_type: string; label: string; is_required: boolean; has_expiry: boolean; sort_order: number };
export type Doc = { id: string; doc_type: string; file_path: string | null; reference_no: string | null; issued_at: string | null; expires_at: string | null; status: string };
type Entity = {
  id: string; entity_type: string; legal_name: string | null; trading_name: string | null; abn: string | null;
  contact_email: string | null; ndis_registration_id: string | null; registered_address: string | null;
  bank_account_name: string | null; bank_bsb: string | null; bank_account_number: string | null;
  onboarding_status: string; review_notes: string | null;
};
export type Onboarding = { entity: Entity; requirements: Requirement[]; documents: Doc[] };

const STATUS_LABEL: Record<string, string> = {
  invited: "Not started", onboarding: "In progress", submitted: "Submitted — under review",
  changes_requested: "Changes requested", active: "Approved", rejected: "Rejected", suspended: "Suspended",
};
const BANK = ["bank_account_name", "bank_bsb", "bank_account_number"] as const;

/** Entity-side onboarding: business + bank details and the compliance document pack. Fills the entity
 *  via update_my_onboarding, uploads docs to the private subcontractor-docs bucket, and shows live
 *  completeness — the server gate auto-flips the entity to "submitted" once everything is present. */
export default function OnboardingForm({ onboarding }: { onboarding: Onboarding }) {
  const qc = useQueryClient();
  const e = onboarding.entity;
  const isProvider = e.entity_type === "provider";
  const readOnly = ["active", "suspended", "rejected"].includes(e.onboarding_status);

  const [f, setF] = useState({
    legal_name: e.legal_name ?? "", trading_name: e.trading_name ?? "", abn: e.abn ?? "",
    contact_email: e.contact_email ?? "", ndis_registration_id: e.ndis_registration_id ?? "",
    registered_address: e.registered_address ?? "", bank_account_name: e.bank_account_name ?? "",
    bank_bsb: e.bank_bsb ?? "", bank_account_number: e.bank_account_number ?? "",
  });

  const refetch = () => qc.invalidateQueries({ queryKey: ["my_onboarding"] });

  // The ABN is the only cheap offline proof that this business exists, and this entity is heading
  // for a remittance bank account. "Eleven digits" accepts 12345678901, so the ATO modulus-89 check
  // runs here, in update_my_onboarding's edge-function sibling, and as a CHECK constraint on
  // business_entities. Catching it here means an inline message rather than a constraint violation
  // surfacing as a raw Postgres error in a toast.
  //
  // `required: false` on purpose. A missing ABN is an INCOMPLETE onboarding (fieldsComplete below
  // still demands one, so the progress bar and the server's submit gate both hold out for it) but it
  // must not block saving the half of the form the registrant has filled in. Only an ABN that is
  // present and wrong stops a save, because that is the only one the database will reject.
  const abnProblem = describeAbnProblem(f.abn, { required: false });

  const saveDetails = useMutation({
    mutationFn: async () => {
      if (abnProblem) throw new Error(abnProblem);
      // Store the digits, not the spaces and hyphens people paste.
      const { error } = await dbRpc("update_my_onboarding", { _entity_id: e.id, _fields: { ...f, abn: normalizeAbn(f.abn) } });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { toast.success("Details saved"); refetch(); },
    onError: (err: Error) => toast.error(err.message),
  });

  // completeness
  const docByType = useMemo(() => Object.fromEntries(onboarding.documents.map((d) => [d.doc_type, d])), [onboarding.documents]);
  const today = new Date().toISOString().slice(0, 10);
  const docComplete = (r: Requirement) => { const d = docByType[r.doc_type]; return !!d?.file_path && (!d.expires_at || d.expires_at >= today); };
  // `f.abn && !abnProblem` rather than `f.abn`: an ABN that fails the checksum is not a completed
  // item, and the progress bar must not claim it is when the server will refuse the row.
  const fieldsComplete = f.legal_name && f.abn && !abnProblem && f.registered_address && f.contact_email && f.bank_account_name && f.bank_bsb && f.bank_account_number;
  const requiredReqs = onboarding.requirements.filter((r) => r.is_required);
  const doneReqs = requiredReqs.filter(docComplete).length;
  const totalItems = requiredReqs.length + 1; // +1 for the details block
  const doneItems = doneReqs + (fieldsComplete ? 1 : 0);
  const pct = Math.round((doneItems / totalItems) * 100);

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h2 className="text-xl font-bold">{e.trading_name || e.legal_name || "Your business"}</h2>
          <Badge variant={e.onboarding_status === "submitted" ? "default" : "secondary"}>{STATUS_LABEL[e.onboarding_status] || e.onboarding_status}</Badge>
        </div>
        <p className="text-sm text-muted-foreground mt-1">Complete your business details and compliance documents. Once everything's in, it's submitted to Protector & Care for review automatically.</p>
        <div className="mt-3"><Progress value={pct} className="h-2" /><p className="text-[11px] text-muted-foreground mt-1">{doneItems} of {totalItems} required items complete</p></div>
      </div>

      {isProvider && (
        <div className="rounded-md border border-warning/40 bg-warning/5 p-3 text-sm" data-testid="subcontractor-rule">
          <p className="font-medium">{SUBCONTRACTOR_RULE_TITLE}</p>
          <p className="text-muted-foreground">{SUBCONTRACTOR_RULE_TEXT}</p>
        </div>
      )}

      {e.onboarding_status === "submitted" && (
        <div className="rounded-md border border-success/15 bg-success/15 p-3 text-sm flex items-start gap-2"><CheckCircle2 className="h-4 w-4 text-success mt-0.5 shrink-0" /><p>Submitted — Protector & Care is reviewing your application. You can still update information here until it's approved.</p></div>
      )}
      {e.onboarding_status === "changes_requested" && e.review_notes && (
        <div className="rounded-md border border-warning/15 bg-warning/15 p-3 text-sm flex items-start gap-2"><AlertTriangle className="h-4 w-4 text-warning-emphasis mt-0.5 shrink-0" /><div><p className="font-medium">Changes requested</p><p className="text-muted-foreground">{e.review_notes}</p></div></div>
      )}

      {/* Business + bank details */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><Building2 className="h-4 w-4" /> Business &amp; bank details {fieldsComplete && <CheckCircle2 className="h-4 w-4 text-success" />}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Legal name *" v={f.legal_name} on={(x) => setF((s) => ({ ...s, legal_name: x }))} ro={readOnly} />
            <Field label="Trading name" v={f.trading_name} on={(x) => setF((s) => ({ ...s, trading_name: x }))} ro={readOnly} />
            <Field label="ABN *" v={f.abn} on={(x) => setF((s) => ({ ...s, abn: x }))} ro={readOnly} id="onboarding-abn" err={abnProblem} placeholder="51 824 753 556" />
            <Field label="Contact email *" v={f.contact_email} on={(x) => setF((s) => ({ ...s, contact_email: x }))} ro={readOnly} />
            {/* BR-1: a care-provider subcontractor is never registered, so providers get no registration field.
                PM / SC firms keep theirs (own portal, own registration). */}
            {!isProvider && <Field label="NDIS registration ID" v={f.ndis_registration_id} on={(x) => setF((s) => ({ ...s, ndis_registration_id: x }))} ro={readOnly} />}
            <Field label="Registered address *" v={f.registered_address} on={(x) => setF((s) => ({ ...s, registered_address: x }))} ro={readOnly} />
          </div>
          <div className="pt-1"><p className="text-xs font-medium flex items-center gap-1 text-muted-foreground mb-2"><Landmark className="h-3.5 w-3.5" /> Bank account (for remittance)</p>
            <div className="grid sm:grid-cols-3 gap-3">
              <Field label="Account name *" v={f.bank_account_name} on={(x) => setF((s) => ({ ...s, bank_account_name: x }))} ro={readOnly} />
              <Field label="BSB *" v={f.bank_bsb} on={(x) => setF((s) => ({ ...s, bank_bsb: x }))} ro={readOnly} />
              <Field label="Account number *" v={f.bank_account_number} on={(x) => setF((s) => ({ ...s, bank_account_number: x }))} ro={readOnly} />
            </div>
          </div>
          {!readOnly && <Button size="sm" onClick={() => saveDetails.mutate()} disabled={saveDetails.isPending || !!abnProblem}>{saveDetails.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Save details</Button>}
        </CardContent>
      </Card>

      {/* Documents */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><FileCheck2 className="h-4 w-4" /> Compliance documents</CardTitle></CardHeader>
        <CardContent className="p-0 divide-y">
          {onboarding.requirements.map((r) => (
            <DocRow key={r.doc_type} entityId={e.id} req={r} doc={docByType[r.doc_type]} readOnly={readOnly} onDone={refetch} />
          ))}
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground">Documents are stored privately and shared only with Protector & Care for verification. The subcontractor agreement can be signed electronically; the statutory declaration must be witnessed by a third party and uploaded as a signed copy.</p>
    </div>
  );
}

/** `err` renders an inline message under the field and wires aria-invalid / aria-describedby to it,
 *  so the failure is announced rather than only coloured. */
function Field({ label, v, on, ro, id, err, placeholder }: {
  label: string; v: string; on: (x: string) => void; ro: boolean;
  id?: string; err?: string | null; placeholder?: string;
}) {
  const fieldId = id ?? label.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
  return (
    <div className="space-y-1">
      <Label className="text-xs" htmlFor={fieldId}>{label}</Label>
      <Input
        value={v}
        disabled={ro}
        placeholder={placeholder}
        onChange={(ev) => on(ev.target.value)}
        {...fieldA11y(err ? { [fieldId]: err } : null, fieldId, fieldId)}
      />
      {err && <p id={errorId(fieldId)} className="text-xs text-destructive">{err}</p>}
    </div>
  );
}

export function DocRow({ entityId, req, doc, readOnly, onDone }: { entityId: string; req: Requirement; doc?: Doc; readOnly: boolean; onDone: () => void }) {
  const [ref, setRef] = useState(doc?.reference_no ?? "");
  const [issued, setIssued] = useState(doc?.issued_at ?? "");
  const [expires, setExpires] = useState(doc?.expires_at ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setRef(doc?.reference_no ?? ""); setIssued(doc?.issued_at ?? ""); setExpires(doc?.expires_at ?? ""); }, [doc?.id]);

  const today = new Date().toISOString().slice(0, 10);
  const expired = doc?.expires_at && doc.expires_at < today;
  const have = !!doc?.file_path && !expired;

  const save = async () => {
    setBusy(true);
    try {
      let path = doc?.file_path ?? null;
      if (file) {
        const ext = file.name.split(".").pop() || "pdf";
        path = `${entityId}/${req.doc_type}-${Date.now()}.${ext}`;
        // Always a new path, never an overwrite: members cannot replace a stored file (a verified document's file must
        // stay what PRTCAS checked); a new file on the row sends it back to PRTCAS as pending.
        const { error: upErr } = await supabase.storage.from("subcontractor-docs").upload(path, file, { upsert: false });
        if (upErr) throw new Error(upErr.message);
      }
      // A new file always lives in subcontractor-docs, so name that bucket with it: the e-signed agreement row names
      // 'files', and the server refuses a member's file outside subcontractor-docs/<entity>/. Without a new file the
      // row keeps its bucket and path.
      const row = {
        reference_no: ref || null, issued_at: issued || null, expires_at: expires || null, file_path: path, status: "pending", uploaded_at: new Date().toISOString(),
        ...(file ? { storage_bucket: "subcontractor-docs" } : {}),
      };
      const { error } = doc?.id
        ? await dbUntyped.from("business_entity_documents").update(row).eq("id", doc.id)
        : await dbUntyped.from("business_entity_documents").insert({ entity_id: entityId, doc_type: req.doc_type, ...row });
      if (error) throw new Error(error.message);
      toast.success(`${req.label} saved`);
      setFile(null);
      onDone();
    } catch (err) { toast.error((err as Error).message); } finally { setBusy(false); }
  };

  const esign = async () => {
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke("start-agreement-esign", { body: { entity_id: entityId } });
      if (error || (data as { error?: string })?.error) throw new Error((data as { error?: string })?.error || error?.message || "Could not start e-sign");
      const token = (data as { token?: string })?.token;
      if (!token) throw new Error("No signing session returned");
      window.open(`${window.location.origin}/sign/${token}`, "_blank", "noopener");
      toast.success("Opening the agreement to sign — complete it in the new tab, then refresh.");
    } catch (err) { toast.error((err as Error).message); } finally { setBusy(false); }
  };
  const isAgreement = req.doc_type === "subcontractor_agreement";

  return (
    <div className="px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {have ? <CheckCircle2 className="h-4 w-4 text-success shrink-0" /> : req.is_required ? <span className="h-2 w-2 rounded-full bg-warning shrink-0" /> : <span className="h-2 w-2 rounded-full bg-muted-foreground/40 shrink-0" />}
          <span className="text-sm font-medium truncate">{req.label}</span>
          {!req.is_required && <Badge variant="outline" className="text-[10px]">optional</Badge>}
          {doc?.status === "verified" && <Badge className="text-[10px] bg-success/15 text-success">verified</Badge>}
          {doc?.status === "rejected" && <Badge className="text-[10px] bg-destructive/10 text-destructive">rejected</Badge>}
          {expired && <Badge className="text-[10px] bg-destructive/10 text-destructive"><Clock className="h-3 w-3 mr-0.5" />expired</Badge>}
        </div>
      </div>
      {!readOnly && (
        <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_auto] items-end">
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="space-y-1"><Label className="text-[10px] uppercase tracking-wide text-muted-foreground">Reference #</Label><Input className="h-8 text-sm" value={ref} onChange={(ev) => setRef(ev.target.value)} /></div>
            <div className="space-y-1"><Label className="text-[10px] uppercase tracking-wide text-muted-foreground">Issued</Label><Input type="date" className="h-8 text-sm" value={issued} onChange={(ev) => setIssued(ev.target.value)} /></div>
            {req.has_expiry && <div className="space-y-1"><Label className="text-[10px] uppercase tracking-wide text-muted-foreground">Expires</Label><Input type="date" className="h-8 text-sm" value={expires} onChange={(ev) => setExpires(ev.target.value)} /></div>}
          </div>
          <div className="flex items-center gap-2">
            {isAgreement && <Button size="sm" variant="outline" className="h-8 text-xs" onClick={esign} disabled={busy}>{busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />} E-sign</Button>}
            <label className="inline-flex items-center gap-1 text-xs text-primary cursor-pointer"><Upload className="h-3.5 w-3.5" /> {file ? file.name.slice(0, 18) : (doc?.file_path ? "Replace" : "Upload")}
              <input type="file" className="hidden" accept=".pdf,.png,.jpg,.jpeg,.webp" onChange={(ev) => setFile(ev.target.files?.[0] ?? null)} /></label>
            <Button size="sm" className="h-8 text-xs" onClick={save} disabled={busy || (!file && !doc?.id)}>{busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />} Save</Button>
          </div>
        </div>
      )}
      {readOnly && doc?.file_path && <p className="text-[11px] text-muted-foreground mt-1">Provided{doc.expires_at ? ` · expires ${doc.expires_at}` : ""}</p>}
    </div>
  );
}
