import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import {
  PORTION_LABEL, KIND_LABEL, TRANSITION_DATE, kindsFor, needsReference, validMovementAmount, isGrandfathered,
  grandfatheredRule, hcpError, type HcpPortion, type HcpKind,
} from "@/lib/sah-hcp";

// S02: a participant who was on a Home Care Package. The transition (HCP level, dates, whether they are
// grandfathered), their HCP unspent funds per portion with every movement, each quarter's expected draw-down in the
// claiming order, and what an exit leaves to do. Everything is worked out on the server (sah_hcp_overview,
// sah_hcp_exit_obligations); recording goes through sah_set_hcp_transition and sah_record_hcp_unspent.

const fmtAud = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const money = (n: unknown) => (n == null || n === "" ? "—" : fmtAud.format(Number(n)));
const dateLabel = (d: string | null | undefined) =>
  d ? new Date(`${d}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "—";

interface Transition {
  hcp_level: number;
  transitioned_on: string;
  first_approval_date: string | null;
  grandfathered: boolean;
  paid_income_tested_fee: boolean | null;
  notes: string | null;
}
interface Balances { commonwealth_held: number; provider_held_commonwealth: number; participant: number; total: number }
interface Movement { id: string; portion: HcpPortion; kind: HcpKind; amount: number; effective_date: string; reference: string | null; notes: string | null }
interface Quarter {
  quarter_start: string; quarter_end: string; service_budget: number; spent: number; over_budget: number;
  expected_provider_held_commonwealth: number; expected_commonwealth_held: number; not_covered: number;
  recorded_provider_held_commonwealth: number; recorded_commonwealth_held: number;
}
interface Overview { transition: Transition | null; balances: Balances | null; movements: Movement[]; quarters: (Quarter | null)[] }
interface Exit {
  return_to_services_australia: number; return_by: string; refund_to_participant: number; refund_by: string;
  notify_services_australia_by: string; finalise_claims_by: string;
}

const feeValue = (v: boolean | null | undefined) => (v === true ? "yes" : v === false ? "no" : "unknown");

export default function HcpTransitionDialog({ clientId, clientName, onClose }: { clientId: string; clientName: string; onClose: () => void }) {
  const qc = useQueryClient();
  const overview = useQuery({
    queryKey: ["sah-hcp-overview", clientId],
    queryFn: async () => {
      const { data, error } = await dbRpc("sah_hcp_overview", { _client_id: clientId });
      if (error) throw new Error(hcpError(error.message));
      return data as Overview;
    },
  });
  const tr = overview.data?.transition ?? null;

  // ---- the transition record ----
  const [form, setForm] = useState<{ level: string; on: string; approval: string; fee: string; notes: string } | null>(null);
  const f = form ?? {
    level: String(tr?.hcp_level ?? ""), on: tr?.transitioned_on ?? TRANSITION_DATE, approval: tr?.first_approval_date ?? "",
    fee: feeValue(tr?.paid_income_tested_fee), notes: tr?.notes ?? "",
  };
  const setF = (patch: Partial<typeof f>) => setForm({ ...f, ...patch });
  const saveTransition = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("sah_set_hcp_transition", {
        _client_id: clientId, _hcp_level: Number(f.level), _transitioned_on: f.on || TRANSITION_DATE,
        _first_approval_date: f.approval || null,
        _paid_income_tested_fee: f.fee === "yes" ? true : f.fee === "no" ? false : null, _notes: f.notes || null,
      });
      if (error) throw new Error(hcpError(error.message));
    },
    onSuccess: () => {
      toast.success("Home Care Package transition saved");
      setForm(null);
      qc.invalidateQueries({ queryKey: ["sah-hcp-overview", clientId] });
      qc.invalidateQueries({ queryKey: ["sah-statement-overview"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const removeTransition = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("sah_delete_hcp_transition", { _client_id: clientId });
      if (error) throw new Error(hcpError(error.message));
    },
    onSuccess: () => {
      toast.success("Home Care Package transition removed");
      setForm(null);
      qc.invalidateQueries({ queryKey: ["sah-hcp-overview", clientId] });
      qc.invalidateQueries({ queryKey: ["sah-statement-overview"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // ---- a movement ----
  const [portion, setPortion] = useState<HcpPortion>("commonwealth_held");
  const [kind, setKind] = useState<HcpKind>("opening");
  const [amount, setAmount] = useState("");
  const [onDate, setOnDate] = useState("");
  const [reference, setReference] = useState("");
  const [claimQuarter, setClaimQuarter] = useState("");
  const movementOk = validMovementAmount(kind, amount) && !!onDate && (!needsReference(kind) || reference.trim().length >= 3)
    && (kind !== "drawdown" || !!claimQuarter);
  const record = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("sah_record_hcp_unspent", {
        _client_id: clientId, _portion: portion, _kind: kind, _amount: Number(amount), _effective_date: onDate,
        _reference: reference.trim() || null, _notes: null, _claim_quarter: kind === "drawdown" ? claimQuarter : null,
      });
      if (error) throw new Error(hcpError(error.message));
    },
    onSuccess: () => {
      toast.success("Movement recorded");
      setAmount("");
      setReference("");
      qc.invalidateQueries({ queryKey: ["sah-hcp-overview", clientId] });
      qc.invalidateQueries({ queryKey: ["sah-statement-overview"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // ---- exit ----
  const [exitDate, setExitDate] = useState("");
  const exit = useQuery({
    queryKey: ["sah-hcp-exit", clientId, exitDate],
    queryFn: async () => {
      const { data, error } = await dbRpc("sah_hcp_exit_obligations", { _client_id: clientId, _exit_date: exitDate });
      if (error) throw new Error(hcpError(error.message));
      return data as Exit | null;
    },
    enabled: !!exitDate && !!tr,
  });

  const b = overview.data?.balances;
  const quarters = (overview.data?.quarters ?? []).filter((q): q is Quarter => !!q);

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Home Care Package transition: {clientName}</DialogTitle></DialogHeader>
        {overview.isLoading && <p className="text-sm text-muted-foreground"><Loader2 className="inline h-4 w-4 animate-spin" /> Loading</p>}
        {overview.error && <p className="text-sm text-destructive">{(overview.error as Error).message}</p>}

        {overview.data && (
          <div className="space-y-6">
            <section className="space-y-3" aria-label="Transition">
              <h3 className="font-medium">Transition</h3>
              <div className="grid gap-3 sm:grid-cols-4">
                <div>
                  <Label htmlFor="hcp-level">HCP level</Label>
                  <Select value={f.level} onValueChange={(v) => setF({ level: v })}>
                    <SelectTrigger id="hcp-level"><SelectValue placeholder="Level" /></SelectTrigger>
                    <SelectContent>{[1, 2, 3, 4].map((n) => <SelectItem key={n} value={String(n)}>Level {n}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div><Label htmlFor="hcp-on">Transitioned on</Label><Input id="hcp-on" type="date" min={TRANSITION_DATE} value={f.on} onChange={(e) => setF({ on: e.target.value })} /></div>
                <div><Label htmlFor="hcp-approval">First approved</Label><Input id="hcp-approval" type="date" value={f.approval} onChange={(e) => setF({ approval: e.target.value })} /></div>
                <div>
                  <Label htmlFor="hcp-fee">Paid an income-tested care fee</Label>
                  <Select value={f.fee} onValueChange={(v) => setF({ fee: v })}>
                    <SelectTrigger id="hcp-fee"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unknown">Not known</SelectItem>
                      <SelectItem value="yes">Yes</SelectItem>
                      <SelectItem value="no">No</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div><Label htmlFor="hcp-notes">Notes</Label><Input id="hcp-notes" value={f.notes} onChange={(e) => setF({ notes: e.target.value })} /></div>
              <p className="text-sm text-muted-foreground">
                {isGrandfathered(f.approval) && <Badge variant="secondary" className="mr-2">Grandfathered</Badge>}
                {grandfatheredRule(f.approval, f.fee === "yes" ? true : f.fee === "no" ? false : null)}
              </p>
              <div className="flex justify-end gap-2">
                {tr && (
                  <Button variant="outline" disabled={removeTransition.isPending}
                    onClick={() => { if (window.confirm("Remove this Home Care Package transition? Only for one recorded in error.")) removeTransition.mutate(); }}>
                    Remove transition
                  </Button>
                )}
                <Button onClick={() => saveTransition.mutate()} disabled={!f.level || saveTransition.isPending}>
                  {saveTransition.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Save transition
                </Button>
              </div>
            </section>

            {tr && (
              <section className="space-y-3" aria-label="Unspent funds">
                <h3 className="font-medium">HCP unspent funds</h3>
                <Table>
                  <TableBody>
                    <TableRow><TableCell>{PORTION_LABEL.commonwealth_held}</TableCell><TableCell className="text-right tabular-nums">{money(b?.commonwealth_held)}</TableCell></TableRow>
                    <TableRow><TableCell>{PORTION_LABEL.provider_held_commonwealth}</TableCell><TableCell className="text-right tabular-nums">{money(b?.provider_held_commonwealth)}</TableCell></TableRow>
                    <TableRow><TableCell>{PORTION_LABEL.participant}</TableCell><TableCell className="text-right tabular-nums">{money(b?.participant)}</TableCell></TableRow>
                    <TableRow><TableCell className="font-medium">Total</TableCell><TableCell className="text-right tabular-nums font-medium">{money(b?.total)}</TableCell></TableRow>
                  </TableBody>
                </Table>
                <p className="text-xs text-muted-foreground">
                  The Commonwealth portions pay for services once the quarter's budget is used up, the portion we hold first,
                  then the home care account; for assistive technology and home modifications they are used before the AT-HM
                  funding. The participant portion can pay the participant's contributions: record a payment from it only when a
                  contribution invoice was settled from it, and it is refunded when they leave. Record nil openings as 0.
                </p>

                {(overview.data.movements ?? []).length > 0 && (
                  <Table>
                    <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Portion</TableHead><TableHead>Movement</TableHead><TableHead>Reference</TableHead><TableHead className="text-right">Amount</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {overview.data.movements.map((m) => (
                        <TableRow key={m.id}>
                          <TableCell>{dateLabel(m.effective_date)}</TableCell>
                          <TableCell className="text-xs">{PORTION_LABEL[m.portion]}</TableCell>
                          <TableCell>{KIND_LABEL[m.kind]}</TableCell>
                          <TableCell className="text-xs">{m.reference ?? ""}</TableCell>
                          <TableCell className="text-right tabular-nums">{money(m.amount)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}

                <div className="grid gap-3 sm:grid-cols-5 items-end border-t pt-3" aria-label="Record a movement">
                  <div className="sm:col-span-2">
                    <Label htmlFor="hcp-portion">Portion</Label>
                    <Select value={portion} onValueChange={(v) => { setPortion(v as HcpPortion); setKind("opening"); }}>
                      <SelectTrigger id="hcp-portion"><SelectValue /></SelectTrigger>
                      <SelectContent>{(Object.keys(PORTION_LABEL) as HcpPortion[]).map((p) => <SelectItem key={p} value={p}>{PORTION_LABEL[p]}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="hcp-kind">Movement</Label>
                    <Select value={kind} onValueChange={(v) => setKind(v as HcpKind)}>
                      <SelectTrigger id="hcp-kind"><SelectValue /></SelectTrigger>
                      <SelectContent>{kindsFor(portion).map((k) => <SelectItem key={k} value={k}>{KIND_LABEL[k]}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div><Label htmlFor="hcp-amount">Amount ($)</Label><Input id="hcp-amount" type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
                  <div><Label htmlFor="hcp-date">Date</Label><Input id="hcp-date" type="date" value={onDate} onChange={(e) => setOnDate(e.target.value)} /></div>
                  {kind === "drawdown" && (
                    <div className="sm:col-span-2">
                      <Label htmlFor="hcp-claim-quarter">For the claims of the quarter</Label>
                      <Select value={claimQuarter} onValueChange={setClaimQuarter}>
                        <SelectTrigger id="hcp-claim-quarter"><SelectValue placeholder="Quarter" /></SelectTrigger>
                        <SelectContent>
                          {quarters.map((q) => <SelectItem key={q.quarter_start} value={q.quarter_start}>{dateLabel(q.quarter_start)} to {dateLabel(q.quarter_end)}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  <div className="sm:col-span-4"><Label htmlFor="hcp-ref">Reference{needsReference(kind) ? "" : " (optional)"}</Label><Input id="hcp-ref" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="A statement, a Services Australia notice, a payment" /></div>
                  <Button onClick={() => record.mutate()} disabled={!movementOk || record.isPending}>Record</Button>
                </div>
              </section>
            )}

            {tr && quarters.length > 0 && (
              <section className="space-y-2" aria-label="Quarters">
                <h3 className="font-medium">Quarters over budget</h3>
                <Table>
                  <TableHeader><TableRow><TableHead>Quarter</TableHead><TableHead className="text-right">Services budget</TableHead><TableHead className="text-right">Used</TableHead><TableHead className="text-right">Over</TableHead><TableHead>Expected from the unspent funds</TableHead><TableHead className="text-right">Not covered</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {quarters.map((q) => (
                      <TableRow key={q.quarter_start}>
                        <TableCell>{dateLabel(q.quarter_start)} to {dateLabel(q.quarter_end)}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(q.service_budget)}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(q.spent)}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(q.over_budget)}</TableCell>
                        <TableCell className="text-xs">
                          {Number(q.over_budget) > 0
                            ? `${money(q.expected_provider_held_commonwealth)} held by us (recorded ${money(q.recorded_provider_held_commonwealth)}), then ${money(q.expected_commonwealth_held)} from the home care account (recorded ${money(q.recorded_commonwealth_held)})`
                            : "Within budget"}
                        </TableCell>
                        <TableCell className={`text-right tabular-nums ${Number(q.not_covered) > 0 ? "text-destructive" : ""}`}>{money(q.not_covered)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <p className="text-xs text-muted-foreground">
                  Services Australia draws the unspent funds down when it processes claims; record each draw-down from its payment
                  statement. What neither covers is paid by the participant only if their agreement says so; otherwise it is written off.
                </p>
              </section>
            )}

            {tr && (
              <section className="space-y-2" aria-label="Exit">
                <h3 className="font-medium">If services stop or the participant changes provider</h3>
                <div className="flex items-end gap-3">
                  <div><Label htmlFor="hcp-exit">Exit date</Label><Input id="hcp-exit" type="date" value={exitDate} onChange={(e) => setExitDate(e.target.value)} /></div>
                </div>
                {exit.error && <p className="text-sm text-destructive">{(exit.error as Error).message}</p>}
                {exit.data && (
                  <ul className="list-disc pl-5 text-sm space-y-1">
                    <li>Return {money(exit.data.return_to_services_australia)} (the Commonwealth portion we hold) to Services Australia by {dateLabel(exit.data.return_by)}.</li>
                    <li>Refund {money(exit.data.refund_to_participant)} (the participant portion) to the participant by {dateLabel(exit.data.refund_by)}, or to their estate within 14 days of seeing probate or letters of administration.</li>
                    <li>Notify Services Australia of the exit by {dateLabel(exit.data.notify_services_australia_by)}, and finalise claims by {dateLabel(exit.data.finalise_claims_by)}.</li>
                  </ul>
                )}
              </section>
            )}
          </div>
        )}
        <div className="flex justify-end"><Button variant="outline" onClick={onClose}>Close</Button></div>
      </DialogContent>
    </Dialog>
  );
}
