// SIL reconciliation & claiming — coverage vs the RoC effective on each
// service date. Deltas show both sides of the money; absences resolve to IRSS
// or write-off, never silent redistribution; claims land on the 0138 series
// through the A2-hardened ndis_claims gates.
import { orgToday } from "@/lib/org-date";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { dbUntyped } from "@/integrations/supabase/db";
import { generateSilClaims, loadReconInputs, runReconcile, saveReconciliation, type SilReconRun } from "@/lib/sil-claims";
import { addDays, type ReconKind } from "@/lib/sil-reconcile";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Scale, Loader2, FileCheck2, AlertTriangle } from "lucide-react";
import { REGION_LABEL } from "@/lib/ndis-remoteness";
import { toast } from "sonner";
import { format } from "date-fns";

interface Props {
  tenantId: string;
  houseId: string;
  houseName: string;
  userId?: string;
  residents: Array<{ client_id: string; name: string }>;
  clientName: (id: string) => string;
}

interface ReconRow {
  id: string; period_start: string; period_end: string; status: string;
  created_at: string; summary: Record<string, number> & { dates_without_roc?: string[] };
}

interface AbsenceRow {
  id: string; client_id: string; from_date: string; to_date: string;
  treatment: string; agreement_permits_irss: boolean; reason: string | null;
}

const KIND_LABEL: Record<ReconKind, string> = {
  delivered: "Delivered", gap: "Gap", extra: "Extra (review)",
  absence_irss: "Absence → IRSS", absence_writeoff: "Absence → write-off",
  sleepover: "Sleepover", sleepover_active: "Sleepover active",
};

const lastMonday = (): string => {
  const today = orgToday();
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  const back = dow === 0 ? 13 : dow + 6; // most recent COMPLETED Mon–Sun week
  return addDays(today, -back);
};

export default function SilReconcilePanel({ tenantId, houseId, houseName, userId, residents, clientName }: Props) {
  const qc = useQueryClient();
  const [periodStart, setPeriodStart] = useState(lastMonday());
  const [periodEnd, setPeriodEnd] = useState(addDays(lastMonday(), 6));
  const [run, setRun] = useState<SilReconRun | null>(null);
  const [absOpen, setAbsOpen] = useState(false);
  const [absForm, setAbsForm] = useState({ client_id: "", from_date: "", to_date: "", treatment: "irss", agreement_permits_irss: false, reason: "" });

  const { data: reconRuns = [] } = useQuery({
    queryKey: ["sil_reconciliations", houseId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("sil_reconciliations")
        .select("id, period_start, period_end, status, created_at, summary")
        .eq("house_id", houseId).order("created_at", { ascending: false }).limit(8);
      if (error) throw error;
      return (data ?? []) as ReconRow[];
    },
  });

  const { data: absences = [] } = useQuery({
    queryKey: ["sil_absences", houseId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("sil_absences")
        .select("id, client_id, from_date, to_date, treatment, agreement_permits_irss, reason")
        .eq("house_id", houseId).order("from_date", { ascending: false }).limit(10);
      if (error) throw error;
      return (data ?? []) as AbsenceRow[];
    },
  });

  const reconcile = useMutation({
    mutationFn: async () => {
      const inputs = await loadReconInputs(tenantId, houseId, periodStart, periodEnd);
      return runReconcile(inputs, periodStart, periodEnd);
    },
    onSuccess: (r) => {
      setRun(r);
      if (r.datesWithoutRoc.length > 0) {
        toast.warning(`${r.datesWithoutRoc.length} day(s) in the period have NO active RoC version — nothing can be claimed for them.`);
      } else if (r.lines.length === 0) {
        toast.info("Nothing to reconcile — no RoC blocks or coverage in this period.");
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!run || run.lines.length === 0) throw new Error("Run the reconciliation first");
      return saveReconciliation(tenantId, houseId, periodStart, periodEnd, run, userId);
    },
    onSuccess: () => {
      setRun(null);
      qc.invalidateQueries({ queryKey: ["sil_reconciliations"] });
      toast.success("Reconciliation saved for review");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const claim = useMutation({
    mutationFn: (id: string) => generateSilClaims(id, userId),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["sil_reconciliations"] });
      if (r.failed > 0) {
        toast.error(`${r.created} claim(s) drafted, ${r.failed} refused`, { description: r.errors[0] });
      } else if (r.created === 0) {
        toast.info("No claimable lines in this run.");
      } else {
        toast.success(`${r.created} draft claim(s) on the 0138 series — $${r.totalClaimed.toFixed(2)}`);
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const addAbsence = useMutation({
    mutationFn: async () => {
      if (!absForm.client_id || !absForm.from_date || !absForm.to_date) throw new Error("Resident and both dates are required");
      const { error } = await dbUntyped.from("sil_absences").insert({
        tenant_id: tenantId, house_id: houseId, client_id: absForm.client_id,
        from_date: absForm.from_date, to_date: absForm.to_date,
        treatment: absForm.treatment, agreement_permits_irss: absForm.agreement_permits_irss,
        reason: absForm.reason || null, created_by: userId ?? null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sil_absences"] });
      setAbsOpen(false);
      setAbsForm({ client_id: "", from_date: "", to_date: "", treatment: "irss", agreement_permits_irss: false, reason: "" });
      toast.success("Absence recorded — re-run the reconciliation to apply it");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Preview grouped for reading: per kind, then per resident.
  const grouped = useMemo(() => {
    if (!run) return [];
    const byKind = new Map<ReconKind, { minutes: number; amount: number; residents: Map<string, number> }>();
    for (const l of run.lines) {
      const g = byKind.get(l.kind) ?? { minutes: 0, amount: 0, residents: new Map() };
      g.minutes += l.minutes;
      g.amount = Math.round((g.amount + l.amount) * 100) / 100;
      if (l.client_id) g.residents.set(l.client_id, Math.round(((g.residents.get(l.client_id) ?? 0) + l.amount) * 100) / 100);
      byKind.set(l.kind, g);
    }
    return [...byKind.entries()];
  }, [run]);

  const money = (n?: number) => `$${(n ?? 0).toFixed(2)}`;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center justify-between">
          <span className="flex items-center gap-2"><Scale className="h-4 w-4" /> Reconcile &amp; claim</span>
          <Button size="sm" variant="outline" onClick={() => setAbsOpen(true)}>Record absence</Button>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">
          Claims generate from coverage reconciled against the RoC version effective on each service
          date — never from the roster. Gaps and extras queue here with their dollar impact; an
          absent resident's share claims as IRSS where the agreement permits, or is written off.
        </p>

        <div className="flex flex-wrap items-end gap-2">
          <div><Label className="text-xs">From</Label><Input type="date" className="h-8 w-36" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} /></div>
          <div><Label className="text-xs">To</Label><Input type="date" className="h-8 w-36" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} /></div>
          <Button size="sm" onClick={() => reconcile.mutate()} disabled={reconcile.isPending}>
            {reconcile.isPending && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />} Run reconciliation
          </Button>
          {run && run.lines.length > 0 && (
            <Button size="sm" variant="secondary" onClick={() => save.mutate()} disabled={save.isPending}>
              Save for review
            </Button>
          )}
        </div>

        {absences.length > 0 && (
          <div className="text-xs text-muted-foreground">
            Absences: {absences.map((a) =>
              `${clientName(a.client_id)} ${format(new Date(a.from_date), "dd MMM")}–${format(new Date(a.to_date), "dd MMM")} (${a.treatment === "irss" && a.agreement_permits_irss ? "IRSS" : "write-off"})`,
            ).join(" · ")}
          </div>
        )}

        {run && (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
              <span>Claimable: <strong>{money(run.summary.delivered_amount + run.summary.irss_amount)}</strong></span>
              <span>IRSS portion: <strong>{money(run.summary.irss_amount)}</strong></span>
              <span className={run.summary.gap_minutes > 0 ? "text-destructive" : ""}>
                Gaps: <strong>{(run.summary.gap_minutes / 60).toFixed(1)}h / {money(run.summary.gap_foregone_amount)} foregone</strong>
              </span>
              <span>Written off: <strong>{money(run.summary.writeoff_amount)}</strong></span>
              <span>Extra hours: <strong>{(run.summary.extra_minutes / 60).toFixed(1)}h</strong></span>
              <span>Sleepover nights: <strong>{run.summary.sleepover_nights}</strong></span>
              <span>Price region: <strong>{run.pricing.start === run.pricing.end
                ? REGION_LABEL[run.pricing.start]
                : `${REGION_LABEL[run.pricing.start]} → ${REGION_LABEL[run.pricing.end]}`}</strong>
                {run.pricing.postcode && ` (${[run.pricing.locality, run.pricing.postcode].filter(Boolean).join(" ")})`}</span>
            </div>
            {(run.pricing.source === "none" || run.pricing.ambiguous) && (
              <p className="flex gap-1.5 text-xs text-warning-emphasis">
                <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                {run.pricing.source === "none"
                  ? "This house has no postcode, so it is priced at national rates. Add its suburb and postcode to price a remote house correctly."
                  : "This house's postcode spans more than one price region, so the lowest applies. Add the suburb to the house to price it exactly."}
              </p>
            )}
            {run.datesWithoutRoc.length > 0 && (
              <p className="text-xs text-destructive">No active RoC on: {run.datesWithoutRoc.join(", ")}</p>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b text-xs text-muted-foreground">
                  <th className="text-left py-1">Outcome</th><th className="text-right">Hours</th>
                  <th className="text-right">Amount</th><th className="text-left pl-4">Per resident</th>
                </tr></thead>
                <tbody>
                  {grouped.map(([kind, g]) => (
                    <tr key={kind} className="border-b last:border-0">
                      <td className="py-1">
                        <Badge variant={kind === "gap" ? "destructive" : kind === "delivered" || kind === "sleepover" ? "default" : "secondary"}>
                          {KIND_LABEL[kind]}
                        </Badge>
                      </td>
                      <td className="text-right font-mono text-xs">{(g.minutes / 60).toFixed(1)}</td>
                      <td className="text-right font-mono text-xs">{money(g.amount)}</td>
                      <td className="pl-4 text-xs text-muted-foreground">
                        {[...g.residents.entries()].map(([cid, amt]) => `${clientName(cid)} ${money(amt)}`).join(" · ")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {reconRuns.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-medium">Saved runs</p>
            {reconRuns.map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-2 border rounded px-2 py-1.5 text-xs">
                <span>
                  {format(new Date(r.period_start), "dd MMM")}–{format(new Date(r.period_end), "dd MMM yy")}
                  <Badge variant={r.status === "claimed" ? "default" : "secondary"} className="ml-2">{r.status}</Badge>
                  <span className="text-muted-foreground ml-2">
                    claimable {money((r.summary?.delivered_amount ?? 0) + (r.summary?.irss_amount ?? 0))}
                    {(r.summary?.gap_minutes ?? 0) > 0 && ` · gaps ${((r.summary.gap_minutes ?? 0) / 60).toFixed(1)}h`}
                  </span>
                </span>
                {r.status === "review" && (
                  <Button size="sm" className="h-7 text-xs" onClick={() => claim.mutate(r.id)} disabled={claim.isPending}>
                    <FileCheck2 className="h-3 w-3 mr-1" /> Generate claims
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <Dialog open={absOpen} onOpenChange={setAbsOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record absence — {houseName}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Resident *</Label>
              <Select value={absForm.client_id} onValueChange={(v) => setAbsForm((p) => ({ ...p, client_id: v }))}>
                <SelectTrigger><SelectValue placeholder="Choose resident" /></SelectTrigger>
                <SelectContent>{residents.map((r) => <SelectItem key={r.client_id} value={r.client_id}>{r.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>From *</Label><Input type="date" value={absForm.from_date} onChange={(e) => setAbsForm((p) => ({ ...p, from_date: e.target.value }))} /></div>
              <div><Label>To *</Label><Input type="date" value={absForm.to_date} onChange={(e) => setAbsForm((p) => ({ ...p, to_date: e.target.value }))} /></div>
            </div>
            <div>
              <Label>Treatment</Label>
              <Select value={absForm.treatment} onValueChange={(v) => setAbsForm((p) => ({ ...p, treatment: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="irss">Claim as IRSS (irregular SIL supports)</SelectItem>
                  <SelectItem value="write_off">Write off the share</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={absForm.agreement_permits_irss} onChange={(e) => setAbsForm((p) => ({ ...p, agreement_permits_irss: e.target.checked }))} />
              The service agreement permits IRSS claiming during absence
            </label>
            <p className="text-xs text-muted-foreground">
              IRSS only claims when the agreement permits it — otherwise the share is written off.
              It is never redistributed to the other residents.
            </p>
            <div><Label>Reason</Label><Input value={absForm.reason} onChange={(e) => setAbsForm((p) => ({ ...p, reason: e.target.value }))} placeholder="e.g. hospital admission" /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAbsOpen(false)}>Cancel</Button>
            <Button onClick={() => addAbsence.mutate()} disabled={addAbsence.isPending}>Record</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
