import { useState, useRef, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { insertMutation, updateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { Upload, Plus, Trash2, X, Loader2, ArrowLeft, ArrowRight, FileSignature } from "lucide-react";
import { USIGN_DOC_TYPES, USIGN_FIELD_TYPES, USIGN_AUTH_METHODS, isWetInkOnly, renderPdfPages, type UsignFieldType } from "@/lib/usign";

interface Recipient { id?: string; name: string; email: string; routing_order: number; auth_method: string; }
interface FieldBox { key: string; recipientIdx: number; field_type: UsignFieldType; page: number; pos_x: number; pos_y: number; width: number; height: number; }

export default function EsignPrepare({ onDone }: { onDone: () => void }) {
  const { tenantId, user } = useAuth();
  const [step, setStep] = useState<"details" | "recipients" | "fields">("details");
  const [busy, setBusy] = useState(false);

  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [docType, setDocType] = useState<string>("");
  const [envelopeId, setEnvelopeId] = useState<string | null>(null);

  const [recipients, setRecipients] = useState<Recipient[]>([{ name: "", email: "", routing_order: 1, auth_method: "email" }]);

  const [pages, setPages] = useState<{ canvas: HTMLCanvasElement; width: number; height: number }[]>([]);
  const [fields, setFields] = useState<FieldBox[]>([]);
  const [activeRecipient, setActiveRecipient] = useState(0);
  const [activeType, setActiveType] = useState<UsignFieldType>("signature");
  const pageRefs = useRef<(HTMLDivElement | null)[]>([]);

  // Mount rendered PDF canvases into their page containers.
  useEffect(() => {
    pages.forEach((p, i) => {
      const container = pageRefs.current[i];
      if (container && !container.querySelector("canvas")) {
        p.canvas.className = "block w-full h-auto";
        container.appendChild(p.canvas);
      }
    });
  }, [pages, step]);

  // Step 1 → create the envelope + upload the PDF.
  const startEnvelope = async () => {
    if (!file || !title.trim() || !docType) { toast.error("Add a PDF, a title and a document type"); return; }
    if (isWetInkOnly(docType)) { toast.error("That document type must be wet-ink signed and can't be sent electronically."); return; }
    if (file.type !== "application/pdf") { toast.error("Please upload a PDF"); return; }
    if (!tenantId) return;
    setBusy(true);
    try {
      const env = await insertMutation<any>("usign_envelopes", {
        tenant_id: tenantId, created_by: user?.id ?? null, title: title.trim(), doc_type: docType, status: "draft",
      }, { select: "id", single: true });
      const id = env?.id as string;
      const path = `${tenantId}/usign/${id}/source.pdf`;
      const { error: upErr } = await supabase.storage.from("files").upload(path, file, { upsert: true });
      if (upErr) throw upErr;
      await updateMutation("usign_envelopes", id, { source_document_path: path });
      await dbUntyped.from("usign_audit_events").insert({ envelope_id: id, tenant_id: tenantId, event_type: "created", actor: user?.id ?? null, detail: { title, doc_type: docType } });
      setEnvelopeId(id);
      // Render the PDF for field placement.
      setPages(await renderPdfPages(await file.arrayBuffer()));
      setStep("recipients");
    } catch (e: any) {
      toast.error(e.message || "Could not start envelope");
    } finally {
      setBusy(false);
    }
  };

  const saveRecipients = async () => {
    const valid = recipients.filter((r) => r.name.trim() && r.email.trim());
    if (valid.length === 0) { toast.error("Add at least one signer"); return; }
    if (!tenantId || !envelopeId) return;
    setBusy(true);
    try {
      const { data, error } = await dbUntyped.from("usign_recipients").insert(
        valid.map((r, i) => ({
          envelope_id: envelopeId, tenant_id: tenantId, name: r.name.trim(), email: r.email.trim().toLowerCase(),
          routing_order: r.routing_order || i + 1, auth_method: r.auth_method, status: "pending",
        })),
      ).select("id, routing_order, email");
      if (error) throw error;
      // map back the created ids by order
      const ordered = (data ?? []).sort((a: any, b: any) => a.routing_order - b.routing_order);
      setRecipients(ordered.map((d: any, i: number) => ({ ...valid[i], id: d.id })));
      setStep("fields");
    } catch (e: any) {
      toast.error(e.message || "Could not save signers");
    } finally {
      setBusy(false);
    }
  };

  const placeField = (pageIdx: number, e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const def = USIGN_FIELD_TYPES.find((f) => f.value === activeType)!;
    const nx = Math.min(Math.max((e.clientX - rect.left) / rect.width - def.w / 2, 0), 1 - def.w);
    const ny = Math.min(Math.max((e.clientY - rect.top) / rect.height - def.h / 2, 0), 1 - def.h);
    setFields((prev) => [...prev, { key: `${Date.now()}-${Math.round(nx * 1000)}`, recipientIdx: activeRecipient, field_type: activeType, page: pageIdx + 1, pos_x: nx, pos_y: ny, width: def.w, height: def.h }]);
  };

  const saveFields = async () => {
    if (!tenantId || !envelopeId) return;
    if (fields.length === 0) { toast.error("Place at least one field"); return; }
    setBusy(true);
    try {
      const rows = fields.map((f) => ({
        envelope_id: envelopeId, tenant_id: tenantId, recipient_id: recipients[f.recipientIdx]?.id,
        field_type: f.field_type, page: f.page, pos_x: f.pos_x, pos_y: f.pos_y, width: f.width, height: f.height, required: true,
      })).filter((r) => r.recipient_id);
      const { error } = await dbUntyped.from("usign_fields").insert(rows);
      if (error) throw error;
      toast.success("Envelope prepared (draft) — sending is the next phase");
      onDone();
    } catch (e: any) {
      toast.error(e.message || "Could not save fields");
    } finally {
      setBusy(false);
    }
  };

  // Recipient coding is FUNCTIONAL colour (who signs where), not brand
  // theming — five fixed, visually distinct hues. The theme's mono-accent
  // tokens are three near-identical reds and would make signers 3/4/5
  // indistinguishable on the document overlay.
  const recipientColor = (i: number) =>
    ["bg-[#2563eb]", "bg-[#059669]", "bg-[#d97706]", "bg-[#7c3aed]", "bg-[#db2777]"][i % 5];
  // Overlay variant: translucent fill + solid border so the underlying PDF
  // text stays readable. (`bg-opacity-*` is a no-op on token/arbitrary
  // colours — the alpha must live in the colour value itself.)
  const recipientOverlay = (i: number) =>
    ["bg-[#2563eb]/25 border-[#2563eb]", "bg-[#059669]/25 border-[#059669]", "bg-[#d97706]/25 border-[#d97706]",
     "bg-[#7c3aed]/25 border-[#7c3aed]", "bg-[#db2777]/25 border-[#db2777]"][i % 5];

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onDone}><ArrowLeft className="h-4 w-4 mr-1" /> Back</Button>
        <h2 className="text-lg font-semibold flex items-center gap-2"><FileSignature className="h-5 w-5 text-primary" /> Prepare document</h2>
        <div className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
          {["details", "recipients", "fields"].map((s, i) => (
            <span key={s} className={`px-2 py-1 rounded ${step === s ? "bg-primary text-primary-foreground" : "bg-muted"}`}>{i + 1}. {s}</span>
          ))}
        </div>
      </div>

      {/* STEP 1 — details */}
      {step === "details" && (
        <Card><CardContent className="pt-4 space-y-4 max-w-lg">
          <div><Label>Document title *</Label><Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. NDIS Service Agreement — J. Smith" /></div>
          <div><Label>Document type *</Label>
            <Select value={docType} onValueChange={setDocType}>
              <SelectTrigger><SelectValue placeholder="Select type" /></SelectTrigger>
              <SelectContent>{USIGN_DOC_TYPES.map((d) => <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>)}</SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground mt-1">Wills, statutory declarations and other wet-ink documents can't be signed here.</p>
          </div>
          <div><Label>PDF *</Label>
            <label className="mt-1 flex items-center gap-2 border rounded-md px-3 py-2 cursor-pointer hover:bg-muted/50">
              <Upload className="h-4 w-4 text-muted-foreground" />
              <span className="text-sm truncate">{file ? file.name : "Choose a PDF"}</span>
              <input type="file" accept="application/pdf" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </label>
          </div>
          <Button onClick={startEnvelope} disabled={busy}>{busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <ArrowRight className="h-4 w-4 mr-1" />} Continue</Button>
        </CardContent></Card>
      )}

      {/* STEP 2 — recipients */}
      {step === "recipients" && (
        <Card><CardContent className="pt-4 space-y-3 max-w-2xl">
          <p className="text-sm text-muted-foreground">Signers complete in the routing order shown (1 signs first, then 2, …).</p>
          {recipients.map((r, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2 border rounded-md p-2">
              <span className={`h-6 w-6 rounded-full ${recipientColor(i)} text-white text-xs flex items-center justify-center shrink-0`}>{i + 1}</span>
              <div className="flex-1 min-w-[8rem]"><Label className="text-xs">Name</Label><Input className="h-8" value={r.name} onChange={(e) => setRecipients((p) => p.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} /></div>
              <div className="flex-1 min-w-[10rem]"><Label className="text-xs">Email</Label><Input className="h-8" type="email" value={r.email} onChange={(e) => setRecipients((p) => p.map((x, j) => j === i ? { ...x, email: e.target.value } : x))} /></div>
              <div className="w-44"><Label className="text-xs">Auth</Label>
                <Select value={r.auth_method} onValueChange={(v) => setRecipients((p) => p.map((x, j) => j === i ? { ...x, auth_method: v } : x))}>
                  <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>{USIGN_AUTH_METHODS.map((a) => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              {recipients.length > 1 && <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => setRecipients((p) => p.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>}
            </div>
          ))}
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setRecipients((p) => [...p, { name: "", email: "", routing_order: p.length + 1, auth_method: "email" }])}><Plus className="h-4 w-4 mr-1" /> Add signer</Button>
            <Button size="sm" onClick={saveRecipients} disabled={busy}>{busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <ArrowRight className="h-4 w-4 mr-1" />} Continue</Button>
          </div>
        </CardContent></Card>
      )}

      {/* STEP 3 — place fields */}
      {step === "fields" && (
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
          <Card className="lg:col-span-1 h-fit lg:sticky lg:top-4"><CardContent className="pt-4 space-y-3">
            <div><Label className="text-xs">Signer</Label>
              <Select value={String(activeRecipient)} onValueChange={(v) => setActiveRecipient(Number(v))}>
                <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                <SelectContent>{recipients.map((r, i) => <SelectItem key={i} value={String(i)}>{i + 1}. {r.name || r.email}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Field</Label>
              <div className="flex flex-wrap gap-1 mt-1">
                {USIGN_FIELD_TYPES.map((f) => (
                  <Badge key={f.value} variant={activeType === f.value ? "default" : "outline"} className="cursor-pointer" onClick={() => setActiveType(f.value)}>{f.label}</Badge>
                ))}
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Click on the document to place a {activeType} for signer {activeRecipient + 1}.</p>
            <p className="text-xs text-muted-foreground">{fields.length} field(s) placed.</p>
            <Button className="w-full" onClick={saveFields} disabled={busy}>{busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : null} Save draft</Button>
          </CardContent></Card>

          <div className="lg:col-span-3 space-y-4 max-h-[80vh] overflow-auto">
            {pages.map((p, i) => (
              <div key={i} className="relative border shadow-sm mx-auto" style={{ maxWidth: p.width }}>
                <div ref={(el) => { pageRefs.current[i] = el; }} />
                <div className="absolute inset-0 cursor-crosshair" onClick={(e) => placeField(i, e)}>
                  {fields.filter((f) => f.page === i + 1).map((f) => (
                    <div key={f.key}
                      className={`absolute ${recipientOverlay(f.recipientIdx)} border-2 rounded-sm flex items-center justify-center group`}
                      style={{ left: `${f.pos_x * 100}%`, top: `${f.pos_y * 100}%`, width: `${f.width * 100}%`, height: `${f.height * 100}%` }}
                      onClick={(e) => e.stopPropagation()}>
                      <span className="text-[10px] font-medium truncate px-1">{f.field_type}</span>
                      <button className="absolute -top-2 -right-2 h-4 w-4 bg-destructive text-white rounded-full text-[10px] opacity-0 group-hover:opacity-100" onClick={() => setFields((prev) => prev.filter((x) => x.key !== f.key))}><X className="h-3 w-3" /></button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
