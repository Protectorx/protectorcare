/**
 * Payroll corrections, mismatch flags and server-calculated shift pay review.
 *
 * Once a run is approved its entries are locked in the database (trg_payroll_entry_lock /
 * trg_payroll_run_lock). The only way to change them is correct_payroll_entry — manager,
 * company_admin or platform_admin, with a required reason — which records who/when/why and the
 * before/after values in payroll_entry_corrections:
 *   - approved (unpaid) run → corrected in place,
 *   - paid run → history is not edited; the difference becomes a pending adjustment that the next
 *     draft pay run picks up (apply_payroll_adjustments).
 * Anyone who notices a mismatch can flag an entry (staff on any entry, a worker on their own);
 * flags show here for managers and are resolved by a correction or dismissed with a note.
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { AlertTriangle, Flag, History, Loader2, PencilLine, RefreshCw } from "lucide-react";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { formatDate, formatDateTime } from "@/lib/display-format";

const MIN_REASON = 10;
const money = (n: unknown) => `$${Number(n ?? 0).toFixed(2)}`;
const signed = (n: unknown) => { const v = Number(n ?? 0); return `${v >= 0 ? "+" : "−"}$${Math.abs(v).toFixed(2)}`; };

/** Managers, company admins and platform admins may correct payroll (mirrors is_tenant_staff). */
export function useCanCorrectPayroll(): boolean {
  const { hasRole } = useAuth();
  return hasRole("manager") || hasRole("company_admin") || hasRole("platform_admin");
}

export interface PayrollEntryLike {
  id: string;
  employee_id: string;
  gross_pay: number | string;
  tax_amount: number | string;
  super_amount: number | string;
  net_pay: number | string;
  total_hours: number | string;
  overtime_hours: number | string;
  employees?: { full_name?: string | null; user_id?: string | null } | null;
}
export interface PayrollRunLike { id: string; run_number: string; status: string }

interface CorrectionRow {
  id: string; payroll_run_id: string; payroll_entry_id: string; employee_id: string; kind: "in_place" | "next_run_adjustment";
  run_status_at_correction: string; reason: string;
  before_values: Record<string, number>; after_values: Record<string, number>;
  delta_gross: number; delta_net: number; corrected_by: string; corrected_at: string;
  adjustment_status: "pending" | "applied" | null; applied_run_id: string | null;
  bill_warnings: Array<{ bill_type: string; problem: string; invoice_number?: string; status?: string; expected_total?: number; recorded_total?: number }>;
}
interface FlagRow {
  id: string; payroll_entry_id: string; employee_id: string; source: "staff" | "worker"; note: string;
  raised_by: string; raised_at: string; status: "open" | "resolved" | "dismissed";
  resolved_by: string | null; resolved_at: string | null; resolution_note: string | null;
}

function useProfileNames(ids: string[]) {
  const key = [...new Set(ids.filter(Boolean))].sort();
  return useQuery({
    queryKey: ["payroll_people", key],
    enabled: key.length > 0,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("profiles").select("id, full_name").in("id", key);
      if (error) throw error;
      return new Map<string, string>(((data ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name || "Unnamed user"]));
    },
  });
}

const billWarningText = (w: CorrectionRow["bill_warnings"][number]) =>
  w.problem === "missing"
    ? `the ${w.bill_type.replace(/_/g, " ")} bill is missing (expected ${money(w.expected_total)})`
    : `${w.invoice_number ?? "the " + w.bill_type.replace(/_/g, " ") + " bill"} is ${w.status} and still shows ${money(w.recorded_total)} — adjust it to ${money(w.expected_total)} in Finance`;

// ─── Correct entry ──────────────────────────────────────────────────────────────────────────────
export function CorrectEntryDialog({
  open, onOpenChange, entry, run, flagId,
}: {
  open: boolean; onOpenChange: (o: boolean) => void;
  entry: PayrollEntryLike | null; run: PayrollRunLike | null; flagId?: string | null;
}) {
  const qc = useQueryClient();
  const [vals, setVals] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const init = useMemo(() => entry ? {
    gross: String(Number(entry.gross_pay).toFixed(2)), tax: String(Number(entry.tax_amount).toFixed(2)),
    super: String(Number(entry.super_amount).toFixed(2)), net: String(Number(entry.net_pay).toFixed(2)),
    hours: String(Number(entry.total_hours).toFixed(2)), ot: String(Number(entry.overtime_hours).toFixed(2)),
  } : {}, [entry]);
  const v = (k: string) => vals[k] ?? init[k as keyof typeof init] ?? "";
  const paid = run?.status === "paid";

  const mutation = useMutation({
    mutationFn: async () => {
      if (!entry) throw new Error("No entry selected");
      const num = (k: string, label: string) => {
        const n = Number(v(k));
        if (v(k).trim() === "" || !Number.isFinite(n) || n < 0) throw new Error(`${label} must be a number of 0 or more`);
        return n;
      };
      const args = {
        _entry_id: entry.id, _reason: reason.trim(),
        _gross_pay: num("gross", "Gross"), _tax_amount: num("tax", "Tax"), _super_amount: num("super", "Super"),
        _net_pay: num("net", "Net"), _total_hours: num("hours", "Hours"), _overtime_hours: num("ot", "Overtime hours"),
        _flag_id: flagId ?? null,
      };
      const { data, error } = await dbRpc<{ kind: string; bill_warnings: CorrectionRow["bill_warnings"] }>("correct_payroll_entry", args);
      if (error) throw new Error(error.message);
      if (!data) throw new Error("The correction returned no result");
      return data;
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["payroll_entries"] });
      qc.invalidateQueries({ queryKey: ["payroll_runs"] });
      qc.invalidateQueries({ queryKey: ["payroll_corrections"] });
      qc.invalidateQueries({ queryKey: ["payroll_flags"] });
      qc.invalidateQueries({ queryKey: ["super_records"] });
      if (res.kind === "next_run_adjustment") {
        toast.success("Correction recorded — the difference will be paid in the next pay run", {
          description: "This run is already paid, so its figures were not changed.",
        });
      } else {
        toast.success("Entry corrected and recorded in the audit trail");
      }
      for (const w of res.bill_warnings ?? []) toast.warning(`Finance: ${billWarningText(w)}`, { duration: 15000 });
      setVals({}); setReason("");
      onOpenChange(false);
    },
    onError: (e: Error) => toast.error(`Correction not saved: ${e.message}`),
  });

  const fields: Array<[string, string]> = [["gross", "Gross"], ["tax", "Tax (PAYG)"], ["super", "Super"], ["net", "Net"], ["hours", "Hours"], ["ot", "Overtime hours"]];
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { setVals({}); setReason(""); } onOpenChange(o); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><PencilLine className="h-5 w-5 text-primary" />Correct entry — {entry?.employees?.full_name || "worker"}</DialogTitle>
          <DialogDescription>
            {run?.run_number} is {run?.status}. {paid
              ? "It has been paid, so its figures stay as they are: the difference is recorded as an adjustment and added to this worker's next pay run."
              : "The entry is corrected in place before payment."} Who, when, why and the before/after values are recorded.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {fields.map(([k, label]) => (
              <div key={k} className="space-y-1">
                <Label htmlFor={`corr-${k}`} className="text-xs">{label}</Label>
                <Input id={`corr-${k}`} type="number" min="0" step="0.01" value={v(k)} onChange={(e) => setVals((s) => ({ ...s, [k]: e.target.value }))} />
                <p className="text-[11px] text-muted-foreground">was {init[k as keyof typeof init]}</p>
              </div>
            ))}
          </div>
          <div className="space-y-1">
            <Label htmlFor="corr-reason">Reason (required)</Label>
            <Textarea id="corr-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder="What was wrong and how you confirmed it, e.g. 'Tuesday 2h missing from attendance — confirmed against the roster'" />
            <p className="text-[11px] text-muted-foreground">{reason.trim().length}/{MIN_REASON} characters minimum</p>
          </div>
          <Button className="w-full" onClick={() => mutation.mutate()} disabled={mutation.isPending || reason.trim().length < MIN_REASON || !entry}>
            {mutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {paid ? "Record correction for next pay run" : "Correct entry"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Flag a mismatch ────────────────────────────────────────────────────────────────────────────
export function FlagEntryDialog({
  open, onOpenChange, entryId, who,
}: { open: boolean; onOpenChange: (o: boolean) => void; entryId: string | null; who?: string | null }) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const mutation = useMutation({
    mutationFn: async () => {
      if (!entryId) throw new Error("No entry selected");
      const { error } = await dbRpc<string>("flag_payroll_entry", { _entry_id: entryId, _note: note.trim() });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["payroll_flags"] });
      toast.success("Mismatch flagged — a manager has been notified");
      setNote(""); onOpenChange(false);
    },
    onError: (e: Error) => toast.error(`Flag not saved: ${e.message}`),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) setNote(""); onOpenChange(o); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Flag className="h-5 w-5 text-warning-emphasis" />Report a pay mismatch{who ? ` — ${who}` : ""}</DialogTitle>
          <DialogDescription>Describe what looks wrong. A manager reviews it and either corrects the pay or explains why it is right.</DialogDescription>
        </DialogHeader>
        <Textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. My Saturday shift on the 14th is missing" />
        <p className="text-[11px] text-muted-foreground">{note.trim().length}/{MIN_REASON} characters minimum</p>
        <Button onClick={() => mutation.mutate()} disabled={mutation.isPending || note.trim().length < MIN_REASON || !entryId}>
          {mutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Send to manager
        </Button>
      </DialogContent>
    </Dialog>
  );
}

// ─── Run panel: open flags + correction audit trail ─────────────────────────────────────────────
export function RunCorrectionsPanel({
  run, entries, onCorrect,
}: {
  run: PayrollRunLike; entries: PayrollEntryLike[];
  onCorrect: (entry: PayrollEntryLike, flagId: string | null) => void;
}) {
  const qc = useQueryClient();
  const canCorrect = useCanCorrectPayroll();
  const { user } = useAuth();
  const locked = run.status !== "draft";
  // A manager/admin on the payroll cannot correct (or close a flag on) their own pay — the server refuses too.
  const isOwnEntry = (entryId: string) => !!user?.id && entryById.get(entryId)?.employees?.user_id === user.id;
  const [dismiss, setDismiss] = useState<{ flag: FlagRow; note: string } | null>(null);

  const corrections = useQuery({
    queryKey: ["payroll_corrections", run.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("payroll_entry_corrections").select("*")
        .or(`payroll_run_id.eq.${run.id},applied_run_id.eq.${run.id}`).order("corrected_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as CorrectionRow[];
    },
  });
  const flags = useQuery({
    queryKey: ["payroll_flags", run.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("payroll_entry_flags").select("*")
        .eq("payroll_run_id", run.id).order("raised_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as FlagRow[];
    },
  });
  const people = useProfileNames([
    ...(corrections.data ?? []).map((c) => c.corrected_by),
    ...(flags.data ?? []).flatMap((f) => [f.raised_by, f.resolved_by ?? ""]),
  ]);
  const nameOf = (id: string | null) => (id && people.data?.get(id)) || (people.isError ? "user " + (id ?? "").slice(0, 8) : "…");
  const entryById = new Map(entries.map((e) => [e.id, e]));
  const nameByEmployee = new Map(entries.map((e) => [e.employee_id, e.employees?.full_name || null]));
  const workerOf = (entryId: string, employeeId?: string) =>
    entryById.get(entryId)?.employees?.full_name || (employeeId && nameByEmployee.get(employeeId)) || "a worker";

  const dismissMutation = useMutation({
    mutationFn: async ({ flag, note }: { flag: FlagRow; note: string }) => {
      const { error } = await dbRpc("dismiss_payroll_entry_flag", { _flag_id: flag.id, _note: note.trim() });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["payroll_flags"] }); toast.success("Flag dismissed"); setDismiss(null); },
    onError: (e: Error) => toast.error(`Flag not dismissed: ${e.message}`),
  });

  const openFlags = (flags.data ?? []).filter((f) => f.status === "open");
  const closedFlags = (flags.data ?? []).filter((f) => f.status !== "open");

  return (
    <div className="space-y-4">
      {/* Open mismatch flags */}
      <div>
        <h4 className="text-sm font-semibold flex items-center gap-2 mb-2"><Flag className="h-4 w-4 text-warning-emphasis" />Mismatch flags</h4>
        {flags.isLoading ? <p className="text-xs text-muted-foreground"><Loader2 className="h-3 w-3 inline animate-spin mr-1" />Loading flags…</p>
          : flags.isError ? <p className="text-xs text-destructive">Flags could not be loaded: {(flags.error as Error).message}</p>
          : openFlags.length === 0 ? <p className="text-xs text-muted-foreground">No open flags on this run.</p>
          : (
            <div className="space-y-2">
              {openFlags.map((f) => (
                <div key={f.id} className="rounded-md border border-warning/30 bg-warning/10 p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{workerOf(f.payroll_entry_id)}</span>
                    <span className="text-xs text-muted-foreground">raised by {nameOf(f.raised_by)} ({f.source}) · {formatDateTime(f.raised_at)}</span>
                  </div>
                  <p className="mt-1">{f.note}</p>
                  {canCorrect && isOwnEntry(f.payroll_entry_id) && (
                    <p className="mt-1 text-[11px] text-muted-foreground">This flag is on your own pay — another manager or admin has to correct or dismiss it.</p>
                  )}
                  {canCorrect && !isOwnEntry(f.payroll_entry_id) && (
                    <div className="mt-2 flex gap-2">
                      {locked && entryById.get(f.payroll_entry_id) && (
                        <Button size="sm" className="h-7 text-xs" onClick={() => onCorrect(entryById.get(f.payroll_entry_id)!, f.id)}>
                          <PencilLine className="h-3 w-3 mr-1" />Correct entry
                        </Button>
                      )}
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setDismiss({ flag: f, note: "" })}>Dismiss…</Button>
                    </div>
                  )}
                  {canCorrect && !locked && (
                    <p className="mt-1 text-[11px] text-muted-foreground">This run is still a draft — discard and regenerate it rather than correcting entries.</p>
                  )}
                </div>
              ))}
            </div>
          )}
        {closedFlags.length > 0 && (
          <details className="mt-2 text-xs">
            <summary className="cursor-pointer text-muted-foreground">{closedFlags.length} closed flag(s)</summary>
            <ul className="mt-1 space-y-1">
              {closedFlags.map((f) => (
                <li key={f.id}>{workerOf(f.payroll_entry_id)}: “{f.note}” — {f.status} by {nameOf(f.resolved_by)}{f.resolved_at ? ` · ${formatDateTime(f.resolved_at)}` : ""}{f.resolution_note ? ` — ${f.resolution_note}` : ""}</li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {/* Correction audit trail */}
      <div>
        <h4 className="text-sm font-semibold flex items-center gap-2 mb-2"><History className="h-4 w-4 text-primary" />Corrections (audit trail)</h4>
        {corrections.isLoading ? <p className="text-xs text-muted-foreground"><Loader2 className="h-3 w-3 inline animate-spin mr-1" />Loading corrections…</p>
          : corrections.isError ? <p className="text-xs text-destructive">Corrections could not be loaded: {(corrections.error as Error).message}</p>
          : (corrections.data ?? []).length === 0 ? <p className="text-xs text-muted-foreground">No corrections on this run.</p>
          : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When / who</TableHead><TableHead>Worker</TableHead><TableHead>Type</TableHead>
                    <TableHead className="text-right">Gross</TableHead><TableHead className="text-right">Net</TableHead><TableHead>Reason</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(corrections.data ?? []).map((c) => {
                    const appliedHere = c.applied_run_id === run.id && c.payroll_run_id !== run.id;
                    return (
                      <TableRow key={c.id}>
                        <TableCell className="text-xs whitespace-nowrap">{formatDateTime(c.corrected_at)}<br /><span className="text-muted-foreground">{nameOf(c.corrected_by)}</span></TableCell>
                        <TableCell className="text-xs">{workerOf(c.payroll_entry_id, c.employee_id)}</TableCell>
                        <TableCell className="text-xs">
                          {c.kind === "in_place" ? <Badge variant="outline">corrected before payment</Badge>
                            : appliedHere ? <Badge variant="secondary">adjustment paid in this run</Badge>
                            : <Badge variant="secondary">{c.adjustment_status === "applied" ? "added to next run" : "pending — next run"}</Badge>}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums whitespace-nowrap">{money(c.before_values?.gross_pay)} → {money(c.after_values?.gross_pay)}<br /><span className="text-muted-foreground">{signed(c.delta_gross)}</span></TableCell>
                        <TableCell className="text-right text-xs tabular-nums whitespace-nowrap">{money(c.before_values?.net_pay)} → {money(c.after_values?.net_pay)}<br /><span className="text-muted-foreground">{signed(c.delta_net)}</span></TableCell>
                        <TableCell className="text-xs max-w-[16rem]">
                          {c.reason}
                          {(c.bill_warnings ?? []).map((w, i) => <p key={i} className="text-warning-emphasis mt-1">Finance: {billWarningText(w)}</p>)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
      </div>

      <Dialog open={!!dismiss} onOpenChange={(o) => { if (!o) setDismiss(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Dismiss flag</DialogTitle>
            <DialogDescription>Explain why no correction is needed. The note is kept with the flag.</DialogDescription>
          </DialogHeader>
          <Textarea rows={3} value={dismiss?.note ?? ""} onChange={(e) => setDismiss((d) => d && { ...d, note: e.target.value })} />
          <Button onClick={() => dismiss && dismissMutation.mutate(dismiss)} disabled={!dismiss || dismiss.note.trim().length < MIN_REASON || dismissMutation.isPending}>
            {dismissMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Dismiss flag
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Counts of open flags per entry for a run — for the per-row badge. */
export function useOpenFlagCounts(runId: string | null) {
  return useQuery({
    queryKey: ["payroll_flags", runId, "open-counts"],
    enabled: !!runId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("payroll_entry_flags").select("payroll_entry_id")
        .eq("payroll_run_id", runId!).eq("status", "open");
      if (error) throw error;
      const m = new Map<string, number>();
      for (const r of (data ?? []) as { payroll_entry_id: string }[]) m.set(r.payroll_entry_id, (m.get(r.payroll_entry_id) ?? 0) + 1);
      return m;
    },
  });
}

/** Pending adjustments (from paid runs) that the next draft run will pick up. */
export function usePendingAdjustments(tenantId: string | null | undefined) {
  return useQuery({
    queryKey: ["payroll_corrections", "pending", tenantId],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("payroll_entry_corrections").select("id, delta_gross, delta_net")
        .eq("tenant_id", tenantId!).eq("kind", "next_run_adjustment").eq("adjustment_status", "pending");
      if (error) throw error;
      const rows = (data ?? []) as { id: string; delta_gross: number; delta_net: number }[];
      return { count: rows.length, gross: rows.reduce((s, r) => s + Number(r.delta_gross), 0), net: rows.reduce((s, r) => s + Number(r.delta_net), 0) };
    },
  });
}

// ─── Discard a draft run ────────────────────────────────────────────────────────────────────────
export function DiscardDraftDialog({
  open, onOpenChange, run, onDiscarded,
}: { open: boolean; onOpenChange: (o: boolean) => void; run: PayrollRunLike | null; onDiscarded: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const mutation = useMutation({
    mutationFn: async () => {
      if (!run) throw new Error("No run selected");
      const { data, error } = await dbRpc<{ entries: number; adjustments_released: number }>("discard_payroll_run_draft", { _run_id: run.id, _reason: reason.trim() });
      if (error) throw new Error(error.message);
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["payroll_runs"] });
      qc.invalidateQueries({ queryKey: ["super_records"] });
      qc.invalidateQueries({ queryKey: ["payroll_corrections"] });
      toast.success(`Draft ${run?.run_number} discarded — its hours, reimbursements and adjustments are available to the next run`);
      setReason(""); onOpenChange(false); onDiscarded();
    },
    onError: (e: Error) => toast.error(`Draft not discarded: ${e.message}`),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) setReason(""); onOpenChange(o); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Discard draft {run?.run_number}?</DialogTitle>
          <DialogDescription>Use this when the draft is wrong (e.g. hours that could not be priced, now fixed). Nobody has been paid from a draft. Generate a new run afterwards.</DialogDescription>
        </DialogHeader>
        <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this draft is being discarded" />
        <Button variant="destructive" onClick={() => mutation.mutate()} disabled={mutation.isPending || reason.trim().length < MIN_REASON}>
          {mutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Discard draft
        </Button>
      </DialogContent>
    </Dialog>
  );
}

// ─── Shift pay (server-calculated) ──────────────────────────────────────────────────────────────
export interface ShiftPayRow {
  id: string; shift_id: string; employee_id: string; hours_worked: number; hourly_rate: number; pay_amount: number;
  billable_amount: number; schads_level: number | null; penalty_type: string | null; penalty_multiplier: number | null;
  loading_amount: number | null; overtime_hours: number | null; overtime_amount: number | null; allowance_amount: number | null;
  pay_status: "calculated" | "needs_review" | null; review_reason: string | null; hours_source: string | null;
  calc_breakdown: string | null; min_engagement_topup_hours: number | null; calculated_at: string | null;
  employees?: { full_name?: string | null } | null; client_shifts?: { shift_date?: string | null } | null;
}

const REVIEW_REASON: Record<string, string> = {
  no_schads_level: "worker has no SCHADS classification",
  no_award_rate: "no award rate for the worker's classification on the shift date",
  provisional_legacy_rate: "only a provisional legacy rate matched",
  no_hours_recorded: "no attendance and no rostered times",
  calculation_error: "the calculation failed",
};

export function ShiftPayTable({ rows, isLoading, error }: { rows: ShiftPayRow[]; isLoading: boolean; error: Error | null }) {
  const qc = useQueryClient();
  const canRecalc = useCanCorrectPayroll();
  const [busy, setBusy] = useState<string | null>(null);
  const review = rows.filter((r) => r.pay_status === "needs_review");

  const recalc = async (shiftId: string) => {
    setBusy(shiftId);
    try {
      const { data, error: e } = await dbRpc<{ status: string; reason?: string; pay_amount?: number }>("recalculate_shift_pay", { _shift_id: shiftId });
      if (e) throw new Error(e.message);
      if (data?.status === "calculated") toast.success(`Pay calculated: ${money(data.pay_amount)}`);
      else if (data?.status === "needs_review") toast.warning(`Still needs review: ${REVIEW_REASON[data.reason ?? ""] ?? data.reason ?? "unknown reason"}`);
      else toast.info(`Pay not recalculated (${data?.status ?? "no result"})`);
      qc.invalidateQueries({ queryKey: ["shift_pay_records"] });
    } catch (err) {
      toast.error(`Recalculation failed: ${(err as Error).message}`);
    } finally { setBusy(null); }
  };

  return (
    <div>
      {review.length > 0 && (
        <div className="m-4 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm flex gap-2">
          <AlertTriangle className="h-4 w-4 text-warning-emphasis shrink-0 mt-0.5" />
          <div>
            <p className="font-medium">{review.length} completed shift(s) have pay that needs review</p>
            <p className="text-xs text-muted-foreground">No award rate could be determined, so no pay was invented. Fix the worker's SCHADS classification or the award rates, then recalculate.</p>
          </div>
        </div>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Employee</TableHead><TableHead>Shift</TableHead><TableHead>Status</TableHead><TableHead>SCHADS</TableHead>
            <TableHead>Hours</TableHead><TableHead>Rate</TableHead><TableHead>Penalty</TableHead><TableHead>Loading</TableHead><TableHead>OT</TableHead>
            <TableHead className="text-right">Pay</TableHead><TableHead className="text-right">Billable</TableHead><TableHead className="text-right">Margin</TableHead>
            {canRecalc && <TableHead></TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading ? (
            <TableRow><TableCell colSpan={13} className="text-center py-8"><Loader2 className="h-5 w-5 animate-spin mx-auto text-muted-foreground" /></TableCell></TableRow>
          ) : error ? (
            <TableRow><TableCell colSpan={13} className="text-center py-8 text-destructive">Shift pay could not be loaded: {error.message}</TableCell></TableRow>
          ) : rows.length === 0 ? (
            <TableRow><TableCell colSpan={13} className="text-center py-8 text-muted-foreground">No shift pay yet — it is calculated on the server when a shift is completed.</TableCell></TableRow>
          ) : rows.map((r) => {
            const needs = r.pay_status === "needs_review";
            const margin = Number(r.billable_amount || 0) - Number(r.pay_amount || 0);
            return (
              <TableRow key={r.id} className={needs ? "bg-warning/5" : undefined}>
                <TableCell className="font-medium">{r.employees?.full_name || "—"}</TableCell>
                <TableCell className="text-xs whitespace-nowrap">{r.client_shifts?.shift_date ? formatDate(r.client_shifts.shift_date) : "—"}</TableCell>
                <TableCell>
                  {needs
                    ? <Badge variant="outline" className="border-warning text-warning-emphasis" title={r.review_reason ?? undefined}>Needs review — {REVIEW_REASON[r.review_reason ?? ""] ?? (r.review_reason ?? "").replace(/_/g, " ")}</Badge>
                    : <Badge variant="outline" title={r.calc_breakdown ?? undefined}>Calculated{r.hours_source ? ` · ${r.hours_source.replace(/_/g, " ")}` : ""}</Badge>}
                </TableCell>
                <TableCell>{r.schads_level ? <Badge variant="outline">L{r.schads_level}</Badge> : <span className="text-muted-foreground text-xs">—</span>}</TableCell>
                <TableCell>{Number(r.hours_worked).toFixed(2)}h{Number(r.min_engagement_topup_hours) > 0 ? <span className="text-xs text-muted-foreground"> (+{Number(r.min_engagement_topup_hours).toFixed(2)}h min)</span> : null}</TableCell>
                <TableCell>{needs ? "—" : money(r.hourly_rate)}</TableCell>
                <TableCell>{r.penalty_type && !["weekday", "needs_review"].includes(r.penalty_type) ? <Badge variant="secondary" className="text-xs">{r.penalty_type} ×{Number(r.penalty_multiplier).toFixed(2)}</Badge> : "—"}</TableCell>
                <TableCell>{Number(r.loading_amount) > 0 ? `+${money(r.loading_amount)}` : "—"}</TableCell>
                <TableCell>{Number(r.overtime_hours) > 0 ? <span>{Number(r.overtime_hours).toFixed(1)}h (+{money(r.overtime_amount)})</span> : "—"}</TableCell>
                <TableCell className="text-right font-semibold">{needs ? <span className="text-warning-emphasis">not priced</span> : money(r.pay_amount)}</TableCell>
                <TableCell className="text-right">{money(r.billable_amount)}</TableCell>
                <TableCell className={`text-right font-medium ${needs ? "text-muted-foreground" : margin >= 0 ? "text-success" : "text-destructive"}`}>{needs ? "—" : money(margin)}</TableCell>
                {canRecalc && (
                  <TableCell>
                    <Button variant={needs ? "default" : "ghost"} size="sm" className="h-7 text-xs" disabled={busy === r.shift_id} onClick={() => recalc(r.shift_id)}>
                      {busy === r.shift_id ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <RefreshCw className="h-3 w-3 mr-1" />}Recalculate
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
