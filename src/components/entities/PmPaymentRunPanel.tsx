import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { downloadCsv, toCsv } from "@/lib/csv";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loader2, Banknote, AlertTriangle, Download, Check } from "lucide-react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";

/**
 * Paying providers — the back half of plan management.
 *
 * An approved invoice used to stop dead at decision='approved': no payment record, no remittance
 * for the provider, no movement against the participant's budget. This is the run that closes it.
 *
 * The budget category on each line is chosen, never guessed. Mapping a support item number to a
 * funding category needs the NDIA price guide, which isn't loaded, and charging the wrong category
 * silently corrupts a participant's remaining balance. A line left without a category is still
 * paid — it just isn't charged to the plan, and both this panel and the confirmation say so.
 */

type PayableRow = {
  invoice_id: string;
  invoice_number: string | null;
  invoice_date: string | null;
  due_date: string | null;
  total: number | string | null;
  participant_id: string;
  participant_name: string | null;
  provider_name: string | null;
  provider_abn: string | null;
  provider_affiliated: boolean;
  suggested_bucket_id: string | null;
  suggested_bucket_name: string | null;
};

type BatchRow = {
  id: string;
  batch_number: string;
  status: string;
  item_count: number;
  total_amount: number | string;
  payment_reference: string | null;
  paid_at: string | null;
  created_at: string;
  lines_without_budget_category: number | string;
};

type BatchItem = {
  invoice_id: string;
  invoice_number: string | null;
  provider_name: string | null;
  provider_abn: string | null;
  participant_name: string | null;
  participant_reference: string | null;
  amount: number | string;
  budget_category: string | null;
};

type BudgetRow = { bucket_id: string; category_name: string; category_code: string; allocated: number; spent: number; committed: number; remaining: number };

const num = (v: number | string | null | undefined) => {
  if (v == null || v === "") return 0;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const money = (v: number | string | null | undefined) =>
  num(v).toLocaleString(undefined, { style: "currency", currency: "AUD" });

export default function PmPaymentRunPanel({ entityId, preselect }: { entityId: string; preselect?: { id: string; n: number } | null }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  // "Pay provider" from Remittance: tick that invoice for the next run.
  // (n changes on every click, so asking again after unticking works.)
  useEffect(() => { if (preselect) setSelected((s) => ({ ...s, [preselect.id]: true })); }, [preselect]);
  const [buckets, setBuckets] = useState<Record<string, string>>({});
  const [payBatch, setPayBatch] = useState<BatchRow | null>(null);
  const [reference, setReference] = useState("");
  const [openBatch, setOpenBatch] = useState<BatchRow | null>(null);

  const { data: payable = [], isLoading: lp, error: payableError } = useQuery({
    queryKey: ["pm_payable", entityId],
    queryFn: async () => {
      const { data, error } = await dbRpc<PayableRow[]>("get_pm_payable_invoices", { _entity_id: entityId });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: !!entityId,
  });

  const { data: batches = [], isLoading: lb, error: batchesError } = useQuery({
    queryKey: ["pm_batches", entityId],
    queryFn: async () => {
      const { data, error } = await dbRpc<BatchRow[]>("get_pm_payment_batches", { _entity_id: entityId });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: !!entityId,
  });

  const { data: batchItems = [], isLoading: li, error: itemsError } = useQuery({
    queryKey: ["pm_batch_items", openBatch?.id],
    queryFn: async () => {
      const { data, error } = await dbRpc<BatchItem[]>("get_pm_payment_batch_items", { _batch_id: openBatch!.id });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: !!openBatch,
  });

  const chosen = payable.filter((p) => selected[p.invoice_id]);
  const chosenTotal = chosen.reduce((s, p) => s + num(p.total), 0);
  const uncategorised = chosen.filter((p) => !(buckets[p.invoice_id] ?? p.suggested_bucket_id)).length;

  const create = useMutation({
    mutationFn: async () => {
      const items = chosen.map((p) => ({
        invoice_id: p.invoice_id,
        funding_bucket_id: buckets[p.invoice_id] ?? p.suggested_bucket_id ?? null,
      }));
      const { data, error } = await dbRpc<{ batch_number: string; item_count: number; lines_without_budget_category: number }>(
        "create_pm_payment_batch",
        { _entity_id: entityId, _items: items },
      );
      if (error) throw new Error(error.message);
      return data;
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["pm_payable", entityId] });
      qc.invalidateQueries({ queryKey: ["pm_batches", entityId] });
      qc.invalidateQueries({ queryKey: ["pm_claims_board"] });
      setSelected({});
      setBuckets({});
      toast.success(
        `Payment run ${res?.batch_number} created with ${res?.item_count} invoice${res?.item_count === 1 ? "" : "s"}` +
          (res?.lines_without_budget_category ? ` · ${res.lines_without_budget_category} not charged to a budget` : ""),
      );
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const markPaid = useMutation({
    mutationFn: async () => {
      if (!payBatch) return null;
      const { data, error } = await dbRpc<{ invoices_paid: number; budgets_debited: number; not_charged_to_a_budget: number }>(
        "mark_pm_payment_batch_paid",
        { _batch_id: payBatch.id, _reference: reference.trim() },
      );
      if (error) throw new Error(error.message);
      return data;
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["pm_batches", entityId] });
      qc.invalidateQueries({ queryKey: ["pm_claims_board"] });
      qc.invalidateQueries({ queryKey: ["pm_invoice_queue"] });
      setPayBatch(null);
      setReference("");
      toast.success(
        `${res?.invoices_paid} invoice${res?.invoices_paid === 1 ? "" : "s"} marked paid` +
          (res?.not_charged_to_a_budget ? ` · ${res.not_charged_to_a_budget} not charged to a budget` : ""),
      );
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const cancel = useMutation({
    mutationFn: async (batchId: string) => {
      const { error } = await dbRpc("cancel_pm_payment_batch", { _batch_id: batchId, _reason: "Cancelled by plan manager" });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pm_batches", entityId] });
      qc.invalidateQueries({ queryKey: ["pm_claims_board"] });
      qc.invalidateQueries({ queryKey: ["pm_payable", entityId] });
      toast.success("Payment run cancelled — those invoices are payable again");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  function downloadRemittance(batch: BatchRow, items: BatchItem[]) {
    const rows: unknown[][] = [
      ["Provider", "ABN", "Invoice", "Participant", "Participant reference", "Budget category", "Amount"],
      ...items.map((i) => [
        i.provider_name, i.provider_abn, i.invoice_number, i.participant_name,
        i.participant_reference, i.budget_category, num(i.amount).toFixed(2),
      ]),
      ["", "", "", "", "", "Total", items.reduce((s, i) => s + num(i.amount), 0).toFixed(2)],
    ];
    downloadCsv(`remittance-${batch.batch_number}.csv`, toCsv(rows));
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Banknote className="h-4 w-4" /> Ready to pay
            {payable.length > 0 && <Badge variant="secondary">{payable.length}</Badge>}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {payableError ? (
            <p className="px-4 py-10 text-center text-sm text-destructive">Couldn’t load invoices ready to pay: {(payableError as Error).message}</p>
          ) : lp ? (
            <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : payable.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">
              Nothing waiting to be paid. Invoices appear here once you have approved them in the review queue.
            </p>
          ) : (
            <>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-8" />
                      <TableHead>Provider</TableHead>
                      <TableHead>Participant</TableHead>
                      <TableHead>Invoice</TableHead>
                      <TableHead>Charge to</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {payable.map((p) => (
                      <PayableLine
                        key={p.invoice_id}
                        row={p}
                        checked={!!selected[p.invoice_id]}
                        bucketId={buckets[p.invoice_id] ?? p.suggested_bucket_id ?? ""}
                        onToggle={(v) => setSelected((s) => ({ ...s, [p.invoice_id]: v }))}
                        onBucket={(v) => setBuckets((b) => ({ ...b, [p.invoice_id]: v }))}
                      />
                    ))}
                  </TableBody>
                </Table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
                <div className="text-sm">
                  <span className="font-medium tabular-nums">{chosen.length} selected · {money(chosenTotal)}</span>
                  {uncategorised > 0 && (
                    <span className="ml-2 text-[12px] text-warning-emphasis inline-flex items-center gap-1">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {uncategorised} will be paid without being charged to a budget
                    </span>
                  )}
                </div>
                <Button size="sm" disabled={chosen.length === 0 || create.isPending} onClick={() => create.mutate()}>
                  {create.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                  Create payment run
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Payment runs</CardTitle>
        </CardHeader>
        <CardContent className="p-0 divide-y">
          {batchesError ? (
            <p className="px-4 py-8 text-center text-sm text-destructive">Couldn’t load payment runs: {(batchesError as Error).message}</p>
          ) : lb ? (
            <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : batches.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-muted-foreground">No payment runs yet.</p>
          ) : (
            batches.map((b) => (
              <div key={b.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">
                    {b.batch_number} · {money(b.total_amount)} · {b.item_count} invoice{b.item_count === 1 ? "" : "s"}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {b.status === "paid" && b.paid_at
                      ? `Paid ${format(parseISO(b.paid_at), "d MMM yyyy")}${b.payment_reference ? ` · ref ${b.payment_reference}` : ""}`
                      : b.status === "cancelled"
                        ? "Cancelled"
                        : `Created ${format(parseISO(b.created_at), "d MMM yyyy")} · awaiting payment`}
                    {num(b.lines_without_budget_category) > 0 && ` · ${b.lines_without_budget_category} not charged to a budget`}
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Badge
                    variant="outline"
                    className={
                      b.status === "paid"
                        ? "bg-success/15 text-success border-success/15 text-[10px]"
                        : b.status === "cancelled"
                          ? "text-[10px] text-muted-foreground"
                          : "bg-info/15 text-info border-info/15 text-[10px]"
                    }
                  >
                    {b.status === "draft" ? "Awaiting payment" : b.status === "paid" ? "Paid" : "Cancelled"}
                  </Badge>
                  <Button size="sm" variant="ghost" className="h-7 px-2" title="Remittance advice" onClick={() => setOpenBatch(b)}>
                    <Download className="h-3.5 w-3.5" />
                  </Button>
                  {b.status === "draft" && (
                    <>
                      <Button size="sm" className="h-7 text-xs" onClick={() => { setPayBatch(b); setReference(""); }}>
                        <Check className="h-3.5 w-3.5 mr-1" /> Mark paid
                      </Button>
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => cancel.mutate(b.id)}>
                        Cancel
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* Remittance advice */}
      <Dialog open={!!openBatch} onOpenChange={(o) => { if (!o) setOpenBatch(null); }}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Remittance advice — {openBatch?.batch_number}</DialogTitle></DialogHeader>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Provider</TableHead>
                  <TableHead>Invoice</TableHead>
                  <TableHead>Participant</TableHead>
                  <TableHead>Charged to</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {itemsError && (
                  <TableRow><TableCell colSpan={5} className="text-xs text-destructive">Couldn’t load this run’s invoices: {(itemsError as Error).message}</TableCell></TableRow>
                )}
                {li && (
                  <TableRow><TableCell colSpan={5} className="text-xs text-muted-foreground">Loading…</TableCell></TableRow>
                )}
                {batchItems.map((i) => (
                  <TableRow key={i.invoice_id}>
                    <TableCell className="text-xs">{i.provider_name || "—"}</TableCell>
                    <TableCell className="text-xs">{i.invoice_number || "—"}</TableCell>
                    <TableCell className="text-xs">{i.participant_name || "—"}</TableCell>
                    <TableCell className="text-xs">{i.budget_category || <span className="text-muted-foreground">Not charged</span>}</TableCell>
                    <TableCell className="text-xs text-right tabular-nums">{money(i.amount)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Participant NDIS numbers are shown masked on remittances, because this document goes to a third party.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpenBatch(null)}>Close</Button>
            <Button disabled={batchItems.length === 0} onClick={() => openBatch && downloadRemittance(openBatch, batchItems)}>
              <Download className="h-4 w-4 mr-1" /> Download CSV
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Mark paid */}
      <Dialog open={!!payBatch} onOpenChange={(o) => { if (!o) { setPayBatch(null); setReference(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Record the payment</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-sm">
              Confirm you have transferred <span className="font-medium">{money(payBatch?.total_amount)}</span> for{" "}
              {payBatch?.item_count} invoice{payBatch?.item_count === 1 ? "" : "s"} in {payBatch?.batch_number}.
            </p>
            <div>
              <Label className="text-xs">Bank transfer reference</Label>
              <Input className="h-9" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="So the payment can be traced later" />
            </div>
            {num(payBatch?.lines_without_budget_category) > 0 && (
              <p className="text-[12px] text-warning-emphasis flex items-start gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                {payBatch?.lines_without_budget_category} of these invoices have no budget category, so they will be paid
                but not charged against any participant's plan.
              </p>
            )}
            <p className="text-[11px] text-muted-foreground">
              This marks the invoices paid and moves the amounts from committed to spent on the participants' budgets. It cannot be undone.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPayBatch(null)}>Cancel</Button>
            <Button disabled={!reference.trim() || markPaid.isPending} onClick={() => markPaid.mutate()}>
              {markPaid.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Confirm paid
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** One payable invoice. Split out so each row can load its participant's budget categories lazily. */
function PayableLine({
  row, checked, bucketId, onToggle, onBucket,
}: {
  row: PayableRow;
  checked: boolean;
  bucketId: string;
  onToggle: (v: boolean) => void;
  onBucket: (v: string) => void;
}) {
  const { data: cats = [], error: catsError } = useQuery({
    queryKey: ["entity_participant_budget", row.participant_id],
    queryFn: async () => {
      const { data, error } = await dbRpc<BudgetRow[]>("get_entity_participant_budget", { _participant_id: row.participant_id });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: checked,
  });

  const options = useMemo(
    () => cats.map((c) => ({ id: c.bucket_id, name: c.category_name, remaining: c.remaining })),
    [cats],
  );

  return (
    <TableRow className={checked ? "bg-muted/40" : undefined}>
      <TableCell className="py-2"><Checkbox checked={checked} onCheckedChange={(v) => onToggle(!!v)} /></TableCell>
      <TableCell className="py-2 text-xs">
        {row.provider_name || "—"}
        {row.provider_affiliated && (
          <Badge variant="outline" className="ml-1 text-[10px] border-warning text-warning-emphasis">
            <AlertTriangle className="h-3 w-3 mr-0.5" /> Affiliated
          </Badge>
        )}
      </TableCell>
      <TableCell className="py-2 text-xs">{row.participant_name || "—"}</TableCell>
      <TableCell className="py-2 text-xs">
        {row.invoice_number || "—"}
        {row.due_date && <span className="block text-[10px] text-muted-foreground">due {format(parseISO(row.due_date), "d MMM")}</span>}
      </TableCell>
      <TableCell className="py-2 text-xs">
        {!checked ? (
          <span className="text-muted-foreground">{row.suggested_bucket_name || "Select to choose"}</span>
        ) : catsError ? (
          <span className="text-destructive">Couldn’t load budgets</span>
        ) : (
          <Select value={bucketId} onValueChange={onBucket}>
            <SelectTrigger className="h-7 text-xs w-44"><SelectValue placeholder="Not charged to a budget" /></SelectTrigger>
            <SelectContent>
              {options.map((o) => (
                <SelectItem key={o.id} value={o.id}>
                  {o.name} · {money(o.remaining)} left
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </TableCell>
      <TableCell className="py-2 text-xs text-right tabular-nums">{money(row.total)}</TableCell>
    </TableRow>
  );
}
