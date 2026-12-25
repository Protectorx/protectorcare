import { orgToday } from "@/lib/org-date";
import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantSettings } from "@/hooks/use-tenant-settings";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { dbRpc } from "@/integrations/supabase/db";
import {
  billBatchErrorText, billingWeekLabel, billingWeekStart, groupRefusals, issueReasonText, payerLabel, summariseBillResults,
  visitLabel, type BillResult, type IssueResult, type RefusalGroup,
} from "@/lib/billing-week";
import { fetchUnbilledCompletedShifts } from "@/lib/unbilled-shifts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { toast } from "sonner";
import { CalendarDays, Clock, FileText, Loader2, Receipt, CheckCircle2, DollarSign, AlertTriangle, Send } from "lucide-react";

function calcHours(start: string, end: string): number {
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  let diff = (eh * 60 + em) - (sh * 60 + sm);
  if (diff < 0) diff += 24 * 60;
  return Math.round((diff / 60) * 100) / 100;
}

/** The columns of a completed client_shifts row (with its embeds) this tab reads. */
type UnbilledShift = {
  id: string;
  client_id: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  unit_price: number | string | null;
  ndis_support_item_number: string | null;
  clients: { name: string | null; email?: string | null } | null;
  employees: { full_name: string | null } | null;
};

export default function ShiftInvoiceGenerator() {
  const { tenant, user } = useAuth();
  const { formatCurrency } = useTenantSettings();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [previewOpen, setPreviewOpen] = useState(false);
  // What the last "Add to weekly invoices" run refused and why (a billing failure included), and how many of its
  // shifts it did add. Kept on screen (a toast fades) until the next run or until dismissed, because each line says
  // what to fix before invoicing again.
  const [lastRun, setLastRun] = useState<{ refusals: RefusalGroup[]; added: number }>({ refusals: [], added: 0 });
  const refusals = lastRun.refusals;
  // Visits whose billing failed in the last run: marked in the list too, next to the ones still waiting.
  const failedIds = useMemo(
    () => new Set(refusals.filter((g) => g.failed).flatMap((g) => g.shifts.map((x) => x.shift_id))),
    [refusals],
  );

  // Completed shifts not yet on a live invoice (their participant's weekly invoice, or a legacy
  // per-shift invoice) — the same rule as server billing and Billing Ops' "Delivered, not yet billed".
  // Not filtered on compliance_status: the worker app never sets it (see lib/unbilled-shifts).
  const { data: unbilled, isLoading, error: loadError, refetch } = useQuery({
    queryKey: ["uninvoiced_shifts", tenant?.id],
    queryFn: async () => {
      const today = orgToday();
      return fetchUnbilledCompletedShifts<UnbilledShift>(tenant!.id, today);
    },
    enabled: !!tenant,
    staleTime: 15_000,
  });
  const completedShifts: UnbilledShift[] = useMemo(() => unbilled?.shifts ?? [], [unbilled]);
  // False only when the scan stopped before the oldest completed shift: then "everything is
  // invoiced" would be a claim nobody checked.
  const scanComplete = unbilled?.complete ?? true;

  // Weekly invoices still in draft: open weeks keep collecting shifts; closed weeks wait to be issued
  // (automatically from Monday 06:00 tenant time, or now with "Issue now").
  type WeeklyDraft = {
    invoice_id: string; participant: string | null; week_start: string; week_end: string; week_closed: boolean;
    auto_issue_at: string; payer_key: string | null; payer_name: string | null; lines: number; total: number;
  };
  const drafts = useQuery({
    queryKey: ["weekly_invoice_drafts", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbRpc<WeeklyDraft[]>("weekly_invoice_drafts");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: !!tenant,
    staleTime: 15_000,
  });
  const closedDrafts = (drafts.data ?? []).filter((d) => d.week_closed);
  const openDrafts = (drafts.data ?? []).filter((d) => !d.week_closed);

  const issueNow = useMutation({
    mutationFn: async (ids: string[]) => {
      const { data, error } = await dbRpc<{ issued: number; not_issued: number; results: IssueResult[] }>("issue_weekly_invoices", { _invoice_ids: ids });
      if (error) throw new Error(error.message);
      if (!data) throw new Error("Issuing returned no result.");
      return data;
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["weekly_invoice_drafts"] });
      qc.invalidateQueries({ queryKey: ["invoices"] });
      const issued = data.results.filter((r) => r.issued);
      for (const r of issued) {
        if (tenant && user) triggerWorkflow("invoice_created", tenant.id, { id: r.invoice_id, invoice_number: r.invoice_number, total: r.total }, user.id);
      }
      if (issued.length > 0) {
        toast.success(`${issued.length} weekly invoice(s) issued`, { description: issued.map((r) => r.invoice_number).filter(Boolean).join(", ") });
      }
      const claimProblems = issued.filter((r) => (r.ndis_claim_errors ?? 0) > 0 || r.pm_review_error);
      if (claimProblems.length > 0) {
        toast.warning("Issued, but some follow-up steps need attention", {
          description: claimProblems.map((r) => `${r.invoice_number}: ${r.pm_review_error ? `plan-manager review — ${r.pm_review_error}` : `${r.ndis_claim_errors} NDIS claim(s) refused (see shift alerts)`}`).join("; "),
          duration: 12000,
        });
      }
      const notIssued = data.results.filter((r) => !r.issued);
      if (notIssued.length > 0) {
        toast.error(`${notIssued.length} invoice(s) were NOT issued`, { description: notIssued.map((r) => issueReasonText(r.reason, r.error)).join("; "), duration: 12000 });
      }
    },
    onError: (e: Error) => toast.error(e.message, { duration: 12000 }),
  });

  // The only rate is the shift's own price (snapshotted from the price guide). A shift with no
  // price is never billed at a made-up rate; it is blocked below until someone prices it.
  const getShiftRate = (s: UnbilledShift): number | null => {
    const unitPrice = Number(s.unit_price);
    return unitPrice > 0 ? unitPrice : null;
  };
  const selectedUnpriced = useMemo(
    () => completedShifts.filter((s) => selected.has(s.id) && getShiftRate(s) === null),
    [completedShifts, selected],
  );

  const toggleSelect = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = () => {
    if (selected.size === completedShifts.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(completedShifts.map((s) => s.id)));
    }
  };

  // Preview: one group per participant per billing week (the server splits further by payer when a
  // participant has more than one funding arrangement in the same week).
  const groupedByClient = useMemo(() => {
    const groups: Record<string, { clientName: string; clientId: string; weekStart: string; shifts: UnbilledShift[] }> = {};
    completedShifts.filter((s) => selected.has(s.id)).forEach((s) => {
      const weekStart = billingWeekStart(s.shift_date);
      const key = `${s.client_id}|${weekStart}`;
      if (!groups[key]) {
        groups[key] = { clientName: s.clients?.name || "Unknown", clientId: s.client_id, weekStart, shifts: [] };
      }
      groups[key].shifts.push(s);
    });
    return groups;
  }, [completedShifts, selected]);

  const totalAmount = useMemo(() => {
    return Object.values(groupedByClient).reduce((total, group) => {
      return total + group.shifts.reduce((sum, s) => {
        const hours = calcHours(s.start_time, s.end_time);
        return sum + hours * (getShiftRate(s) ?? 0);
      }, 0);
    }, 0);
  }, [groupedByClient]);

  // Each selected shift becomes a line on its participant's invoice for that week and payer, through
  // the same server chain as automatic billing (budget debit and remittance per shift; claims and
  // plan-manager review when the week's invoice is issued). Unpriced shifts make the server refuse the
  // whole batch.
  const generateInvoices = useMutation({
    mutationFn: async () => {
      if (!tenant || !user) throw new Error("Not authenticated");
      const ids = Object.values(groupedByClient).flatMap((g) => g.shifts.map((s) => s.id));
      if (ids.length === 0) throw new Error("No shifts selected");
      if (selectedUnpriced.length > 0) {
        throw new Error(`These shifts have no price, so nothing was invoiced: ${selectedUnpriced.map((s) => `${s.clients?.name || "participant"} on ${s.shift_date}`).join("; ")}`);
      }
      const { data, error } = await dbRpc<{ billed: number; not_billed: number; results: BillResult[] }>("bill_selected_shifts", { _shift_ids: ids });
      if (error) throw new Error(billBatchErrorText(error.message));
      // Without the per-shift results nobody knows what was invoiced: never report it as done.
      if (!data || !Array.isArray(data.results)) {
        throw new Error("The server didn't confirm what was invoiced — reload the list to check before invoicing again.");
      }
      return data;
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["invoices"] });
      qc.invalidateQueries({ queryKey: ["uninvoiced_shifts"] });
      qc.invalidateQueries({ queryKey: ["weekly_invoice_drafts"] });
      const { added, already, refused, invoices } = summariseBillResults(data.results);
      setSelected(new Set());
      setPreviewOpen(false);
      if (added.length > 0) {
        const closed = invoices.filter((i) => i.weekClosed).length;
        toast.success(`${added.length} shift(s) added to ${invoices.length} weekly invoice(s)`, {
          description: closed > 0
            ? `${closed} of them are for a week that has already closed — issue them below with "Issue now", or they are issued automatically by the hourly run from 6am on the Monday after the week.`
            : "They are issued automatically after each week closes.",
        });
      }
      if (already.length > 0) toast.info(`${already.length} shift(s) were already invoiced — no duplicate created.`);
      const byId = new Map(completedShifts.map((s) => [s.id, s]));
      const groups = groupRefusals(refused, (id) => {
        const s = byId.get(id);
        return s ? visitLabel(s.clients?.name, s.shift_date) : "a selected shift";
      });
      setLastRun({ refusals: groups, added: added.length });
      if (refused.length > 0) {
        toast.error(`${refused.length} shift(s) were NOT invoiced`, {
          description: groups.length === 1 ? groups[0].text : "See \"Not invoiced\" above the shift list for what to fix.",
          duration: 12000,
        });
      }
    },
    onError: (e: Error) => toast.error(e.message, { duration: 12000 }),
  });

  const weeklyPanel = (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-lg flex items-center gap-2">
          <FileText className="h-5 w-5 text-primary" />
          Weekly invoices in draft
        </CardTitle>
        <CardDescription>
          Each participant gets one invoice per week (Monday–Sunday) for each funding arrangement. Completed shifts are
          added as they are billed; the invoice is numbered and issued after the week closes (automatically from Monday
          6am), or now with "Issue now" once the week has closed.
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        {drafts.isLoading ? (
          <div className="flex items-center justify-center h-20"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
        ) : drafts.error ? (
          <div className="py-6 text-center space-y-2">
            <p className="text-sm font-medium text-destructive">Couldn't load weekly invoices</p>
            <p className="text-xs text-muted-foreground">{(drafts.error as Error).message}</p>
            <Button variant="outline" size="sm" onClick={() => drafts.refetch()}>Try again</Button>
          </div>
        ) : (drafts.data ?? []).length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No weekly invoices are in draft.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Participant</TableHead>
                <TableHead>Week</TableHead>
                <TableHead>Payer</TableHead>
                <TableHead className="text-right">Shifts</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead className="text-right">
                  {closedDrafts.length > 1 && (
                    <Button size="sm" variant="outline" disabled={issueNow.isPending} onClick={() => issueNow.mutate(closedDrafts.map((d) => d.invoice_id))}>
                      Issue all closed ({closedDrafts.length})
                    </Button>
                  )}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...closedDrafts, ...openDrafts].map((d) => (
                <TableRow key={d.invoice_id}>
                  <TableCell className="font-medium">{d.participant || "—"}</TableCell>
                  <TableCell>{billingWeekLabel(d.week_start)}</TableCell>
                  <TableCell>
                    <span className="text-sm">{payerLabel(d.payer_key)}</span>
                    {d.payer_name && <span className="block text-[11px] text-muted-foreground">{d.payer_name}</span>}
                  </TableCell>
                  <TableCell className="text-right">{d.lines}</TableCell>
                  <TableCell className="text-right font-semibold">{formatCurrency(Number(d.total))}</TableCell>
                  <TableCell className="text-right">
                    {d.week_closed ? (
                      <Button size="sm" disabled={issueNow.isPending} onClick={() => issueNow.mutate([d.invoice_id])}>
                        {issueNow.isPending && <Loader2 className="h-3 w-3 mr-1 animate-spin" />}
                        <Send className="h-3 w-3 mr-1" />Issue now
                      </Button>
                    ) : (
                      <Badge variant="outline" className="text-[11px]">
                        Open — issues {new Date(d.auto_issue_at).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
                      </Badge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );

  const refusalPanel = refusals.length > 0 && (
    <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
      <div className="flex items-start justify-between gap-3">
        <p className="font-medium flex items-center gap-1">
          <AlertTriangle className="h-4 w-4" /> Not invoiced — {refusals.reduce((n, g) => n + g.shifts.length, 0)} shift(s)
        </p>
        <Button variant="ghost" size="sm" className="h-7 text-destructive" onClick={() => setLastRun({ refusals: [], added: 0 })}>Dismiss</Button>
      </div>
      <ul className="mt-1 space-y-1.5 list-disc pl-5">
        {refusals.map((g, i) => (
          <li key={`${i}:${g.text}`}>
            {g.text}
            {g.blocker && <span className="block text-xs opacity-80">Shifts: {g.shifts.map((x) => x.label).join("; ")}</span>}
          </li>
        ))}
      </ul>
      {lastRun.added > 0 && (
        <p className="mt-2 text-xs text-foreground">The other {lastRun.added} shift(s) from this run were added to weekly invoices.</p>
      )}
    </div>
  );

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-32">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  if (loadError) {
    return (
      <Card>
        <CardContent className="py-12 text-center space-y-3">
          <AlertTriangle className="h-10 w-10 mx-auto text-destructive" />
          <p className="font-medium">Couldn't load completed shifts</p>
          <p className="text-sm text-muted-foreground">{(loadError as Error).message}</p>
          <Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
        </CardContent>
      </Card>
    );
  }

  if (completedShifts.length === 0) {
    return (
      <div className="space-y-4">
        {refusalPanel}
        <Card>
          <CardContent className="py-12 text-center">
            <CheckCircle2 className="h-10 w-10 mx-auto text-muted-foreground/40 mb-3" />
            {scanComplete ? (
              <>
                <p className="text-muted-foreground font-medium">Every completed shift is on an invoice</p>
                <p className="text-sm text-muted-foreground mt-1">Complete more shifts in Client Management to bill them</p>
              </>
            ) : (
              <>
                <p className="text-muted-foreground font-medium">The {unbilled?.scanned ?? 0} most recent completed shifts are all on an invoice</p>
                <p className="text-sm text-muted-foreground mt-1">Older completed shifts weren't checked here.</p>
              </>
            )}
          </CardContent>
        </Card>
        {weeklyPanel}
      </div>
    );
  }

  const ndisShiftCount = completedShifts.filter((s) => Number(s.unit_price) > 0).length;

  return (
    <div className="space-y-4">
      {refusalPanel}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-lg flex items-center gap-2">
                <CalendarDays className="h-5 w-5 text-primary" />
                Completed Shifts Ready to Invoice
              </CardTitle>
              <CardDescription>
                {completedShifts.length} completed shift(s) not yet on an invoice — {ndisShiftCount} priced.
                {!scanComplete && ` Only the ${unbilled?.scanned ?? 0} most recent completed shifts were checked.`}
                {" "}Selected shifts are added to each participant's invoice for that week, the same as automatic billing. Unpriced shifts can't be invoiced until a price is set.
              </CardDescription>
            </div>
            <div className="flex items-center gap-3">
              <Button
                size="sm"
                disabled={selected.size === 0 || selectedUnpriced.length > 0}
                onClick={() => setPreviewOpen(true)}
              >
                <Receipt className="h-4 w-4 mr-1" />
                Add to weekly invoices ({selected.size})
              </Button>
            </div>
          </div>
          {selectedUnpriced.length > 0 && (
            <div className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
              <p className="font-medium flex items-center gap-1"><AlertTriangle className="h-4 w-4" /> {selectedUnpriced.length} selected shift(s) have no price and can't be invoiced:</p>
              <p className="mt-1">{selectedUnpriced.map((s) => `${s.clients?.name || "participant"} on ${s.shift_date}`).join("; ")}</p>
              <p className="mt-1 text-xs">Set the support item / price on each shift (NDIS price guide), or unselect them.</p>
            </div>
          )}
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    checked={selected.size === completedShifts.length && completedShifts.length > 0}
                    onCheckedChange={selectAll}
                  />
                </TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Client</TableHead>
                <TableHead>Worker</TableHead>
                <TableHead>Support Item</TableHead>
                <TableHead>Time</TableHead>
                <TableHead>Hours</TableHead>
                <TableHead className="text-right">Rate</TableHead>
                <TableHead className="text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {completedShifts.map((s) => {
                const hours = calcHours(s.start_time, s.end_time);
                const rate = getShiftRate(s);
                const amount = rate === null ? null : hours * rate;
                return (
                  <TableRow key={s.id} className={selected.has(s.id) ? "bg-primary/5" : ""}>
                    <TableCell>
                      <Checkbox
                        checked={selected.has(s.id)}
                        onCheckedChange={() => toggleSelect(s.id)}
                      />
                    </TableCell>
                    <TableCell className="font-medium">{s.shift_date}</TableCell>
                    <TableCell>
                      {s.clients?.name || "—"}
                      {failedIds.has(s.id) && (
                        <Badge variant="outline" className="ml-1 text-[10px] border-destructive/40 text-destructive">Billing failed — not invoiced</Badge>
                      )}
                    </TableCell>
                    <TableCell>{s.employees?.full_name || "—"}</TableCell>
                    <TableCell>
                      {s.ndis_support_item_number ? (
                        <Badge variant="outline" className="text-[10px] font-mono">
                          <DollarSign className="h-3 w-3 mr-0.5" />
                          {s.ndis_support_item_number}
                        </Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">Manual</span>
                      )}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {s.start_time} – {s.end_time}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="text-xs">
                        <Clock className="h-3 w-3 mr-1" />
                        {hours}h
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right text-sm">
                      {rate !== null ? (
                        <span className="text-primary font-medium">${rate.toFixed(2)}</span>
                      ) : (
                        <Badge variant="outline" className="text-[10px] border-destructive/40 text-destructive">No price</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right font-semibold">
                      {amount === null ? "—" : formatCurrency(amount)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {weeklyPanel}

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileText className="h-5 w-5 text-primary" />
              Invoice Preview
            </DialogTitle>
            <DialogDescription>
              {selected.size} shift(s) will be added to {Object.keys(groupedByClient).length} participant-week invoice(s), at each shift's own price
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 max-h-[50vh] overflow-y-auto">
            {Object.entries(groupedByClient).map(([groupKey, group]) => {
              const groupTotal = group.shifts.reduce((sum, s) => {
                return sum + calcHours(s.start_time, s.end_time) * (getShiftRate(s) ?? 0);
              }, 0);
              const ndisPricedCount = group.shifts.filter(s => Number(s.unit_price) > 0).length;
              return (
                <Card key={groupKey}>
                  <CardContent className="pt-4 pb-3">
                    <div className="flex items-center justify-between mb-2">
                      <p className="font-semibold">{group.clientName} <span className="text-xs font-normal text-muted-foreground">· week of {billingWeekLabel(group.weekStart)}</span></p>
                      <p className="font-bold text-primary">{formatCurrency(groupTotal)}</p>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {group.shifts.length} shift(s) • {ndisPricedCount} priced
                    </p>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <div className="flex items-center justify-between pt-2 border-t">
            <p className="text-sm text-muted-foreground">
              Estimated total: <span className="font-bold text-foreground">{formatCurrency(totalAmount)}</span>
              <span className="block text-[11px]">From rostered times; each invoice uses the delivered (attendance) hours where recorded.</span>
            </p>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setPreviewOpen(false)}>Cancel</Button>
              <Button onClick={() => generateInvoices.mutate()} disabled={generateInvoices.isPending}>
                {generateInvoices.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                Add to invoices
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
