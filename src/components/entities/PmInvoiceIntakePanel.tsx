import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Upload, Sparkles, AlertTriangle, Download, Plus, Trash2, Copy, Mail } from "lucide-react";
import { PmCard } from "@/components/entities/pm/PmCard";
import type { TagTone } from "@/components/workspace/primitives";
import { format, isToday, parseISO } from "date-fns";
import { toast } from "sonner";
import { useEnterIntakeInvoice, useIntakeMailbox } from "@/hooks/use-pm-gaps";
import { describeSaveError } from "@/lib/form-feedback";
import { duplicateMessage, readOutcome, rowDuplicate } from "@/lib/pm-intake-read";
import {
  blankEntryLine, checkEntry, entryLinesFrom, extractedSummary, lineAmount, lineProblems, toLinePayload,
  type EntryLine, type ExtractedLine,
} from "@/lib/pm-intake-lines";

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
 *
 * Every line is entered as its own invoice line (support item, service date, quantity, unit price), so
 * Validation checks each rate against its price limit — the lines must add up to the invoice before GST.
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
  sender_email: string | null;
  email_subject: string | null;
  /** SES: the From domain passed DMARC. False/null = the sender could be spoofed. */
  sender_verified: boolean | null;
  extracted_lines: ExtractedLine[] | null;
  /** A re-sent copy (status 'duplicate') points at the intake it duplicates — E2E #22. */
  duplicate_of?: string | null;
  duplicate_of_status?: string | null;
  duplicate_of_number?: string | null;
  duplicate_of_provider?: string | null;
  duplicate_of_invoice_id?: string | null;
  duplicate_of_received_at?: string | null;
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

const STATUS_LABEL: Record<string, string> = {
  received: "Received",
  extracted: "Extracted — review",
  needs_info: "Needs information",
  converted: "On claims board",
  rejected: "Rejected",
  duplicate: "Duplicate",
};
const STATUS_TONE: Record<string, TagTone> = { received: "outline", extracted: "accent", needs_info: "outline", converted: "neutral", rejected: "neutral", duplicate: "accent" };

/** Plain-language reason for a failed call; raw database text (constraint names, RLS) is never shown. */
const friendly = (e: unknown, fallback: string) => describeSaveError(e, { fallback });

/** The design's "Extraction: …" line — only what the reader actually found, each marked ✓ or missing. */
function intakeBody(row: IntakeRow): string {
  if (row.scan_status === "infected") return "Flagged by malware scanning — the document cannot be opened.";
  if (row.status === "rejected") return `Rejected: ${row.rejected_reason ?? "no reason recorded"}`;
  const dup = rowDuplicate(row);
  if (dup) return duplicateMessage(dup);
  if (row.source === "email" && !row.file_path) return "The email had no PDF or image attached — ask the sender to attach the invoice, then reject this entry.";
  if (row.source === "email" && row.scan_status !== "clean" && row.extraction_status === "pending") return "Emailed document — it can be opened and read once malware scanning has passed it.";
  if (row.extraction_status === "unavailable") return "Automatic reading isn’t configured — enter the details yourself.";
  if (row.extraction_status === "failed") return `Couldn’t be read automatically${row.extraction_error ? ` (${row.extraction_error})` : ""} — enter the details yourself.`;
  const abn = (row.provider_abn ?? "").replace(/\D/g, "");
  const lines = extractedSummary(row.extracted_lines ?? []);
  const parts = [
    lines ?? (row.support_item_number ? `${row.support_item_number} ✓` : "no line items read"),
    abn.length === 11 ? "ABN ✓" : abn ? "ABN needs checking" : "no ABN read",
    row.invoice_number ? "invoice number ✓" : "no invoice number — duplicate check can’t run",
    row.participant_id ? "participant matched ✓" : "participant to choose",
    num(row.total) != null ? `total ${money(row.total)} ✓` : "no total read",
  ];
  return `${row.status === "converted" ? "Entered" : "Extraction"}: ${parts.join(" · ")}`;
}

type ConfirmForm = {
  participant_id: string;
  provider_name: string;
  provider_abn: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  total: string;
  tax_amount: string;
  lines: EntryLine[];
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

  const mailbox = useIntakeMailbox(entityId);
  const enter = useEnterIntakeInvoice(entityId);
  const { data: rows = [], isLoading, error: queueError } = useQuery({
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
  const { data: participants = [], error: participantsError } = useQuery({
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
    onError: (e: Error) => toast.error(friendly(e, "The invoice couldn’t be uploaded. Please try again.")),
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
      qc.invalidateQueries({ queryKey: ["pm_badges"] });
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
      // A failed save is never reported as a read, and a re-sent invoice is called out (E2E #22).
      const out = await readOutcome(error, data);
      if (out.kind === "unavailable" || out.kind === "unread") toast.info(out.message);
      else if (out.kind === "failed") toast.error(out.message);
      else if (out.kind === "duplicate") { setReaderIssues(out.issues); toast.warning(out.message, { duration: 10_000 }); }
      else { setReaderIssues(out.issues); toast.success(out.message); }
    } catch (e) {
      toast.error(friendly(e, "Couldn’t read the document. Try “Read again”, or enter the details yourself."));
    } finally {
      // Whatever happened, show the row as the database now holds it.
      await qc.invalidateQueries({ queryKey: ["pm_intake_queue", entityId] });
      qc.invalidateQueries({ queryKey: ["pm_board_intake"] });
      setExtractingId(null);
    }
  }

  const reject = useMutation({
    mutationFn: async () => {
      if (!rejectRow) return;
      const { error } = await dbRpc("reject_pm_invoice_intake", { _intake_id: rejectRow.id, _reason: rejectReason });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pm_intake_queue", entityId] });
      for (const k of ["pm_board_intake", "pm_badges"]) qc.invalidateQueries({ queryKey: [k] });
      setRejectRow(null);
      setRejectReason("");
      toast.success("Invoice rejected");
    },
    onError: (e: Error) => toast.error(friendly(e, "The invoice couldn’t be rejected. Please try again.")),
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
      lines: entryLinesFrom(row.extracted_lines, {
        item: row.support_item_number, date: row.invoice_date,
      }),
    });
  }

  async function openDocument(row: IntakeRow) {
    if (!row.file_path) return;
    const { data, error } = await supabase.storage.from("pm-invoices").createSignedUrl(row.file_path, 300);
    if (error || !data) {
      toast.error(
        row.scan_status === "infected"
          ? "This document was flagged by malware scanning and cannot be opened."
          : row.source === "email" && row.scan_status !== "clean"
            ? "This emailed document can be opened once malware scanning has passed it."
            : error ? friendly(error, "Couldn’t open the document. Please try again.") : "Couldn’t open the document. Please try again.",
      );
      return;
    }
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }

  const pending = rows.filter((r) => ["received", "extracted", "needs_info"].includes(r.status));
  const duplicates = rows.filter((r) => r.status === "duplicate").length;
  const set = (k: Exclude<keyof ConfirmForm, "lines">, v: string) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const setLine = (i: number, patch: Partial<EntryLine>) =>
    setForm((f) => (f ? { ...f, lines: f.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) } : f));
  const today = format(new Date(), "yyyy-MM-dd");
  const check = form ? checkEntry(form.lines, form.total, form.tax_amount, today) : null;

  const canSubmit =
    !!form && !!check &&
    !!form.participant_id &&
    !!form.provider_name.trim() &&
    !!form.invoice_number.trim() &&
    !!form.invoice_date &&
    Number(form.total) > 0 &&
    check.incomplete.length === 0 &&
    check.matches;

  const submitEntry = () => {
    if (!confirmRow || !form) return;
    enter.mutate({
      intakeId: confirmRow.id, participantId: form.participant_id, providerName: form.provider_name.trim(),
      providerAbn: form.provider_abn.replace(/\D/g, ""), invoiceNumber: form.invoice_number.trim(), invoiceDate: form.invoice_date,
      dueDate: form.due_date, total: Number(form.total), tax: Number(form.tax_amount || 0), lines: toLinePayload(form.lines),
    }, { onSuccess: () => { setConfirmRow(null); setForm(null); setReaderIssues([]); } });
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {pending.length > 0 ? `${pending.length} to process. ` : ""}
          {duplicates > 0 ? `${duplicates} re-sent ${duplicates === 1 ? "copy" : "copies"} set aside as ${duplicates === 1 ? "a duplicate" : "duplicates"} — not entered. ` : ""}Upload a provider’s invoice (PDF or photo) — it is read, you check every figure, then it goes on the claims board.
        </p>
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
          <Button className="min-h-[42px]" disabled={uploading} onClick={() => document.getElementById("pm-invoice-file")?.click()}>
            {uploading ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Upload className="h-4 w-4 mr-1" />}
            Add invoice
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-2 border-border px-3 py-2 text-xs">
        <Mail className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        {mailbox.isLoading ? <span className="text-muted-foreground">Checking email intake…</span>
        : mailbox.error ? <span className="text-destructive">Couldn’t load your intake address: {(mailbox.error as Error).message}</span>
        : mailbox.data?.address ? (
          <>
            <span>Providers can email invoices to <strong className="select-all">{mailbox.data.address}</strong> — each PDF or photo attached lands here to check.</span>
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => {
              navigator.clipboard?.writeText(mailbox.data!.address!).then(() => toast.success("Address copied"), () => toast.error("Couldn’t copy — select the address instead"));
            }}><Copy className="mr-1 h-3 w-3" /> Copy</Button>
          </>
        ) : (
          <span className="text-muted-foreground">Email intake isn’t switched on for the platform yet, so there is no address to give providers — upload invoices here instead.</span>
        )}
      </div>

      {queueError ? (
        <p className="py-8 text-center text-sm text-destructive">Couldn’t load received invoices: {friendly(queueError, "please refresh the page.")}</p>
      ) : isLoading ? (
        <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : rows.length === 0 ? (
        <p className="border-2 border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
          No invoices received yet. Attach a provider's invoice and it will be read, checked by you, then added to the claims board.
        </p>
      ) : (
        rows.map((row) => {
          const open = row.status !== "converted" && row.status !== "rejected";
          const received = parseISO(row.created_at);
          return (
            <PmCard
              key={row.id}
              kicker={`${row.source === "email" ? `Email${row.sender_email ? ` from ${row.sender_email}` : ""}${row.sender_verified ? " ✓ verified sender" : " · sender not verified"}` : "Upload"} · ${format(received, isToday(received) ? "HH:mm" : "d MMM")}`}
              title={`${row.provider_name || "Unidentified provider"} — ${row.invoice_number || "no number"}${num(row.total) != null ? ` · ${money(row.total)}` : ""}`}
              meta={`${row.participant_name || "Participant not yet set"}${row.invoice_date ? ` · dated ${format(parseISO(row.invoice_date), "d MMM yyyy")}` : ""}${row.email_subject ? ` · “${row.email_subject}”` : ""}`}
              body={intakeBody(row)}
              tag={STATUS_LABEL[row.status] ?? row.status}
              tone={STATUS_TONE[row.status] ?? "outline"}
              actions={(open || (row.file_path && row.scan_status !== "infected")) ? (
                <>
                  {open && (
                    <Button className="min-h-[42px]" onClick={() => openConfirm(row)}>
                      {row.status === "duplicate" ? "Check details" : row.status === "needs_info" || (row.extracted_lines ?? []).some((l) => !l.support_item_number || !l.service_date || l.quantity == null || l.unit_price == null) ? "Review flagged lines" : "Add to claims board"}
                    </Button>
                  )}
                  {row.file_path && row.scan_status !== "infected" && (
                    <Button variant="outline" className="min-h-[42px]" onClick={() => void openDocument(row)}>
                      <Download className="h-3.5 w-3.5 mr-1" /> Open {row.file_mime === "application/pdf" ? "PDF" : "document"}
                    </Button>
                  )}
                  {open && row.file_path && (
                    <Button variant="ghost" className="min-h-[42px]" disabled={extractingId === row.id} onClick={() => void runExtraction(row.id)}>
                      {extractingId === row.id ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 mr-1" />} Read again
                    </Button>
                  )}
                  {open && (
                    <Button variant="ghost" className="min-h-[42px] text-destructive" onClick={() => {
                      setRejectRow(row);
                      setRejectReason(row.status === "duplicate" ? `Duplicate of invoice ${row.duplicate_of_number ?? row.invoice_number ?? "already received"}` : "");
                    }}>{row.status === "duplicate" ? "Dismiss copy" : "Reject"}</Button>
                  )}
                </>
              ) : null}
            />
          );
        })
      )}

      {/* Confirm-and-enter */}
      <Dialog open={!!confirmRow} onOpenChange={(o) => { if (!o) { setConfirmRow(null); setForm(null); setReaderIssues([]); } }}>
        <DialogContent className="max-w-3xl max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Check the invoice before entering it</DialogTitle>
          </DialogHeader>
          {confirmRow?.source === "email" && !confirmRow.sender_verified && (
            <p role="alert" className="border-2 border-sidebar-primary/60 px-3 py-2 text-xs">
              <AlertTriangle className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />
              The sender{confirmRow.sender_email ? ` (${confirmRow.sender_email})` : ""} couldn’t be verified — anyone can put a provider’s address on an email.
              Check the invoice and the provider’s bank details with the provider directly before it is paid.
            </p>
          )}

          {confirmRow && rowDuplicate(confirmRow) && (
            <p role="alert" className="border-2 border-sidebar-primary/60 px-3 py-2 text-xs">
              <AlertTriangle className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />
              {duplicateMessage(rowDuplicate(confirmRow)!)} It can only be entered if the ABN or invoice number was misread —
              correct them below; otherwise dismiss this copy.
            </p>
          )}

          {readerIssues.length > 0 && (
            <div className="rounded-md border border-warning/15 bg-warning/15 p-3 space-y-1">
              {readerIssues.map((i, n) => (
                <p key={n} className="text-[12px] text-warning-emphasis flex items-start gap-1.5">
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
                {participantsError ? (
                  <p className="text-[11px] text-destructive mt-1">Couldn’t load your participants: {(participantsError as Error).message}</p>
                ) : pmParticipants.length === 0 && (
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

              <div className="space-y-2">
                <div className="flex items-baseline justify-between">
                  <Label className="text-xs">Lines (before GST)</Label>
                  <span className="text-[11px] text-muted-foreground">One line per support item and date, as the provider charged it</span>
                </div>
                {form.lines.map((l, i) => {
                  const probs = lineProblems(l, today);
                  return (
                    <div key={i} className={`space-y-1.5 border-2 p-2 ${probs.length ? "border-sidebar-primary/60" : "border-border"}`}>
                      <div className="grid gap-2 sm:grid-cols-[1.6fr_1fr_0.7fr_0.8fr_auto]">
                        <Input className="h-9" aria-label={`Line ${i + 1} support item`} placeholder="Support item e.g. 04_104_0125_6_1" value={l.support_item_number} onChange={(e) => setLine(i, { support_item_number: e.target.value })} />
                        <Input className="h-9" aria-label={`Line ${i + 1} service date`} type="date" max={today} value={l.service_date} onChange={(e) => setLine(i, { service_date: e.target.value })} />
                        <Input className="h-9" aria-label={`Line ${i + 1} quantity`} type="number" min="0" step="0.01" placeholder="Qty / hours" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} />
                        <Input className="h-9" aria-label={`Line ${i + 1} unit price`} type="number" min="0" step="0.01" placeholder="Unit price" value={l.unit_price} onChange={(e) => setLine(i, { unit_price: e.target.value })} />
                        <Button variant="ghost" size="icon" className="h-9 w-9" aria-label={`Remove line ${i + 1}`} disabled={form.lines.length === 1}
                          onClick={() => setForm((f) => (f ? { ...f, lines: f.lines.filter((_, j) => j !== i) } : f))}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <Input className="h-8 max-w-sm text-xs" aria-label={`Line ${i + 1} description`} placeholder="Description (optional)" value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} />
                        <span className="text-[11px] tabular-nums">
                          {probs.length ? <span className="text-sidebar-primary">To confirm: {probs.join(", ")}</span> : <>Line {money(lineAmount(l))}</>}
                          {!l.support_item_number.trim() && !probs.length ? <span className="text-muted-foreground"> · no support item — Validation will flag it</span> : null}
                        </span>
                      </div>
                    </div>
                  );
                })}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button variant="outline" className="h-8 text-xs" onClick={() => setForm((f) => (f ? { ...f, lines: [...f.lines, blankEntryLine(f.invoice_date)] } : f))}>
                    <Plus className="mr-1 h-3.5 w-3.5" /> Add line
                  </Button>
                  {check && (
                    <span className={`text-xs tabular-nums ${check.matches ? "text-muted-foreground" : "font-semibold text-sidebar-primary"}`}>
                      Lines {money(check.linesTotal)} · invoice before GST {money(check.exGst)}{check.matches ? " ✓" : " — must match"}
                    </span>
                  )}
                </div>
              </div>

              <p className="text-[11px] text-muted-foreground">
                Entering this creates a payable invoice and sends it for approval. Invoice numbers are checked per provider:
                it is compared with invoices your firm already has from the same provider (same ABN, or the same name when
                there’s no ABN), so a re-sent invoice can’t be paid twice. Another provider using the same number is fine.
              </p>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => { setConfirmRow(null); setForm(null); }}>Cancel</Button>
            <Button disabled={!canSubmit || enter.isPending} onClick={submitEntry}>
              {enter.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Enter invoice
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reject */}
      <Dialog open={!!rejectRow} onOpenChange={(o) => { if (!o) { setRejectRow(null); setRejectReason(""); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{rejectRow?.status === "duplicate" ? "Dismiss this duplicate copy" : "Reject this invoice"}</DialogTitle></DialogHeader>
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
    </div>
  );
}
