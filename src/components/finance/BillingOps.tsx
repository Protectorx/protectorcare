// Billing Ops: billing runs across funding types — NDIA claims, plan-managed and self-managed
// invoices, aged-care statements. Tiles show what's ready per route and what's delivered but not
// yet billed; a run batches a route's ready items for a period and tracks them to completion.
import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { formatDate } from "@/lib/display-format";
import {
  billingError, defaultPeriod, nextStatuses, ROUTE_LABEL, RUN_STATUS_LABEL, RUN_TYPES,
  type Route, type RunStatus, type RunType,
} from "@/lib/billing-runs";

type Ready = { items: number; value: number; clients: number };
type Overview = {
  unbilled: Partial<Record<Route, { shifts: number; clients: number; hours: number }>>;
  ready: Record<RunType, Ready>;
  self_managed_overdue: { count: number; value: number; oldest_days: number | null };
  exceptions: { rejected_claims: number; disputed_invoices: number; clients_without_funding_type: number };
};
type Run = {
  id: string; run_type: RunType; period_from: string; period_to: string; status: RunStatus;
  item_count: number; client_count: number; value: number; notes: string | null; created_at: string;
};

const money = (n: number | null | undefined) =>
  `$${Number(n ?? 0).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function BillingOps() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [creating, setCreating] = useState<RunType | null>(null);

  const { data: ov, isLoading } = useQuery({
    queryKey: ["billing_ops_overview", tenantId],
    queryFn: async () => {
      const { data, error } = await dbRpc("billing_ops_overview", {});
      if (error) throw new Error(error.message);
      return data as Overview | null;
    },
    enabled: !!tenantId,
  });

  const { data: runs = [] } = useQuery({
    queryKey: ["billing_runs", tenantId],
    queryFn: async () => {
      const { data } = await dbUntyped.from("billing_runs")
        .select("id, run_type, period_from, period_to, status, item_count, client_count, value, notes, created_at")
        .order("created_at", { ascending: false }).limit(50);
      return (data ?? []) as Run[];
    },
    enabled: !!tenantId,
  });

  const setStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: RunStatus }) => {
      const { error } = await dbRpc("set_billing_run_status", { _run_id: id, _status: status, _notes: null });
      if (error) throw new Error(billingError(error.message));
      return status;
    },
    onSuccess: (s) => {
      toast.success(`Run marked ${RUN_STATUS_LABEL[s].toLowerCase()}.`);
      qc.invalidateQueries({ queryKey: ["billing_runs"] });
      qc.invalidateQueries({ queryKey: ["billing_ops_overview"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) return <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  if (!ov) return <p className="py-8 text-center text-sm text-muted-foreground">Only managers can see billing runs.</p>;

  const exceptions = ov.exceptions.rejected_claims + ov.exceptions.disputed_invoices + ov.exceptions.clients_without_funding_type;
  const unbilled = Object.entries(ov.unbilled) as [Route, { shifts: number; clients: number; hours: number }][];

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Billing Ops</h2>
        <p className="text-sm text-muted-foreground">Billing runs across funding types — claims, statements and invoices.</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {RUN_TYPES.map((t) => {
          const r = ov.ready[t.type];
          return (
            <Card key={t.type}>
              <CardContent className="space-y-2 py-4">
                <div className="text-xs text-muted-foreground">{t.label}</div>
                <div className="text-2xl font-semibold tabular-nums">{money(r.value)}</div>
                <div className="text-xs text-muted-foreground">
                  {r.items} ready · {r.clients} client{r.clients === 1 ? "" : "s"}
                  {t.type === "self_managed_invoices" && ov.self_managed_overdue.count > 0 &&
                    ` · ${ov.self_managed_overdue.count} overdue${ov.self_managed_overdue.oldest_days ? ` (oldest ${ov.self_managed_overdue.oldest_days} d)` : ""}`}
                </div>
                <div className="flex gap-2">
                  <Button size="sm" disabled={r.items === 0} onClick={() => setCreating(t.type)}>New run</Button>
                  {t.where && <Button size="sm" variant="ghost" asChild><Link to={t.where}>{t.whereLabel}</Link></Button>}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Delivered, not yet billed</CardTitle>
            <CardDescription>Completed shifts in the last 90 days with no claim or invoice yet.</CardDescription>
          </CardHeader>
          <CardContent>
            {unbilled.length === 0 ? <p className="text-sm text-muted-foreground">Everything delivered has been billed.</p> : (
              <ul className="divide-y text-sm">
                {unbilled.map(([route, u]) => (
                  <li key={route} className="flex justify-between py-1.5">
                    <span className={route === "unset" ? "text-destructive" : ""}>{ROUTE_LABEL[route] ?? route}</span>
                    <span className="tabular-nums text-muted-foreground">{u.shifts} shifts · {u.hours} h · {u.clients} client{u.clients === 1 ? "" : "s"}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-xs text-muted-foreground">Raise invoices on the From Shifts tab and claims under Client Management; they then appear here ready for a run.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Exceptions {exceptions > 0 && <Badge variant="destructive" className="ml-1">{exceptions}</Badge>}</CardTitle>
            <CardDescription>Held until someone fixes them.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              <li className="flex justify-between py-1.5"><span>Rejected claims</span><span className="tabular-nums">{ov.exceptions.rejected_claims}</span></li>
              <li className="flex justify-between py-1.5"><span>Disputed or held invoices</span><span className="tabular-nums">{ov.exceptions.disputed_invoices}</span></li>
              <li className="flex justify-between py-1.5">
                <span>NDIS clients with no funding type (can’t be routed)</span>
                <span className="tabular-nums">{ov.exceptions.clients_without_funding_type}</span>
              </li>
            </ul>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Runs</CardTitle></CardHeader>
        <CardContent>
          {runs.length === 0 ? <p className="text-sm text-muted-foreground">No billing runs yet.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr><th className="py-2 pr-3 font-medium">Run</th><th className="py-2 pr-3 font-medium">Scope</th>
                    <th className="py-2 pr-3 font-medium text-right">Value</th><th className="py-2 pr-3 font-medium">Status</th><th className="py-2 font-medium" /></tr>
                </thead>
                <tbody className="divide-y">
                  {runs.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2 pr-3">
                        <div className="font-medium">{RUN_TYPES.find((t) => t.type === r.run_type)?.label}</div>
                        <div className="text-xs text-muted-foreground">{formatDate(r.period_from)} – {formatDate(r.period_to)}</div>
                      </td>
                      <td className="py-2 pr-3">{r.item_count} item{r.item_count === 1 ? "" : "s"} · {r.client_count} client{r.client_count === 1 ? "" : "s"}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{money(r.value)}</td>
                      <td className="py-2 pr-3"><Badge variant={r.status === "exceptions" ? "destructive" : r.status === "completed" ? "default" : "outline"}>{RUN_STATUS_LABEL[r.status]}</Badge></td>
                      <td className="py-2">
                        <div className="flex justify-end gap-1">
                          {nextStatuses(r.status).map((s) => (
                            <Button key={s} size="sm" variant={s === "cancelled" ? "ghost" : "outline"} disabled={setStatus.isPending}
                              onClick={() => setStatus.mutate({ id: r.id, status: s })}>
                              {s === "sent" ? "Mark sent" : s === "completed" ? "Mark completed" : s === "exceptions" ? "Exceptions" : "Cancel"}
                            </Button>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {creating && <NewRunDialog type={creating} onClose={() => setCreating(null)} />}
    </div>
  );
}

function NewRunDialog({ type, onClose }: { type: RunType; onClose: () => void }) {
  const qc = useQueryClient();
  const meta = RUN_TYPES.find((t) => t.type === type)!;
  const init = defaultPeriod(meta.cadence);
  const [from, setFrom] = useState(init.from);
  const [to, setTo] = useState(init.to);
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc("create_billing_run", { _type: type, _from: from, _to: to, _notes: null });
      if (error) throw new Error(billingError(error.message));
      return data as { items: number; value: number };
    },
    onSuccess: (d) => {
      toast.success(`${meta.label}: ${d.items} item${d.items === 1 ? "" : "s"} · ${money(d.value)} queued.`);
      qc.invalidateQueries({ queryKey: ["billing_runs"] });
      qc.invalidateQueries({ queryKey: ["billing_ops_overview"] });
      onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New run — {meta.label}</DialogTitle>
          <DialogDescription>
            Batches everything ready for {ROUTE_LABEL[meta.route].toLowerCase()} clients in the period that isn’t already in a run.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label htmlFor="br-from">From</Label><Input id="br-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div><Label htmlFor="br-to">To</Label><Input id="br-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={() => create.mutate()} disabled={create.isPending || !from || !to}>
            {create.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Queue run
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
