// Dispute → Revert to draft → Correct → Re-issue for weekly participant invoices.
// Every action needs a reason (recorded in invoice_revisions) and every failure is shown as an error.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { QueryError } from "@/components/QueryError";
import { revisionNumber } from "@/lib/billing-week";
import {
  correctWeeklyInvoiceLine, disputeWeeklyInvoice, fetchInvoiceRevisions, removeWeeklyInvoiceLine, reopenWeeklyInvoice,
  reissueWeeklyInvoice, REVISION_EVENT_LABEL, summariseReissue,
} from "@/lib/weekly-invoice-revisions";

export type WeeklyRevisionAction = "dispute" | "reopen" | "reissue" | "correct" | "history";

export type WeeklyInvoiceRow = {
  id: string;
  invoice_number: string;
  base_invoice_number?: string | null;
  revision?: number | null;
  total: number;
  line_items?: Array<{ id?: string; shift_id?: string | null; description: string | null; quantity: number; unit_price: number; service_date: string | null }>;
};

const MIN_REASON = 5;

function ReasonField({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="space-y-2">
      <Label htmlFor="weekly-revision-reason">{label}</Label>
      <Textarea id="weekly-revision-reason" value={value} onChange={(e) => onChange(e.target.value)} rows={3} />
      {value.trim().length > 0 && value.trim().length < MIN_REASON && (
        <p className="text-xs text-destructive">At least {MIN_REASON} characters.</p>
      )}
    </div>
  );
}

export function WeeklyInvoiceRevisionDialog({ invoice, action, onClose, fmt }: {
  invoice: WeeklyInvoiceRow | null;
  action: WeeklyRevisionAction | null;
  onClose: () => void;
  fmt: (n: number) => string;
}) {
  const open = !!invoice && !!action;
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className={action === "correct" || action === "history" ? "max-w-3xl" : "max-w-md"}>
        {invoice && action === "dispute" && <DisputeBody invoice={invoice} onDone={onClose} />}
        {invoice && action === "reopen" && <ReopenBody invoice={invoice} onDone={onClose} />}
        {invoice && action === "reissue" && <ReissueBody invoice={invoice} onDone={onClose} fmt={fmt} />}
        {invoice && action === "correct" && <CorrectBody invoice={invoice} fmt={fmt} />}
        {invoice && action === "history" && <HistoryBody invoice={invoice} fmt={fmt} />}
      </DialogContent>
    </Dialog>
  );
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ["invoices"] });
    void qc.invalidateQueries({ queryKey: ["invoice-revisions"] });
  };
}

function DisputeBody({ invoice, onDone }: { invoice: WeeklyInvoiceRow; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const invalidate = useInvalidate();
  const m = useMutation({
    mutationFn: () => disputeWeeklyInvoice(invoice.id, reason.trim()),
    onSuccess: () => { invalidate(); toast.success(`${invoice.invoice_number} marked disputed`); onDone(); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle>Dispute {invoice.invoice_number}</DialogTitle>
        <DialogDescription>The invoice is put on hold. To correct it, use Revert to draft afterwards.</DialogDescription>
      </DialogHeader>
      <ReasonField value={reason} onChange={setReason} label="What is disputed?" />
      <DialogFooter>
        <Button variant="outline" onClick={onDone}>Cancel</Button>
        <Button disabled={m.isPending || reason.trim().length < MIN_REASON} onClick={() => m.mutate()}>
          {m.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Mark disputed
        </Button>
      </DialogFooter>
    </>
  );
}

function ReopenBody({ invoice, onDone }: { invoice: WeeklyInvoiceRow; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const invalidate = useInvalidate();
  const next = revisionNumber(invoice.base_invoice_number ?? invoice.invoice_number, (invoice.revision ?? 0) + 1);
  const m = useMutation({
    mutationFn: () => reopenWeeklyInvoice(invoice.id, reason.trim()),
    onSuccess: (r) => {
      invalidate();
      toast.success(`${r.invoice_number} is back in draft. Correct it, then re-issue it as ${r.next_number}.`);
      if (r.message) toast.warning(r.message, { duration: 15000 });
      onDone();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle>Revert {invoice.invoice_number} to draft</DialogTitle>
        <DialogDescription>
          It keeps its number and its shifts, and it will not collect new shifts. Shifts from the same week that
          are completed now go on a separate invoice. When the dispute is resolved, re-issue it as {next}.
          NDIS claims that have already been submitted or paid are never changed.
        </DialogDescription>
      </DialogHeader>
      <ReasonField value={reason} onChange={setReason} label="Why is it being corrected?" />
      <DialogFooter>
        <Button variant="outline" onClick={onDone}>Cancel</Button>
        <Button disabled={m.isPending || reason.trim().length < MIN_REASON} onClick={() => m.mutate()}>
          {m.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Revert to draft
        </Button>
      </DialogFooter>
    </>
  );
}

function ReissueBody({ invoice, onDone, fmt }: { invoice: WeeklyInvoiceRow; onDone: () => void; fmt: (n: number) => string }) {
  const [reason, setReason] = useState("");
  const invalidate = useInvalidate();
  const next = revisionNumber(invoice.base_invoice_number ?? invoice.invoice_number, (invoice.revision ?? 0) + 1);
  const m = useMutation({
    mutationFn: () => reissueWeeklyInvoice(invoice.id, reason.trim()),
    onSuccess: (r) => {
      invalidate();
      const s = summariseReissue(r, fmt);
      toast.success(s.title, { duration: 10000 });
      for (const w of s.attention) toast.warning(w, { duration: 20000 });
      onDone();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle>Re-issue as {next}</DialogTitle>
        <DialogDescription>
          The corrected invoice ({fmt(Number(invoice.total))}) is issued under {next}. Draft NDIS claims and the
          plan-manager review follow it.
        </DialogDescription>
      </DialogHeader>
      <ReasonField value={reason} onChange={setReason} label="How was the dispute resolved?" />
      <DialogFooter>
        <Button variant="outline" onClick={onDone}>Cancel</Button>
        <Button disabled={m.isPending || reason.trim().length < MIN_REASON} onClick={() => m.mutate()}>
          {m.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Re-issue
        </Button>
      </DialogFooter>
    </>
  );
}

type LineDraft = { quantity: string; unit_price: string };

function CorrectBody({ invoice, fmt }: { invoice: WeeklyInvoiceRow; fmt: (n: number) => string }) {
  const invalidate = useInvalidate();
  const [reason, setReason] = useState("");
  const [edits, setEdits] = useState<Record<string, LineDraft>>({});
  const lines = (invoice.line_items ?? []).filter((l) => !!l.id);
  const correct = useMutation({
    mutationFn: async (lineId: string) => {
      const e = edits[lineId];
      const q = Number(e?.quantity);
      const p = Number(e?.unit_price);
      if (!Number.isFinite(q) || q <= 0 || !Number.isFinite(p) || p <= 0) throw new Error("Quantity and rate must be numbers above zero");
      return correctWeeklyInvoiceLine(lineId, q, p, reason.trim());
    },
    onSuccess: (r) => { invalidate(); toast.success(`Line corrected: ${fmt(r.line_total_before)} → ${fmt(r.line_total_after)}. Invoice total ${fmt(r.invoice_total)}.`); },
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (lineId: string) => removeWeeklyInvoiceLine(lineId, reason.trim()),
    onSuccess: (r) => { invalidate(); toast.success(`Line removed. Invoice total ${fmt(r.invoice_total)}. The shift will not be billed again automatically.`); },
    onError: (e: Error) => toast.error(e.message),
  });
  const reasonOk = reason.trim().length >= MIN_REASON;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Correct {invoice.invoice_number}</DialogTitle>
        <DialogDescription>
          Change a line's quantity or rate, or remove a line. The reason is recorded against every change.
          A removed shift is not billed again automatically; bill it again from Shift invoices if needed.
        </DialogDescription>
      </DialogHeader>
      <ReasonField value={reason} onChange={setReason} label="Reason for these corrections" />
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow><TableHead>Service</TableHead><TableHead className="w-24">Qty</TableHead><TableHead className="w-28">Rate</TableHead><TableHead className="text-right">Line</TableHead><TableHead /></TableRow>
          </TableHeader>
          <TableBody>
            {lines.length === 0 ? (
              <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground py-6">This invoice has no lines left.</TableCell></TableRow>
            ) : lines.map((l) => {
              const id = l.id as string;
              const e = edits[id] ?? { quantity: String(l.quantity), unit_price: String(l.unit_price) };
              const changed = Number(e.quantity) !== Number(l.quantity) || Number(e.unit_price) !== Number(l.unit_price);
              return (
                <TableRow key={id}>
                  <TableCell className="text-xs">{l.description ?? "—"}</TableCell>
                  <TableCell><Input aria-label="Quantity" type="number" step="0.25" min="0" value={e.quantity} onChange={(ev) => setEdits((s) => ({ ...s, [id]: { ...e, quantity: ev.target.value } }))} /></TableCell>
                  <TableCell><Input aria-label="Rate" type="number" step="0.01" min="0" value={e.unit_price} onChange={(ev) => setEdits((s) => ({ ...s, [id]: { ...e, unit_price: ev.target.value } }))} /></TableCell>
                  <TableCell className="text-right tabular-nums">{fmt(Number(l.quantity) * Number(l.unit_price))}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Button size="sm" variant="outline" className="h-7 text-xs mr-1" disabled={!changed || !reasonOk || correct.isPending} onClick={() => correct.mutate(id)}>Save</Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive" title="Remove line" disabled={!reasonOk || remove.isPending} onClick={() => remove.mutate(id)}><Trash2 className="h-3 w-3" /></Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </>
  );
}

function HistoryBody({ invoice, fmt }: { invoice: WeeklyInvoiceRow; fmt: (n: number) => string }) {
  const q = useQuery({
    queryKey: ["invoice-revisions", invoice.id],
    queryFn: () => fetchInvoiceRevisions(invoice.id),
    meta: { errorInline: true },
  });
  return (
    <>
      <DialogHeader><DialogTitle>History of {invoice.base_invoice_number ?? invoice.invoice_number}</DialogTitle></DialogHeader>
      {q.isLoading ? (
        <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin" /></div>
      ) : q.error ? (
        <QueryError what="invoice history" error={q.error} retrying={q.isFetching} onRetry={() => void q.refetch()} />
      ) : (q.data ?? []).length === 0 ? (
        <p className="text-sm text-muted-foreground py-4">No disputes or re-issues recorded for this invoice.</p>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Event</TableHead><TableHead>Number</TableHead><TableHead className="text-right">Total</TableHead><TableHead>Reason</TableHead></TableRow></TableHeader>
            <TableBody>
              {(q.data ?? []).map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="text-xs whitespace-nowrap">{new Date(r.created_at).toLocaleString()}</TableCell>
                  <TableCell className="text-xs">{REVISION_EVENT_LABEL[r.event] ?? r.event}</TableCell>
                  <TableCell className="text-xs">{r.number_before === r.number_after ? r.number_after : `${r.number_before ?? "—"} → ${r.number_after ?? "—"}`}</TableCell>
                  <TableCell className="text-xs text-right tabular-nums">
                    {r.total_before === r.total_after || r.total_before == null ? (r.total_after != null ? fmt(Number(r.total_after)) : "—") : `${fmt(Number(r.total_before))} → ${fmt(Number(r.total_after ?? 0))}`}
                  </TableCell>
                  <TableCell className="text-xs">{r.reason ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
