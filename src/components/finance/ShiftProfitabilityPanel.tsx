import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, AlertTriangle, TrendingDown, TrendingUp, Info } from "lucide-react";
import { computeRateReadiness } from "@/lib/schads-engine";
import {
  computeShiftProfit, totals, groupBy, leakage,
  type ProfitShiftInput, type ProfitRow,
} from "@/lib/profitability";
import { segmentOf, shiftBillingCode } from "@/lib/segment-config";

const money = (n: number) =>
  n.toLocaleString("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });

const isoDaysAgo = (d: number) => {
  const t = new Date();
  t.setDate(t.getDate() - d);
  return t.toISOString().slice(0, 10);
};

/**
 * Shift profitability: what each shift earned, what it cost to staff, and where margin leaks.
 *
 * Deliberately labels its own trustworthiness. Cost comes from the tenant's SCHADS rates, and a
 * tenant still holding source='legacy' rows is on invented placeholder numbers rather than the award
 * — so every figure here would be plausible-looking fiction. That state is surfaced at the top and on
 * the affected rows instead of being averaged away.
 */
export function ShiftProfitabilityPanel() {
  const { tenant } = useAuth();
  const [from, setFrom] = useState(isoDaysAgo(30));
  const [to, setTo] = useState(isoDaysAgo(0));
  const [dim, setDim] = useState<"employee" | "client" | "serviceType">("employee");

  const { data, isLoading, error } = useQuery({
    queryKey: ["shift-profitability", tenant?.id, from, to],
    enabled: !!tenant?.id,
    queryFn: async () => {
      const [shiftsRes, ratesRes, holidaysRes, staffRes, clientsRes, mappingRes, unitsRes, sahUnitsRes] = await Promise.all([
        dbUntyped.from("client_shifts")
          .select("id, shift_date, start_time, end_time, employee_id, client_id, unit_price, schads_level, is_sleepover, is_broken_shift, service_type, segment, status, ndis_support_item_number")
          .eq("tenant_id", tenant!.id)
          .gte("shift_date", from).lte("shift_date", to)
          .order("shift_date", { ascending: false })
          .limit(2000),
        dbUntyped.from("schads_pay_rates")
          .select("classification_level, pay_point, stream, employment_type, base_hourly_rate, saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading, overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance, is_active, source, verified_at")
          .eq("tenant_id", tenant!.id),
        dbUntyped.from("public_holidays").select("holiday_date").gte("holiday_date", from).lte("holiday_date", to),
        dbUntyped.from("employees").select("id, full_name, schads_level, schads_pay_point, schads_employment_type").eq("tenant_id", tenant!.id),
        dbUntyped.from("clients").select("id, name").eq("tenant_id", tenant!.id),
        dbUntyped.from("schads_worker_mapping")
          .select("employee_id, stream, classification_level, pay_point, employment_type")
          .eq("tenant_id", tenant!.id).eq("status", "confirmed"),
        dbUntyped.from("ndis_price_guide")
          .select("support_item_number, unit")
          .eq("tenant_id", tenant!.id),
        // Aged-care shifts bill a Support at Home service code, which lives in a
        // different table entirely. Reading only ndis_price_guide left every SaH
        // shift unit-less, so per-occurrence services were revenued as hours x price.
        dbUntyped.from("sah_price_guide")
          .select("service_code, unit")
          .eq("tenant_id", tenant!.id),
      ]);
      if (shiftsRes.error) throw new Error(shiftsRes.error.message);

      const holidays = (holidaysRes.data ?? []).map((h: any) => String(h.holiday_date).slice(0, 10));
      const rates = (ratesRes.data ?? []) as any[];

      // Resolve each worker's award coordinates the way payroll does: confirmed
      // mapping first, employee record second. Without this, every shift costed
      // at whatever level happened to be cheapest — margins were fiction.
      const profiles = new Map<string, { level: number | null; payPoint: number | null; stream: string | null; employmentType: string; isCasual: boolean }>();
      for (const e of (staffRes.data ?? []) as any[]) {
        const et = String(e.schads_employment_type || "").toLowerCase() === "casual" ? "casual" : "full_time_part_time";
        profiles.set(e.id, { level: e.schads_level ?? null, payPoint: e.schads_pay_point ?? null, stream: null, employmentType: et, isCasual: et === "casual" });
      }
      for (const m of (mappingRes.data ?? []) as any[]) {
        const et = m.employment_type ?? "full_time_part_time";
        profiles.set(m.employee_id, { level: m.classification_level ?? null, payPoint: m.pay_point ?? null, stream: m.stream ?? null, employmentType: et, isCasual: et === "casual" });
      }

      // Catalogue units so per-occurrence items (sleepover Each) report their
      // price once as revenue, matching the billing fix — not hours x price.
      // Keyed per segment so an NDIS item number can never resolve a unit for an
      // aged-care service code (or the reverse).
      const unitByItem = new Map<string, string>();
      for (const u of (unitsRes.data ?? []) as any[]) {
        if (u.support_item_number && u.unit) unitByItem.set(`ndis:${u.support_item_number}`, u.unit);
      }
      for (const u of (sahUnitsRes.data ?? []) as any[]) {
        if (u.service_code && u.unit) unitByItem.set(`aged_care:${u.service_code}`, u.unit);
      }

      const rows: ProfitRow[] = (shiftsRes.data ?? []).map((s: any) => {
        const p = s.employee_id ? profiles.get(s.employee_id) : undefined;
        const seg = segmentOf(s);
        const code = shiftBillingCode(s);
        return computeShiftProfit({
          ...(s as ProfitShiftInput),
          schads_level: p?.level ?? s.schads_level ?? null,
          pay_point: p?.payPoint ?? null,
          stream: p?.stream ?? null,
          employment_type: p?.employmentType ?? null,
          is_casual: p?.isCasual ?? false,
          billing_unit: code ? unitByItem.get(`${seg}:${code}`) ?? null : null,
        }, rates, holidays);
      });
      const names = new Map<string, string>();
      for (const e of staffRes.data ?? []) names.set(e.id, e.full_name ?? e.id);
      for (const c of clientsRes.data ?? []) names.set(c.id, c.name ?? c.id);
      return { rows, readiness: computeRateReadiness(rates), names };
    },
  });

  const view = useMemo(() => {
    if (!data) return null;
    const t = totals(data.rows);
    const dimFn =
      dim === "employee" ? (r: ProfitRow) => r.employeeId
      : dim === "client" ? (r: ProfitRow) => r.clientId
      : (r: ProfitRow) => r.serviceType;
    return { t, groups: groupBy(data.rows, dimFn).slice(0, 12), leaks: leakage(data.rows) };
  }, [data, dim]);

  if (isLoading) {
    return (
      <Card><CardContent className="py-10 flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Calculating shift profitability…
      </CardContent></Card>
    );
  }
  if (error || !data || !view) {
    return <Card><CardContent className="py-10 text-sm text-destructive">Couldn't load shift profitability.</CardContent></Card>;
  }

  const { t, groups, leaks } = view;
  const label = (id: string) => data.names.get(id) ?? id;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Shift profitability</CardTitle>
          <p className="text-sm text-muted-foreground">
            What each shift billed, what it cost to staff under the SCHADS award, and where margin is leaking.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Trustworthiness first. A margin built on placeholder rates is worse than no margin. */}
          {!data.readiness.cutOver && (
            <div className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3">
              <AlertTriangle className="h-4 w-4 text-destructive mt-0.5 shrink-0" />
              <div className="text-sm">
                <p className="font-medium text-destructive">These margins are provisional</p>
                <p className="text-muted-foreground">
                  {data.readiness.reason}. {data.readiness.legacyActive} placeholder rate(s) are still
                  active, so cost — and therefore every margin below — is not award-accurate. Complete
                  the award cutover in Settings before acting on these numbers.
                </p>
              </div>
            </div>
          )}
          {data.readiness.cutOver && t.unverifiedShifts > 0 && (
            <div className="flex gap-2 rounded-md border border-warning/40 bg-warning/5 p-3">
              <Info className="h-4 w-4 text-warning-emphasis mt-0.5 shrink-0" />
              <p className="text-sm text-muted-foreground">
                {t.unverifiedShifts} of {t.shifts} shifts were costed from a rate with no verification
                date. Their margins are indicative.
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-end gap-3">
            <div><Label className="text-xs">From</Label>
              <Input type="date" className="h-8 text-xs" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
            <div><Label className="text-xs">To</Label>
              <Input type="date" className="h-8 text-xs" value={to} onChange={(e) => setTo(e.target.value)} /></div>
            <div className="flex gap-1">
              {(["employee", "client", "serviceType"] as const).map((d) => (
                <Button key={d} size="sm" variant={dim === d ? "default" : "outline"} onClick={() => setDim(d)}>
                  {d === "employee" ? "By worker" : d === "client" ? "By client" : "By service"}
                </Button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2">
            <Stat label="Shifts" value={String(t.shifts)} />
            <Stat label="Hours" value={t.hours.toLocaleString("en-AU")} />
            <Stat label="Revenue" value={money(t.revenue)} />
            <Stat label="Staff cost" value={money(t.cost)} />
            <Stat label="Margin" value={money(t.margin)}
              sub={t.marginPct != null ? `${t.marginPct}%` : "—"}
              tone={t.margin < 0 ? "bad" : "ok"} />
          </div>
        </CardContent>
      </Card>

      {leaks.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <TrendingDown className="h-4 w-4 text-destructive" /> Margin leakage
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {leaks.map((l) => (
              <div key={l.kind} className="flex items-center justify-between gap-3 rounded border p-2">
                <div className="text-sm">
                  <span className="font-medium">{l.label}</span>
                  <span className="text-muted-foreground"> · {l.shifts} shift{l.shifts === 1 ? "" : "s"}</span>
                </div>
                {l.amount > 0 && <span className="font-mono text-sm tabular-nums text-destructive">{money(l.amount)}</span>}
              </div>
            ))}
            <p className="text-xs text-muted-foreground">
              Scoped to what a shift row can prove. "Completed but never invoiced" is not listed —
              client_shifts holds no invoice reference, so it cannot be established without guessing.
            </p>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <TrendingUp className="h-4 w-4" /> Worst margin first
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-xs text-muted-foreground">
                  <th className="text-left py-1.5">{dim === "serviceType" ? "Service" : dim === "client" ? "Client" : "Worker"}</th>
                  <th className="text-right">Shifts</th><th className="text-right">Hours</th>
                  <th className="text-right">Revenue</th><th className="text-right">Cost</th>
                  <th className="text-right">Margin</th><th className="text-right">%</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <tr key={g.key} className="border-b last:border-0">
                    <td className="py-1.5">{g.key === "(unassigned)" ? <span className="text-muted-foreground">(unassigned)</span> : label(g.key)}</td>
                    <td className="text-right font-mono tabular-nums">{g.shifts}</td>
                    <td className="text-right font-mono tabular-nums">{g.hours}</td>
                    <td className="text-right font-mono tabular-nums">{money(g.revenue)}</td>
                    <td className="text-right font-mono tabular-nums">{money(g.cost)}</td>
                    <td className={`text-right font-mono tabular-nums ${g.margin < 0 ? "text-destructive font-medium" : ""}`}>{money(g.margin)}</td>
                    <td className="text-right font-mono tabular-nums">{g.marginPct != null ? `${g.marginPct}%` : "—"}</td>
                  </tr>
                ))}
                {groups.length === 0 && (
                  <tr><td colSpan={7} className="py-6 text-center text-muted-foreground">No shifts in this period.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "ok" | "bad" }) {
  return (
    <div className="rounded border bg-background px-2.5 py-2">
      <div className={`font-mono text-lg tabular-nums ${tone === "bad" ? "text-destructive" : tone === "ok" ? "text-success" : ""}`}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}{sub ? ` · ${sub}` : ""}</div>
    </div>
  );
}
