import { orgToday } from "@/lib/org-date";
import { useState } from "react";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, AlertTriangle, TrendingUp, Info, CalendarPlus, ArrowRightCircle } from "lucide-react";
import { toast } from "sonner";
import { reportSaveError } from "@/lib/form-feedback";
import { ModuleHeader } from "@/components/ModuleHeader";

type Status = {
  has_period: boolean; reason?: string; care_plan_id?: string; client_id?: string | null;
  sequence?: number; period_start?: string; period_end?: string;
  available?: number; spent?: number; committed?: number; remaining?: number;
  pct_time_elapsed?: number | null; pct_funds_used?: number | null; flag?: string;
};

const money = (n: number | undefined) =>
  (n ?? 0).toLocaleString("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });

const FLAG_COPY: Record<string, { label: string; tone: "bad" | "warn" | "ok" }> = {
  overspent:         { label: "Overspent",            tone: "bad" },
  exhausted:         { label: "Fully committed",      tone: "bad" },
  burning_fast:      { label: "Burning faster than time", tone: "warn" },
  no_funds_released: { label: "Nothing released",     tone: "warn" },
  on_track:          { label: "On track",             tone: "ok" },
};

/**
 * NDIS funding periods — the tranches a plan's money is released in.
 *
 * The signal here is burn rate, not balance: "67% of funds used with 26% of the period gone" is the
 * warning. A raw remaining balance looks healthy right up until the moment it does not, which is why
 * both percentages are always shown together.
 */
export default function FundingPeriods() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [genPlan, setGenPlan] = useState("");
  const [genCadence, setGenCadence] = useState("auto");

  const { data, isLoading, error } = useQuery({
    queryKey: ["funding-periods-at-risk", tenant?.id],
    enabled: !!tenant?.id,
    queryFn: async () => {
      const [riskRes, plansRes, clientsRes, carePlansRes] = await Promise.all([
        dbRpc<Status[]>("funding_periods_at_risk", { _on: null }),
        dbUntyped.from("funding_periods")
          .select("id, care_plan_id, client_id, sequence, period_start, period_end, released_amount, carryover_in, rolled_over_at")
          .eq("tenant_id", tenant!.id).order("period_start", { ascending: false }).limit(200),
        dbUntyped.from("clients").select("id, name").eq("tenant_id", tenant!.id),
        dbUntyped.from("care_plans")
          .select("id, client_id, plan_start_date, plan_end_date")
          .eq("tenant_id", tenant!.id)
          .not("plan_start_date", "is", null).not("plan_end_date", "is", null),
      ]);
      if (riskRes.error) throw new Error(riskRes.error.message);
      const names = new Map<string, string>();
      for (const c of clientsRes.data ?? []) names.set(c.id, c.name ?? c.id);
      const withPeriods = new Set((plansRes.data ?? []).map((p: any) => p.care_plan_id));
      const plansWithoutPeriods = (carePlansRes.data ?? []).filter((p: any) => !withPeriods.has(p.id));
      return { risk: (riskRes.data ?? []) as Status[], periods: plansRes.data ?? [], names, plansWithoutPeriods };
    },
  });

  const generate = useMutation({
    mutationFn: async () => {
      if (!genPlan) throw new Error("Choose a plan");
      const { data: res, error: e } = await dbRpc<{ created: number; cadence: string; reason?: string }>(
        "generate_funding_periods",
        { _care_plan: genPlan, _cadence: genCadence === "auto" ? null : genCadence },
      );
      if (e) throw new Error(e.message);
      return res!;
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["funding-periods-at-risk"] });
      setGenPlan("");
      if (res.created === 0) toast.info(res.reason === "periods_already_exist" ? "This plan already has periods." : "Nothing generated.");
      else toast.success(`${res.created} ${res.cadence} period(s) generated`);
    },
    onError: (e) => reportSaveError(e, { entity: "funding periods", verb: "generate" }),
  });

  const rollover = useMutation({
    mutationFn: async (periodId: string) => {
      const { data: res, error: e } = await dbRpc<{ rolled: number; into_sequence?: number; reason?: string }>(
        "rollover_funding_period", { _period: periodId },
      );
      if (e) throw new Error(e.message);
      return res!;
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["funding-periods-at-risk"] });
      if (res.reason === "nothing_remaining") toast.info("Nothing remained to roll over.");
      else toast.success(`$${Number(res.rolled).toFixed(2)} rolled into period #${res.into_sequence}`);
    },
    onError: (e) => reportSaveError(e, { entity: "funding period", verb: "roll over" }),
  });

  if (isLoading) {
    return <Card><CardContent className="py-10 flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" /> Checking funding periods…
    </CardContent></Card>;
  }
  if (error || !data) {
    return <Card><CardContent className="py-10 text-sm text-destructive">Couldn't load funding periods.</CardContent></Card>;
  }

  const label = (id?: string | null) => (id ? data.names.get(id) ?? id : "—");

  return (
    <div className="space-y-4">
      <Helmet><title>NDIS funding periods — ProtectorCare</title></Helmet>
      <ModuleHeader
        moduleId="funding-periods"
        title="NDIS funding periods"
        description="Plans release money in tranches. Overspending the current tranche matters even when the plan total still looks healthy."
      />

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-warning-emphasis" /> Needs attention
            <Badge variant={data.risk.length ? "destructive" : "secondary"}>{data.risk.length}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {data.risk.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No current period is overspent or burning faster than time.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-xs text-muted-foreground">
                    <th className="text-left py-1.5">Client</th><th className="text-left">Period</th>
                    <th className="text-right">Available</th><th className="text-right">Used</th>
                    <th className="text-right">Remaining</th><th className="text-right">Time</th>
                    <th className="text-right">Funds</th><th className="text-right">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.risk.map((s) => {
                    const f = FLAG_COPY[s.flag ?? "on_track"] ?? FLAG_COPY.on_track;
                    return (
                      <tr key={s.care_plan_id} className="border-b last:border-0">
                        <td className="py-1.5">{label(s.client_id)}</td>
                        <td className="text-xs text-muted-foreground">
                          #{s.sequence} · {s.period_start} → {s.period_end}
                        </td>
                        <td className="text-right font-mono tabular-nums">{money(s.available)}</td>
                        <td className="text-right font-mono tabular-nums">{money((s.spent ?? 0) + (s.committed ?? 0))}</td>
                        <td className={`text-right font-mono tabular-nums ${(s.remaining ?? 0) < 0 ? "text-destructive font-medium" : ""}`}>
                          {money(s.remaining)}
                        </td>
                        <td className="text-right font-mono tabular-nums">{s.pct_time_elapsed ?? "—"}%</td>
                        <td className="text-right font-mono tabular-nums">{s.pct_funds_used ?? "—"}%</td>
                        <td className="text-right">
                          <Badge variant={f.tone === "bad" ? "destructive" : f.tone === "warn" ? "outline" : "secondary"}>
                            {f.label}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex gap-2 rounded-md border bg-muted/40 p-2.5 mt-3">
            <Info className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
            <p className="text-xs text-muted-foreground">
              Spend is read from the budget ledger, not stored on the period, so these figures cannot
              drift from the ledger. A ledger entry counts against the period containing its service
              date where a shift is linked, otherwise the date it was recorded.
            </p>
          </div>
        </CardContent>
      </Card>

      {data.plansWithoutPeriods.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <CalendarPlus className="h-4 w-4" /> Generate periods
              <Badge variant="outline">{data.plansWithoutPeriods.length} plan(s) without tranches</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <p className="text-xs text-muted-foreground">
              Quarterly by default; monthly where the plan carries SIL, SDA or plan-management money.
              Released amounts split by days covered, cents-exact. From 1 Feb 2027 unspent tranche
              funds no longer roll forward (Act No. 66 of 2026).
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={genPlan} onValueChange={setGenPlan}>
                <SelectTrigger className="w-72"><SelectValue placeholder="Choose a plan…" /></SelectTrigger>
                <SelectContent>
                  {data.plansWithoutPeriods.map((p: any) => (
                    <SelectItem key={p.id} value={p.id}>
                      {label(p.client_id)} · {p.plan_start_date} → {p.plan_end_date}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={genCadence} onValueChange={setGenCadence}>
                <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">Detect cadence</SelectItem>
                  <SelectItem value="quarterly">Quarterly</SelectItem>
                  <SelectItem value="monthly">Monthly</SelectItem>
                </SelectContent>
              </Select>
              <Button size="sm" onClick={() => generate.mutate()} disabled={generate.isPending || !genPlan}>
                Generate
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <TrendingUp className="h-4 w-4" /> Defined periods
            <Badge variant="secondary">{data.periods.length}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {data.periods.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No funding periods defined yet. Without them, plan spend is only tracked against the plan
              total — a plan can burn a quarter's funding in a fortnight and still look healthy.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-xs text-muted-foreground">
                    <th className="text-left py-1.5">Client</th><th className="text-right">#</th>
                    <th className="text-left">From</th><th className="text-left">To</th>
                    <th className="text-right">Released</th><th className="text-right">Carried in</th>
                    <th className="text-right">Rollover</th>
                  </tr>
                </thead>
                <tbody>
                  {data.periods.map((p: any) => {
                    const ended = p.period_end < orgToday();
                    return (
                      <tr key={p.id} className="border-b last:border-0">
                        <td className="py-1.5">{label(p.client_id)}</td>
                        <td className="text-right font-mono tabular-nums">{p.sequence}</td>
                        <td>{p.period_start}</td><td>{p.period_end}</td>
                        <td className="text-right font-mono tabular-nums">{money(Number(p.released_amount))}</td>
                        <td className="text-right font-mono tabular-nums">{money(Number(p.carryover_in))}</td>
                        <td className="text-right">
                          {p.rolled_over_at ? (
                            <Badge variant="secondary">rolled</Badge>
                          ) : ended ? (
                            <Button size="sm" variant="ghost" className="h-6 text-xs"
                              onClick={() => rollover.mutate(p.id)} disabled={rollover.isPending}>
                              <ArrowRightCircle className="h-3 w-3 mr-1" /> Roll over
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">current</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
