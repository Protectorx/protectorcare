import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/EmptyState";
import { toast } from "sonner";
import { FileText, Loader2, Printer, Percent, Undo2, AlertTriangle, Landmark } from "lucide-react";
import HcpTransitionDialog from "@/components/client-management/HcpTransitionDialog";
import { printHtml } from "@/lib/print-html";
import {
  endedMonths, currentMonth, statementState, isOverdue, blockerText, overviewSummary, emailOutcome, RATE_BASIS, basisLabel,
  sahStatementError, carriedToNext, validAmount, sydneyToday, type StatementOverviewRow,
} from "@/lib/sah-statements";

// Support at Home monthly statements (program manual ch. 17) and participant contribution invoices. Everything is
// made on the server: sah_statement_overview lists the month, sah_statement_preview shows exactly what would be
// issued (figures, blockers and HTML), sah_issue_monthly_statement issues it, raises the contribution invoice and
// emails it. Each participant's own contribution rates (Services Australia notices) and contribution adjustments
// (e.g. refunds) are recorded here too. Managers and administrators only.

const fmtAud = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const money = (n: unknown) => (n == null || n === "" ? "—" : fmtAud.format(Number(n)));
const monthLabel = (m: string) => new Date(`${m}T00:00:00`).toLocaleDateString("en-AU", { month: "long", year: "numeric" });
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

interface Preview {
  html: string;
  totals: { contribution: number; subsidy: number; adjustments: number; to_invoice: number };
  blockers: { unclaimed_services: number; unpriced_lines: number; lines_need_reprice: number; charging_start_not_set?: boolean; before_charging_start?: boolean };
  warnings: { rejected_lines: number; sent_lines_mismatch: number; services_awaiting_approval: number };
  issued: { id: string; issued_at: string; invoice_id: string | null } | null;
}

interface RateRow {
  id: string;
  effective_from: string;
  effective_to: string | null;
  independence_percent: number;
  everyday_living_percent: number;
  basis: string;
  reference: string | null;
}

export default function SahStatementsTab() {
  const { tenant, hasRole } = useAuth();
  const tenantId = tenant?.id;
  const isStaff = hasRole("company_admin") || hasRole("platform_admin") || hasRole("manager");
  const qc = useQueryClient();
  // Ended months; the current month is offered for a final statement only (services have stopped).
  const thisMonth = useMemo(() => currentMonth(sydneyToday()), []);
  const months = useMemo(() => [thisMonth, ...endedMonths(sydneyToday(), 12)], [thisMonth]);
  const [month, setMonth] = useState(months[1]);
  const finalOnly = month === thisMonth;

  const [previewFor, setPreviewFor] = useState<StatementOverviewRow | null>(null);
  const [finalStatement, setFinalStatement] = useState(false);
  const [sendEmail, setSendEmail] = useState(true);
  const [ratesFor, setRatesFor] = useState<StatementOverviewRow | null>(null);
  const [adjustFor, setAdjustFor] = useState<StatementOverviewRow | null>(null);
  const [hcpFor, setHcpFor] = useState<StatementOverviewRow | null>(null);

  // The month from which statements charge contributions: set once, before the first statement.
  const settings = useQuery({
    queryKey: ["sah-statement-settings", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("sah_statement_settings").select("charging_from").eq("tenant_id", tenantId!).maybeSingle();
      if (error) throw error;
      const { count, error: countError } = await dbUntyped.from("sah_monthly_statements").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId!);
      if (countError) throw countError;
      return { chargingFrom: (data as { charging_from?: string } | null)?.charging_from ?? null, locked: (count ?? 0) > 0 };
    },
    enabled: !!tenantId && isStaff,
  });
  const [startMonth, setStartMonth] = useState<string>("");
  const setStart = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("sah_set_contribution_charging_start", { _from: startMonth });
      if (error) throw new Error(sahStatementError(error.message));
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sah-statement-settings"] });
      qc.invalidateQueries({ queryKey: ["sah-statement-overview"] });
      toast.success("Charging start saved");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const overview = useQuery({
    queryKey: ["sah-statement-overview", tenantId, month],
    queryFn: async () => {
      const { data, error } = await dbRpc<StatementOverviewRow[]>("sah_statement_overview", { _month: month });
      if (error) throw new Error(sahStatementError(error.message));
      return data ?? [];
    },
    enabled: !!tenantId && isStaff,
  });
  const rows = overview.data ?? [];
  const summary = overviewSummary(rows);
  const today = todayIso();

  const preview = useQuery({
    queryKey: ["sah-statement-preview", previewFor?.client_id, month, finalStatement],
    queryFn: async () => {
      const { data, error } = await dbRpc<Preview>("sah_statement_preview", {
        _client_id: previewFor!.client_id, _month: month, _final: finalStatement,
      });
      if (error) throw new Error(sahStatementError(error.message));
      return data!;
    },
    enabled: !!previewFor,
  });

  const issueMut = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc<{ invoice_number: string | null; invoice_total: number; emailed_to: string | null; email_skipped_reason: string | null }>(
        "sah_issue_monthly_statement",
        { _client_id: previewFor!.client_id, _month: month, _final: finalStatement, _send_email: sendEmail,
          _expected_total: preview.data ? Number(preview.data.totals.to_invoice) : null });
      if (error) throw new Error(sahStatementError(error.message));
      return data!;
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["sah-statement-overview"] });
      qc.invalidateQueries({ queryKey: ["sah-statement-preview"] });
      const bits = [`Statement issued for ${previewFor?.client_name}`];
      bits.push(r.invoice_number ? `invoice ${r.invoice_number} for ${money(r.invoice_total)}` : "nothing to invoice");
      const said = emailOutcome(r);
      if (said) bits.push(said);
      toast.success(bits.join(" · "));
      setPreviewFor(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const printIssued = async (statementId: string) => {
    const { data, error } = await dbRpc<string>("sah_monthly_statement_html", { _statement_id: statementId });
    if (error || !data) { toast.error(sahStatementError(error?.message)); return; }
    await printHtml(data);
  };

  if (!isStaff) {
    return <div className="p-4 text-sm text-muted-foreground">Support at Home statements are managed by managers and administrators.</div>;
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2"><FileText className="h-5 w-5 text-primary" /> Support at Home statements</h2>
          <p className="text-sm text-muted-foreground max-w-2xl">
            Each participant's monthly statement: funding, services with their price and government subsidy, care management,
            their contributions and any adjustments. Issuing it raises the contribution invoice and emails the statement.
            A month's statement is due by the last day of the following month.
          </p>
        </div>
        <div className="w-56">
          <Label>Month</Label>
          <Select value={month} onValueChange={setMonth}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{months.map((m) => <SelectItem key={m} value={m}>{monthLabel(m)}{m === thisMonth ? " (final statements only)" : ""}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>

      {settings.data && (
        settings.data.chargingFrom ? (
          <div className="text-sm text-muted-foreground">
            Statements charge contributions for services from <strong>{monthLabel(settings.data.chargingFrom)}</strong>
            {settings.data.locked ? " (fixed now that statements have been issued)." : "."}
          </div>
        ) : (
          <div role="alert" className="rounded-lg border border-warning/15 bg-warning/15 p-3 text-sm flex flex-wrap items-end gap-3">
            <div className="max-w-xl">
              <strong>Choose the month statements start charging contributions from.</strong> Contributions for services before it
              are treated as invoiced already (outside these statements) and are never charged here. It cannot change once a
              statement has been issued.
            </div>
            <div className="w-48">
              <Select value={startMonth} onValueChange={setStartMonth}>
                <SelectTrigger><SelectValue placeholder="Month" /></SelectTrigger>
                <SelectContent>{months.slice(1).map((m) => <SelectItem key={m} value={m}>{monthLabel(m)}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <Button size="sm" onClick={() => setStart.mutate()} disabled={!startMonth || setStart.isPending}>Save charging start</Button>
          </div>
        )
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { label: "Ready to issue", value: String(summary.ready) },
          { label: "To invoice (ready)", value: money(summary.toInvoice) },
          { label: "Blocked", value: String(summary.blocked) },
          { label: "Issued", value: String(summary.issued) },
        ].map((k) => (
          <Card key={k.label}><CardContent className="pt-4"><p className="text-sm text-muted-foreground">{k.label}</p><p className="text-xl font-bold">{k.value}</p></CardContent></Card>
        ))}
      </div>

      {overview.isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
      ) : overview.isError ? (
        <div className="p-4 text-sm text-destructive">{(overview.error as Error).message}</div>
      ) : rows.length === 0 ? (
        <EmptyState icon={FileText} title="No Support at Home participants" description="Participants with an aged-care segment, or with claims in this month, appear here." />
      ) : (
        <Card className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Participant</TableHead>
                <TableHead className="text-right">Services</TableHead>
                <TableHead className="text-right">Subsidy</TableHead>
                <TableHead className="text-right">Contributions</TableHead>
                <TableHead className="text-right">To invoice</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => {
                const state = statementState(r);
                const blocked = blockerText(r);
                const carried = carriedToNext(r);
                return (
                  <TableRow key={r.client_id}>
                    <TableCell className="font-medium">{r.client_name}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.services}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(r.subsidy)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(r.contribution)}</TableCell>
                    <TableCell className="text-right tabular-nums">{state === "issued" ? "—" : money(r.to_invoice)}</TableCell>
                    <TableCell className="text-xs">
                      {state === "issued" && (
                        <div>
                          <Badge variant="default">{r.statement_id ? "Issued" : "Final issued"}</Badge>{" "}
                          {r.invoice_number && <span className="font-mono">{r.invoice_number}</span>}
                          <div className="text-muted-foreground">{emailOutcome(r)}</div>
                          {r.statement_id && r.final_statement_id && <div className="text-muted-foreground">Final statement issued</div>}
                          {carried != null && <div className="text-warning-emphasis">{money(carried)} changed since: on the next statement</div>}
                        </div>
                      )}
                      {state === "blocked" && <span className="flex items-center gap-1 text-destructive"><AlertTriangle className="h-3 w-3" /> {blocked}</span>}
                      {state === "ready" && <Badge variant={isOverdue(r, today) ? "destructive" : "secondary"}>{isOverdue(r, today) ? `Overdue (due ${r.issue_by})` : `Due by ${r.issue_by}`}</Badge>}
                      {state === "nothing" && <span className="text-muted-foreground">No services this month</span>}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      {r.statement_id && (
                        <Button size="sm" variant="ghost" onClick={() => printIssued(r.statement_id!)} title="Print or save as PDF">
                          <Printer className="h-4 w-4 mr-1" /> View
                        </Button>
                      )}
                      {r.final_statement_id && (
                        <Button size="sm" variant="ghost" onClick={() => printIssued(r.final_statement_id!)} title="Print or save the final statement as PDF">
                          <Printer className="h-4 w-4 mr-1" /> View final
                        </Button>
                      )}
                      {!r.statement_id && !r.final_statement_id && !finalOnly && (
                        <Button size="sm" variant="outline" onClick={() => { setFinalStatement(false); setSendEmail(true); setPreviewFor(r); }}>
                          Preview
                        </Button>
                      )}
                      {(r.statement_id || finalOnly) && !r.final_statement_id && (
                        <Button size="sm" variant="outline" onClick={() => { setFinalStatement(true); setSendEmail(true); setPreviewFor(r); }}
                          title="A final statement, when services have stopped">
                          Final
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => setRatesFor(r)} title="Contribution rates"><Percent className="h-4 w-4" /></Button>
                      <Button size="sm" variant="ghost" onClick={() => setAdjustFor(r)} title="Record an adjustment or refund"><Undo2 className="h-4 w-4" /></Button>
                      <Button size="sm" variant="ghost" onClick={() => setHcpFor(r)} title="Home Care Package transition and unspent funds" aria-label="Home Care Package transition"><Landmark className="h-4 w-4" /></Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      {/* Preview and issue */}
      <Dialog open={!!previewFor} onOpenChange={(o) => { if (!o) setPreviewFor(null); }}>
        <DialogContent className="max-w-4xl">
          <DialogHeader><DialogTitle>{previewFor?.client_name}: {monthLabel(month)}{finalStatement ? " (final statement)" : ""}</DialogTitle></DialogHeader>
          {preview.isLoading ? (
            <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
          ) : preview.isError ? (
            <div className="text-sm text-destructive">{(preview.error as Error).message}</div>
          ) : preview.data ? (
            <div className="space-y-3">
              {(preview.data.blockers.unclaimed_services > 0 || preview.data.blockers.unpriced_lines > 0 || preview.data.blockers.lines_need_reprice > 0) && (
                <div role="alert" className="rounded border border-destructive/30 bg-destructive/10 p-3 text-sm">
                  This statement cannot be issued yet: {blockerText({ ...previewFor!, ...preview.data.blockers })}.
                </div>
              )}
              {(preview.data.blockers.charging_start_not_set || preview.data.blockers.before_charging_start) && (
                <div role="alert" className="rounded border border-destructive/30 bg-destructive/10 p-3 text-sm">
                  {preview.data.blockers.charging_start_not_set
                    ? "Choose the month statements start charging contributions from (at the top of this page) first."
                    : "This month is before the month statements start charging contributions from."}
                </div>
              )}
              {(preview.data.warnings.rejected_lines > 0 || preview.data.warnings.sent_lines_mismatch > 0 || preview.data.warnings.services_awaiting_approval > 0) && (
                <div className="rounded border border-warning/30 bg-warning/10 p-3 text-sm space-y-1">
                  {preview.data.warnings.rejected_lines > 0 && <div>{preview.data.warnings.rejected_lines} rejected claim line(s) in this month are left off the statement.</div>}
                  {preview.data.warnings.services_awaiting_approval > 0 && <div>{preview.data.warnings.services_awaiting_approval} delivered service(s) in this month are not approved yet; they will be charged on a later statement once claimed.</div>}
                  {preview.data.warnings.sent_lines_mismatch > 0 && <div>{preview.data.warnings.sent_lines_mismatch} claim line(s) already sent carry a contribution that differs from the rules on their service date: they are charged as sent; correct them with Services Australia and record an adjustment.</div>}
                </div>
              )}
              <iframe title="Statement preview" sandbox="" srcDoc={preview.data.html} className="w-full h-[50vh] rounded border bg-white" />
              <div className="flex flex-wrap items-center gap-4 text-sm">
                <label className="flex items-center gap-2"><Checkbox checked={sendEmail} onCheckedChange={(v) => setSendEmail(v === true)} /> Email it to the participant</label>
                <label className="flex items-center gap-2"><Checkbox checked={finalStatement} disabled={finalOnly || !!previewFor?.statement_id} onCheckedChange={(v) => setFinalStatement(v === true)} /> Final statement (services have ended)</label>
                <span className="ml-auto">{Number(preview.data.totals.to_invoice) < 0 ? "Credit note on issue" : "Invoice on issue"}: <strong>{money(Math.abs(Number(preview.data.totals.to_invoice)))}</strong></span>
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setPreviewFor(null)}>Cancel</Button>
                <Button
                  onClick={() => issueMut.mutate()}
                  disabled={issueMut.isPending || !!preview.data.issued
                    || preview.data.blockers.unclaimed_services > 0 || preview.data.blockers.unpriced_lines > 0
                    || preview.data.blockers.lines_need_reprice > 0
                    || !!preview.data.blockers.charging_start_not_set || !!preview.data.blockers.before_charging_start}
                >
                  {issueMut.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
                  {preview.data.issued ? "Already issued" : "Issue statement"}
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      {ratesFor && <RatesDialog row={ratesFor} onClose={() => setRatesFor(null)} />}
      {adjustFor && <AdjustmentDialog row={adjustFor} onClose={() => setAdjustFor(null)} />}
      {hcpFor && <HcpTransitionDialog clientId={hcpFor.client_id} clientName={hcpFor.client_name} onClose={() => setHcpFor(null)} />}
    </div>
  );
}

// A participant's contribution rates, dated, as Services Australia notified them.
function RatesDialog({ row, onClose }: { row: StatementOverviewRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ from: "", independence: "", everyday: "", basis: "notice", reference: "" });
  const rates = useQuery({
    queryKey: ["sah-participant-rates", row.client_id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("sah_participant_contribution_rates")
        .select("id, effective_from, effective_to, independence_percent, everyday_living_percent, basis, reference")
        .eq("client_id", row.client_id).order("effective_from", { ascending: false });
      if (error) throw error;
      return (data ?? []) as RateRow[];
    },
  });
  const capped = form.basis === "lifetime_cap_reached";
  const save = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("sah_set_participant_contribution_rate", {
        _client_id: row.client_id, _effective_from: form.from,
        _independence_percent: capped ? 0 : Number(form.independence), _everyday_living_percent: capped ? 0 : Number(form.everyday),
        _basis: form.basis, _reference: form.reference || null,
      });
      if (error) throw new Error(sahStatementError(error.message));
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sah-participant-rates", row.client_id] });
      qc.invalidateQueries({ queryKey: ["sah-statement-overview"] });
      toast.success("Contribution rate recorded");
      setForm({ from: "", independence: "", everyday: "", basis: "notice", reference: "" });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const pctOk = (v: string) => v.trim() !== "" && Number(v) >= 0 && Number(v) <= 100;
  // Remove a rate recorded in error: the period it closed reopens (audited, with the reason).
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const remove = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("sah_delete_participant_contribution_rate", { _rate_id: deleting, _reason: deleteReason.trim() });
      if (error) throw new Error(sahStatementError(error.message));
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sah-participant-rates", row.client_id] });
      qc.invalidateQueries({ queryKey: ["sah-statement-overview"] });
      toast.success("Rate removed");
      setDeleting(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const canSave = !!form.from && (capped || (pctOk(form.independence) && pctOk(form.everyday))) && !save.isPending;

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader><DialogTitle>Contribution rates: {row.client_name}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">
          Enter the rates in the participant's Services Australia notice (enter 5 for 5%). They apply to services delivered
          from the date given, and take precedence over the means-test class table. Clinical supports never carry a contribution.
        </p>
        <Table>
          <TableHeader><TableRow><TableHead>From</TableHead><TableHead>To</TableHead><TableHead className="text-right">Independence</TableHead><TableHead className="text-right">Everyday living</TableHead><TableHead>Basis</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>
            {(rates.data ?? []).length === 0 && <TableRow><TableCell colSpan={6} className="text-sm text-muted-foreground">None recorded: the means-test class table applies.</TableCell></TableRow>}
            {(rates.data ?? []).map((r) => (
              <TableRow key={r.id}>
                <TableCell>{r.effective_from}</TableCell><TableCell>{r.effective_to ?? "—"}</TableCell>
                <TableCell className="text-right">{Number(r.independence_percent)}%</TableCell><TableCell className="text-right">{Number(r.everyday_living_percent)}%</TableCell>
                <TableCell className="text-xs">{basisLabel(r.basis)}{r.reference ? ` (${r.reference})` : ""}</TableCell>
                <TableCell className="text-right">
                  <Button size="sm" variant="ghost" onClick={() => { setDeleting(r.id); setDeleteReason(""); }} title="Remove a rate recorded in error">Remove</Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {deleting && (
          <div className="flex flex-wrap items-end gap-2 rounded border p-2">
            <div className="flex-1 min-w-[220px]"><Label>Why remove this rate?</Label><Input value={deleteReason} onChange={(e) => setDeleteReason(e.target.value)} placeholder="e.g. typed 50 instead of 5" /></div>
            <Button variant="outline" size="sm" onClick={() => setDeleting(null)}>Keep it</Button>
            <Button variant="destructive" size="sm" onClick={() => remove.mutate()} disabled={deleteReason.trim().length < 5 || remove.isPending}>Remove rate</Button>
          </div>
        )}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2 items-end">
          <div><Label>From</Label><Input type="date" value={form.from} onChange={(e) => setForm((f) => ({ ...f, from: e.target.value }))} /></div>
          <div><Label>Independence %</Label><Input type="number" min="0" max="100" step="0.01" disabled={capped} value={capped ? "0" : form.independence} onChange={(e) => setForm((f) => ({ ...f, independence: e.target.value }))} /></div>
          <div><Label>Everyday living %</Label><Input type="number" min="0" max="100" step="0.01" disabled={capped} value={capped ? "0" : form.everyday} onChange={(e) => setForm((f) => ({ ...f, everyday: e.target.value }))} /></div>
          <div className="col-span-2">
            <Label>Basis</Label>
            <Select value={form.basis} onValueChange={(v) => setForm((f) => ({ ...f, basis: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{RATE_BASIS.map((b) => <SelectItem key={b.value} value={b.value}>{b.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="col-span-2 md:col-span-4"><Label>Notice reference</Label><Input value={form.reference} onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))} placeholder="e.g. Services Australia letter dated 12 Oct 2026" /></div>
          <Button onClick={() => save.mutate()} disabled={!canSave}>Record rate</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// A correction to contributions already charged: a refund (negative) or an amount under-charged (positive).
function AdjustmentDialog({ row, onClose }: { row: StatementOverviewRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<"refund" | "charge">("refund");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const value = Number(amount);
  const ok = validAmount(amount) && reason.trim().length >= 5;
  const save = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("sah_record_contribution_adjustment", {
        _claim_id: null, _amount: kind === "refund" ? -value : value, _reason: reason.trim(), _client_id: row.client_id,
      });
      if (error) throw new Error(sahStatementError(error.message));
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sah-statement-overview"] });
      toast.success("Adjustment recorded: it goes on the next statement and contribution invoice");
      onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Adjust contributions: {row.client_name}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">For contributions already charged: for example a refund for personal care delivered from 1 October 2026 that was charged the Independence rate.</p>
        <div className="space-y-3">
          <div>
            <Label>Type</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as "refund" | "charge")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="refund">Refund or credit to the participant</SelectItem><SelectItem value="charge">Amount under-charged</SelectItem></SelectContent>
            </Select>
          </div>
          <div><Label>Amount ($)</Label><Input type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
          <div><Label>Reason</Label><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Shown to the participant on the statement" /></div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={!ok || save.isPending}>Record adjustment</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
