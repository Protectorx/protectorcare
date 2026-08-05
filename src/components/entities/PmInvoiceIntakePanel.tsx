import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Upload, FileText, Sparkles, AlertTriangle, Download } from "lucide-react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";

/**
 * Receiving provider invoices — the front half of plan management.
 *
 * The review queue next to this panel has existed for a while, but nothing could reach it: the only
 * invoices in the system were ones we raised for our own shifts. A plan manager's actual inbox is
 * PDFs from other providers, and there was no way to get one in. This is that way in.
 *
 * The flow is deliberately: upload → read → CONFIRM → convert. Extraction is a typing aid, never an
 * authority. A person checks every figure before the invoice becomes payable, because the next step
 * after this panel is money leaving a participant's plan.
 */

type IntakeRow = {
  id: string;
  status: string;
  source: string;
  created_at: string;
  file_path: string | null;
  file_mime: string | null;
  extraction_status: string;
  extraction_error: string | null;
  provider_name: string | null;
  provider_abn: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  due_date: string | null;
  total: number | string | null;
  tax_amount: number | string | null;
  support_item_number: string | null;
  participant_id: string | null;
  participant_name: string | null;
  invoice_id: string | null;
  rejected_reason: string | null;
  scan_status: string | null;
};

type ParticipantOption = { participant_id: string; participant_name: string | null; service_kind: string };

const num = (v: number | string | null | undefined) => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const money = (v: number | string | null | undefined) => {
  const n = num(v);
  return n == null ? "—" : n.toLocaleString(undefined, { style: "currency", currency: "AUD" });
};

const STATUS_STYLE: Record<string, string> = {
  received: "bg-blue-500/10 text-blue-600 border-blue-500/30",
  extracted: "bg-violet-500/10 text-violet-600 border-violet-500/30",
  needs_info: "bg-amber-500/10 text-amber-600 border-amber-500/30",
  converted: "bg-emerald-500/10 text-emerald-600 border-emerald-500/30",
  rejected: "bg-muted text-muted-foreground",
};
const STATUS_LABEL: Record<string, string> = {
  received: "Received",
  extracted: "Read, needs checking",
  needs_info: "Needs information",
  converted: "Entered",
  rejected: "Rejected",
};

type ConfirmForm = {
  participant_id: string;
  provider_name: string;
  provider_abn: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  total: string;
  tax_amount: string;
  support_item_number: string;
};

export default function PmInvoiceIntakePanel({ entityId }: { entityId: string }) {
  const qc = useQueryClient();
  const [uploading, setUploading] = useState(false);
  const [confirmRow, setConfirmRow] = useState<IntakeRow | null>(null);
  const [form, setForm] = useState<ConfirmForm | null>(null);
  const [rejectRow, setRejectRow] = useState<IntakeRow | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [extractingId, setExtractingId] = useState<string | null>(null);
  const [readerIssues, setReaderIssues] = useState<string[]>([]);

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["pm_intake_queue", entityId],
    queryFn: async () => {
      const { data, error } = await dbRpc<IntakeRow[]>("get_pm_intake_queue", { _entity_id: entityId });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: !!entityId,
  });

  // Only plan-managed participants can have an invoice entered against them, so the picker is
  // restricted to the ones who have actually engaged this entity for plan management. The RPC
  // enforces the same rule server-side; this just avoids offering a choice that will be refused.
  const { data: participants = [] } = useQuery({
    queryKey: ["entity_participants"],
    queryFn: async () => {
      const { data, error } = await dbRpc<ParticipantOption[]>("get_entity_participants");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const pmParticipants = participants.filter((p) => p.service_kind === "pm");

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const { data: intakeId, error } = await dbRpc<string>("create_pm_invoice_intake", {
        _entity_id: entityId,
        _source: "upload",
        _file_path: null,
        _file_mime: file.type || null,
        _file_size_bytes: file.size,
      });
      if (error) throw new Error(error.message);
      if (!intakeId) throw new Error("Could not create the intake record");

      // Path convention the storage policy keys on: {entity_id}/{intake_id}/{filename}.
      const safeName = file.name.replace(/[^\w.-]+/g, "_");
      const path = `${entityId}/${intakeId}/${safeName}`;
      const { error: upErr } = await supabase.storage.from("pm-invoices").upload(path, file, { upsert: true });
      if (upErr) throw new Error(upErr.message);

      // The row is created first so its id can key the storage path; now point the row at the
      // object and queue it for scanning. Without this the file is orphaned in the bucket.
      const { error: linkErr } = await dbRpc("attach_pm_intake_file", {
        _intake_id: intakeId,
        _file_path: path,
        _file_mime: file.type || null,
        _file_size_bytes: file.size,
      });
      if (linkErr) throw new Error(linkErr.message);
      return { intakeId, path, mime: file.type, size: file.size };
    },
    onError: (e: Error) => toast.error(e.message),
  });

  /** Upload, then attempt an automatic read. A failed read is not a failed upload. */
  async function handleFile(file: File) {
    if (file.size > 15 * 1024 * 1024) {
      toast.error("That file is larger than 15 MB. Please attach a smaller copy.");
      return;
    }
    setUploading(true);
    setReaderIssues([]);
    try {
      const res = await upload.mutateAsync(file);
      await qc.invalidateQueries({ queryKey: ["pm_intake_queue", entityId] });
      toast.success("Invoice received");
      await runExtraction(res.intakeId);
    } catch {
      /* upload.onError already told the user */
    } finally {
      setUploading(false);
    }
  }

  async function runExtraction(intakeId: string) {
    setExtractingId(intakeId);
    try {
      const { data, error } = await supabase.functions.invoke("extract-provider-invoice", {
        body: { intake_id: intakeId },
      });
      if (error) throw new Error(error.message);
      const res = data as { available?: boolean; issues?: string[]; extracted?: unknown; note?: string };
      if (res?.available === false) {
        toast.info("Automatic reading isn't set up — enter the invoice details yourself.");
      } else if (!res?.extracted) {
        toast.info(res?.issues?.[0] ?? "The document couldn't be read automatically. Enter the details yourself.");
      } else {
        setReaderIssues(res.issues ?? []);
        toast.success("Details read from the document — please check them.");
      }
      await qc.invalidateQueries({ queryKey: ["pm_intake_queue", entityId] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't read the document");
    } finally {
      setExtractingId(null);
    }
  }

  const convert = useMutation({
    mutationFn: async ({ row, f }: { row: IntakeRow; f: ConfirmForm }) => {
      const { data, error } = await dbRpc<{ queued_for_review: boolean }>("convert_pm_intake_to_invoice", {
        _intake_id: row.id,
        _participant_id: f.participant_id,
        _provider_name: f.provider_name.trim(),
        _provider_abn: f.provider_abn.replace(/\D/g, "") || null,
        _invoice_number: f.invoice_number.trim(),
        _invoice_date: f.invoice_date || null,
        _total: Number(f.total),
        _tax_amount: Number(f.tax_amount || 0),
        _support_item_number: f.support_item_number.trim() || null,
        _due_date: f.due_date || null,
        _matched_provider_id: null,
      });
      if (error) throw new Error(error.message);
      return data;
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["pm_intake_queue", entityId] });
      qc.invalidateQueries({ queryKey: ["pm_invoice_queue"] });
      setConfirmRow(null);
      setForm(null);
      // Never imply it reached the review queue when it did not — that only happens when the
      // participant has an active plan-management engagement.
      toast.success(res?.queued_for_review ? "Invoice entered and sent for review" : "Invoice entered");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const reject = useMutation({
    mutationFn: async () => {
      if (!rejectRow) return;
      const { error } = await dbRpc("reject_pm_invoice_intake", { _intake_id: rejectRow.id, _reason: rejectReason });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pm_intake_queue", entityId] });
      setRejectRow(null);
      setRejectReason("");
      toast.success("Invoice rejected");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  function openConfirm(row: IntakeRow) {
    setConfirmRow(row);
    setForm({
      participant_id: row.participant_id ?? "",
      provider_name: row.provider_name ?? "",
      provider_abn: row.provider_abn ?? "",
      invoice_number: row.invoice_number ?? "",
      invoice_date: row.invoice_date ?? "",
      due_date: row.due_date ?? "",
      total: num(row.total)?.toString() ?? "",
      tax_amount: num(row.tax_amount)?.toString() ?? "0",
      support_item_number: row.support_item_number ?? "",
    });
  }

  async function openDocument(row: IntakeRow) {
    if (!row.file_path) return;
    const { data, error } = await supabase.storage.from("pm-invoices").createSignedUrl(row.file_path, 300);
    if (error || !data) {
      toast.error(
        row.scan_status === "infected"
          ? "This document was flagged by malware scanning and cannot be opened."
          : "Couldn't open the document.",
      );
      return;
    }
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }

  const pending = rows.filter((r) => ["received", "extracted", "needs_info"].includes(r.status));
  const set = (k: keyof ConfirmForm, v: string) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const canSubmit =
    !!form &&
    !!form.participant_id &&
    !!form.provider_name.trim() &&
    !!form.invoice_number.trim() &&
    !!form.invoice_date &&
    Number(form.total) > 0;

  return (
    <Card>
      <CardHeader className="pb-3 flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base flex items-center gap-2">
          <FileText className="h-4 w-4" /> Invoices received
          {pending.length > 0 && <Badge variant="secondary">{pending.length} to process</Badge>}
        </CardTitle>
        <div>
          <input
            id="pm-invoice-file"
            type="file"
            accept=".pdf,.jpg,.jpeg,.png,.webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void handleFile(f);
            }}
          />
          <Button size="sm" disabled={uploading} onClick={() => document.getElementById("pm-invoice-file")?.click()}>
            {uploading ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Upload className="h-4 w-4 mr-1" />}
            Add invoice
          </Button>
        </div>
      </CardHeader>

      <CardContent className="p-0 divide-y">
        {isLoading ? (
          <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : rows.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">
            No invoices received yet. Attach a provider's invoice and it will be read, checked by you, then queued for approval and payment.
          </p>
        ) : (
          rows.map((row) => (
            <div key={row.id} className="flex items-start justify-between gap-3 px-4 py-3">
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-medium truncate">
                  {row.provider_name || "Unidentified provider"}
                  {row.invoice_number ? ` · ${row.invoice_number}` : ""}
                  {num(row.total) != null ? ` · ${money(row.total)}` : ""}
                </p>
                <p className="text-[11px] text-muted-foreground truncate">
                  {row.participant_name || "Participant not yet set"} · received {format(parseISO(row.created_at), "d MMM")}
                  {row.invoice_date ? ` · dated ${format(parseISO(row.invoice_date), "d MMM yyyy")}` : ""}
                </p>
                {row.status === "rejected" && row.rejected_reason && (
                  <p className="text-[11px] text-muted-foreground">Rejected: {row.rejected_reason}</p>
                )}
                {row.extraction_status === "unavailable" && row.status !== "converted" && (
                  <p className="text-[11px] text-muted-foreground">Read it yourself — automatic reading isn't configured.</p>
                )}
                {/* An unscanned file is readable but worth flagging; an infected one is blocked. */}
                {row.scan_status === "infected" && (
                  <p className="text-[11px] text-destructive flex items-center gap-1">
                    <AlertTriangle className="h-3 w-3" /> Flagged by malware scanning — the document cannot be opened.
                  </p>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <Badge variant="outline" className={`text-[10px] ${STATUS_STYLE[row.status] ?? ""}`}>
                  {STATUS_LABEL[row.status] ?? row.status}
                </Badge>
                {row.file_path && row.scan_status !== "infected" && (
                  <Button size="sm" variant="ghost" className="h-7 px-2" title="Open the document" onClick={() => void openDocument(row)}>
                    <Download className="h-3.5 w-3.5" />
                  </Button>
                )}
                {row.status !== "converted" && row.status !== "rejected" && (
                  <>
                    {row.file_path && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2"
                        title="Read the document again"
                        disabled={extractingId === row.id}
                        onClick={() => void runExtraction(row.id)}
                      >
                        {extractingId === row.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                      </Button>
                    )}
                    <Button size="sm" className="h-7 text-xs" onClick={() => openConfirm(row)}>Check & enter</Button>
                    <Button size="sm" variant="outline" className="h-7 text-xs text-destructive" onClick={() => { setRejectRow(row); setRejectReason(""); }}>
                      Reject
                    </Button>
                  </>
                )}
              </div>
            </div>
          ))
        )}
      </CardContent>

      {/* Confirm-and-enter */}
      <Dialog open={!!confirmRow} onOpenChange={(o) => { if (!o) { setConfirmRow(null); setForm(null); setReaderIssues([]); } }}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Check the invoice before entering it</DialogTitle>
          </DialogHeader>

          {readerIssues.length > 0 && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 space-y-1">
              {readerIssues.map((i, n) => (
                <p key={n} className="text-[12px] text-amber-700 dark:text-amber-400 flex items-start gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" /> {i}
                </p>
              ))}
            </div>
          )}

          {form && (
            <div className="space-y-3">
              <div>
                <Label className="text-xs">Participant</Label>
                <Select value={form.participant_id} onValueChange={(v) => set("participant_id", v)}>
                  <SelectTrigger className="h-9"><SelectValue placeholder="Who is this invoice for?" /></SelectTrigger>
                  <SelectContent>
                    {pmParticipants.map((p) => (
                      <SelectItem key={p.participant_id} value={p.participant_id}>{p.participant_name || "Participant"}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {pmParticipants.length === 0 && (
                  <p className="text-[11px] text-muted-foreground mt-1">
                    No participants have engaged you for plan management yet, so there is nobody to bill this to.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs">Provider</Label>
                  <Input className="h-9" value={form.provider_name} onChange={(e) => set("provider_name", e.target.value)} placeholder="Who is being paid" />
                </div>
                <div>
                  <Label className="text-xs">Provider ABN</Label>
                  <Input className="h-9" value={form.provider_abn} onChange={(e) => set("provider_abn", e.target.value)} placeholder="11 digits" />
                </div>
                <div>
                  <Label className="text-xs">Invoice number</Label>
                  <Input className="h-9" value={form.invoice_number} onChange={(e) => set("invoice_number", e.target.value)} />
                </div>
                <div>
                  <Label className="text-xs">Support item</Label>
                  <Input className="h-9" value={form.support_item_number} onChange={(e) => set("support_item_number", e.target.value)} placeholder="Optional" />
                </div>
                <div>
                  <Label className="text-xs">Invoice date</Label>
                  <Input className="h-9" type="date" value={form.invoice_date} onChange={(e) => set("invoice_date", e.target.value)} />
                </div>
                <div>
                  <Label className="text-xs">Due date</Label>
                  <Input className="h-9" type="date" value={form.due_date} onChange={(e) => set("due_date", e.target.value)} />
                </div>
                <div>
                  <Label className="text-xs">Total (inc. GST)</Label>
                  <Input className="h-9" type="number" step="0.01" min="0" value={form.total} onChange={(e) => set("total", e.target.value)} />
                </div>
                <div>
                  <Label className="text-xs">GST</Label>
                  <Input className="h-9" type="number" step="0.01" min="0" value={form.tax_amount} onChange={(e) => set("tax_amount", e.target.value)} />
                </div>
              </div>

              <p className="text-[11px] text-muted-foreground">
                Entering this creates a payable invoice and sends it for approval. It is checked against invoices already
                entered for the same provider ABN and number, so a re-sent invoice cannot be paid twice.
              </p>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => { setConfirmRow(null); setForm(null); }}>Cancel</Button>
            <Button
              disabled={!canSubmit || convert.isPending}
              onClick={() => { if (confirmRow && form) convert.mutate({ row: confirmRow, f: form }); }}
            >
              {convert.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Enter invoice
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reject */}
      <Dialog open={!!rejectRow} onOpenChange={(o) => { if (!o) { setRejectRow(null); setRejectReason(""); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Reject this invoice</DialogTitle></DialogHeader>
          <Textarea
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="Why are you rejecting it? The reason is kept on the record."
            rows={3}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectRow(null)}>Cancel</Button>
            <Button variant="destructive" disabled={!rejectReason.trim() || reject.isPending} onClick={() => reject.mutate()}>
              {reject.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
