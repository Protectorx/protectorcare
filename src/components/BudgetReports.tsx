// Budget Reports — allocated vs committed vs spent per support category, a burn-down over the
// plan period, and the buckets drifting furthest from their glide path.
//
// Data: funding_buckets (allocated_amount + the trigger-computed spent_amount / committed_amount),
// budget_ledger (commit/debit rows — the source of truth the burn-down is drawn from), care_plans
// (plan_start_date / plan_end_date for the period). Nothing here writes money. All shaping lives in
// src/lib/budget-report-data.ts (unit-tested); this file is queries + presentation.
import { useMemo, useState } from "react";
import { fetchAllById, REPORT_MAX_ROWS } from "@/lib/paged-query";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { useActiveSegment } from "@/contexts/ActiveSegmentContext";
import { cn } from "@/lib/utils";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  BarChart, Bar, Cell, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine,
} from "recharts";
import CarePlanUpload from "@/components/client-management/CarePlanUpload";
import {
  type BucketRow, type LedgerRow, type PlanRow, type Pace, type VarianceFlag,
  addDays, localDate, formatAud, formatAudCompact, formatSignedAud, formatPeriodLabel,
  summarizeBuckets, hasBudget, groupByCategory, resolvePeriod, buildBurnDown,
  computePace, computeRunway, topVariances,
} from "@/lib/budget-report-data";
import { ellipsise } from "@/lib/display-format";

// Modernist mono-accent: the series are neutral ink steps; the accent is reserved for
// "needs attention" (an over-committed category). Tokens only — see --chart-* in index.css.
const SERIES = {
  allocated: "hsl(var(--foreground) / 0.18)",
  committed: "hsl(var(--chart-4))",
  spent: "hsl(var(--chart-2))",
  ideal: "hsl(var(--foreground) / 0.28)",
  attention: "hsl(var(--chart-1))",
} as const;
const TICK = { fontSize: 11, fill: "hsl(var(--muted-foreground))" } as const;
const GRID = "hsl(var(--border) / 0.35)";
const VARIANCE_LIMIT = 8;

// Tab deep-links into Client Management (this report renders inside it). The page seeds its tab
// from ?tab= on mount only, so an in-page <Link> would change the URL without switching the tab;
// reloadDocument makes it a real navigation. Routes verified in src/App.tsx.
const CARE_PLANS_TAB = "/client-management?tab=care_plans";
const SHIFTS_TAB = "/client-management?tab=schedule";

type ClientOption = { id: string; name: string | null };

export default function BudgetReports() {
  const { tenant } = useAuth();
  const { activeSegment } = useActiveSegment();
  const qc = useQueryClient();
  const [selectedClient, setSelectedClient] = useState<string>("all");
  const [showAllVariances, setShowAllVariances] = useState(false);
  const uploadSegment: "ndis" | "aged_care" = activeSegment === "aged_care" ? "aged_care" : "ndis";
  // Local calendar day (the tenant's browser), so "today" matches how ledger rows are bucketed.
  const today = useMemo(() => localDate(new Date().toISOString()), []);

  const { data: clients = [] } = useQuery<ClientOption[]>({
    queryKey: ["budget_report_clients", tenant?.id],
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name")
        .eq("tenant_id", tenant!.id).is("deleted_at", null).order("name");
      if (error) throw error;
      return (data || []) as ClientOption[];
    },
    enabled: !!tenant,
  });

  const bucketsQ = useQuery<BucketRow[]>({
    queryKey: ["funding_buckets", tenant?.id, selectedClient],
    queryFn: async () => {
      let query = dbUntyped.from("funding_buckets")
        .select("id, client_id, care_plan_id, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, clients(name)")
        .eq("tenant_id", tenant!.id).eq("is_active", true);
      if (selectedClient !== "all") query = query.eq("client_id", selectedClient);
      const { data, error } = await query;
      if (error) throw error;
      return (data || []) as BucketRow[];
    },
    enabled: !!tenant,
  });
  const buckets = useMemo(() => bucketsQ.data ?? [], [bucketsQ.data]);
  const bucketIds = useMemo(() => buckets.map((b) => b.id).sort(), [buckets]);
  const planIds = useMemo(
    () => [...new Set(buckets.map((b) => b.care_plan_id).filter((id): id is string => !!id))].sort(),
    [buckets],
  );

  const plansQ = useQuery<PlanRow[]>({
    queryKey: ["budget_report_plans", tenant?.id, planIds],
    queryFn: async () => {
      const { data, error } = await supabase.from("care_plans")
        .select("id, plan_start_date, plan_end_date").in("id", planIds);
      if (error) throw error;
      return (data || []) as PlanRow[];
    },
    enabled: !!tenant && planIds.length > 0,
  });
  const plans = useMemo(() => plansQ.data ?? [], [plansQ.data]);

  // The whole ledger for these buckets (not date-filtered): the burn-down must land on the same
  // end-point the recompute trigger wrote into the bucket columns.
  const ledgerQ = useQuery<LedgerRow[]>({
    queryKey: ["budget_report_ledger", tenant?.id, bucketIds],
    queryFn: async () => {
      // every entry, a page at a time by id (the data API returns at most 1,000 a request, so the old .limit(10000)
      // got 1,000 and the burn-down ended short); over REPORT_MAX_ROWS it refuses rather than draw a wrong line (SEC4).
      // Then in time order, as the burn-down walks them.
      const { rows } = await fetchAllById<LedgerRow & { id: string }>(() => supabase.from("budget_ledger")
        .select("id, funding_bucket_id, entry_type, amount, created_at")
        .eq("tenant_id", tenant!.id)
        .in("funding_bucket_id", bucketIds)
        .in("entry_type", ["commit", "debit"]), {
        max: REPORT_MAX_ROWS,
        hint: "this budget has more ledger entries than the report can read in the browser; contact support",
      });
      return rows.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1));
    },
    enabled: !!tenant && bucketIds.length > 0,
  });
  const ledger = useMemo(() => ledgerQ.data ?? [], [ledgerQ.data]);

  const report = useMemo(() => {
    const summary = summarizeBuckets(buckets);
    const period = resolvePeriod(buckets, plans, { start: addDays(today, -90), end: today });
    const burn = period ? buildBurnDown(buckets, ledger, period, today) : null;
    return {
      summary,
      budgeted: hasBudget(buckets),
      categories: groupByCategory(buckets),
      period,
      burn,
      pace: computePace(summary, period, today),
      runway: computeRunway(summary, period, today),
      variances: topVariances(buckets, plans, today, showAllVariances ? buckets.length : VARIANCE_LIMIT),
    };
  }, [buckets, plans, ledger, today, showAllVariances]);
  const { summary, budgeted, categories, period, burn, pace, runway, variances } = report;

  const clientName = selectedClient === "all" ? null : (clients.find((c) => c.id === selectedClient)?.name ?? "this client");
  const scopeLabel = clientName ?? "all clients";
  const refreshBuckets = () => qc.invalidateQueries({ queryKey: ["funding_buckets"] });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Budget Reports</h1>
          <p className="text-muted-foreground text-sm">Allocation, commitments and spend against each funding plan</p>
        </div>
        <div>
          <Label className="text-xs" htmlFor="budget-report-client">Client</Label>
          <Select value={selectedClient} onValueChange={(v) => { setSelectedClient(v); setShowAllVariances(false); }}>
            <SelectTrigger id="budget-report-client" className="w-56"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All clients</SelectItem>
              {clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name ?? "Unnamed client"}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      {bucketsQ.isPending ? (
        <p className="text-sm text-muted-foreground py-12 text-center" role="status">Loading budget data…</p>
      ) : bucketsQ.isError ? (
        <Card><CardContent className="py-8 text-sm text-muted-foreground">
          Could not load funding buckets: {(bucketsQ.error as Error).message}
        </CardContent></Card>
      ) : !budgeted ? (
        <NoBudgetState
          bucketCount={buckets.length}
          clientName={clientName}
          segment={uploadSegment}
          onPlanCreated={refreshBuckets}
          onShowAll={() => setSelectedClient("all")}
        />
      ) : ledgerQ.isError ? (
        // not an empty ledger: a burn-down drawn without it would show nothing spent (SEC4)
        <Card><CardContent className="py-8 text-sm text-muted-foreground" role="alert" data-testid="ledger-error">
          Could not load the budget ledger: {(ledgerQ.error as Error).message}
        </CardContent></Card>
      ) : (
        <>
          {/* KPI row — Modernist: 2px top rule, uppercase kicker, accent only when attention is needed */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
            <Tile kicker="Allocated" value={formatAud(summary.allocated)} note={`${summary.bucketCount} bucket${summary.bucketCount === 1 ? "" : "s"} · ${scopeLabel}`} />
            <Tile kicker="Spent" value={formatAud(summary.spent)} note={summary.utilisationPct != null ? `${summary.utilisationPct}% of allocation` : "no allocation"} />
            <Tile kicker="Committed" value={formatAud(summary.committed)} note="held at roster, released on invoice" />
            <Tile
              kicker="Available"
              value={formatAud(summary.available)}
              note={summary.available < 0 ? "over-committed" : summary.commitmentPct != null ? `${summary.commitmentPct}% committed or spent` : undefined}
              attention={summary.available < 0}
            />
            <Tile
              kicker="Runway"
              value={runway.daysOfRunway != null ? `${runway.daysOfRunway} day${runway.daysOfRunway === 1 ? "" : "s"}` : "—"}
              note={runway.dailyBurn != null && runway.exhaustionDate
                ? `${formatAud(runway.dailyBurn)}/day · runs out ${formatPeriodLabel(runway.exhaustionDate, true)}`
                : "no spend recorded yet"}
              attention={runway.exhaustsBeforePeriodEnd || (runway.daysOfRunway != null && runway.daysOfRunway < 30)}
            />
          </div>

          <div className="grid lg:grid-cols-2 gap-6">
            {/* Allocated vs committed vs spent per category */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Allocated vs committed vs spent</CardTitle>
                <p className="text-xs text-muted-foreground">By support category · {scopeLabel}</p>
              </CardHeader>
              <CardContent>
                <SeriesLegend items={[
                  { label: "Allocated", color: SERIES.allocated },
                  { label: "Committed", color: SERIES.committed },
                  { label: "Spent", color: SERIES.spent },
                  ...(categories.some((c) => c.overCommitted) ? [{ label: "Spent — over-committed", color: SERIES.attention }] : []),
                ]} />
                <div className="overflow-x-auto">
                  <div
                    className="min-w-[520px]"
                    role="img"
                    aria-label={`Allocated, committed and spent by support category for ${scopeLabel}: ${categories.map((c) => `${c.name} ${formatAud(c.spent)} spent of ${formatAud(c.allocated)}`).join("; ")}`}
                  >
                    <ResponsiveContainer width="100%" height={Math.max(200, 32 + categories.length * 64)}>
                      <BarChart data={categories} layout="vertical" barSize={12} barGap={2} barCategoryGap={18} margin={{ top: 4, right: 20, left: 4, bottom: 4 }}>
                        <CartesianGrid horizontal={false} stroke={GRID} />
                        <XAxis type="number" tickFormatter={formatAudCompact} tick={TICK} tickLine={false} axisLine={false} />
                        <YAxis type="category" dataKey="name" width={150} tick={<CategoryTick />} tickLine={false} axisLine={false} interval={0} />
                        <Tooltip content={<AudTooltip />} cursor={{ fill: "hsl(var(--foreground) / 0.04)" }} />
                        <Bar dataKey="allocated" name="Allocated" fill={SERIES.allocated} isAnimationActive={false} />
                        <Bar dataKey="committed" name="Committed" fill={SERIES.committed} isAnimationActive={false} />
                        <Bar dataKey="spent" name="Spent" fill={SERIES.spent} isAnimationActive={false}>
                          {categories.map((c) => <Cell key={c.key} fill={c.overCommitted ? SERIES.attention : SERIES.spent} />)}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Burn-down over the plan period */}
            <Card>
              <CardHeader>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <CardTitle className="text-base">Burn-down</CardTitle>
                    <p className="text-xs text-muted-foreground">
                      {period?.source === "plan" && `Plan period ${formatPeriodLabel(period.start, true)} – ${formatPeriodLabel(period.end, true)}`}
                      {period?.source === "bucket" && `Bucket effective dates ${formatPeriodLabel(period.start, true)} – ${formatPeriodLabel(period.end, true)}`}
                      {period?.source === "fallback" && "No plan dates on file — showing the last 90 days"}
                    </p>
                  </div>
                  <PaceBadge pace={pace} />
                </div>
              </CardHeader>
              <CardContent>
                {!burn || !burn.hasMovement ? (
                  <MovementEmptyState scopeLabel={scopeLabel} />
                ) : (
                  <>
                    <SeriesLegend items={[
                      { label: "Remaining", color: SERIES.spent },
                      { label: "After commitments", color: SERIES.committed },
                      { label: "Glide path", color: SERIES.ideal },
                    ]} />
                    <div className="overflow-x-auto">
                      <div
                        className="min-w-[520px]"
                        role="img"
                        aria-label={`Remaining budget over the plan period for ${scopeLabel}: ${formatAud(burn.allocated)} allocated, ${formatAud(burn.spentInPeriod)} spent so far, ${burn.granularity === "week" ? "weekly" : "daily"} points`}
                      >
                        <ResponsiveContainer width="100%" height={280}>
                          <LineChart data={burn.points} margin={{ top: 8, right: 20, left: 4, bottom: 4 }}>
                            <CartesianGrid vertical={false} stroke={GRID} />
                            <XAxis dataKey="date" tickFormatter={(d) => formatPeriodLabel(String(d))} tick={TICK} tickLine={false} axisLine={false} minTickGap={28} />
                            <YAxis tickFormatter={formatAudCompact} tick={TICK} tickLine={false} axisLine={false} width={56} />
                            <Tooltip content={<AudTooltip labelFormatter={(d) => formatPeriodLabel(String(d), true)} />} cursor={{ stroke: "hsl(var(--border))" }} />
                            {todayTick(burn.points.map((p) => p.date), today) && (
                              <ReferenceLine
                                x={todayTick(burn.points.map((p) => p.date), today)!}
                                stroke="hsl(var(--muted-foreground))"
                                strokeWidth={1}
                                label={{ value: "Today", position: "insideTopRight", fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
                              />
                            )}
                            <Line type="linear" dataKey="ideal" name="Glide path" stroke={SERIES.ideal} strokeWidth={1.5} dot={false} isAnimationActive={false} />
                            <Line type="stepAfter" dataKey="afterCommitments" name="After commitments" stroke={SERIES.committed} strokeWidth={2} dot={false} activeDot={{ r: 4 }} connectNulls={false} isAnimationActive={false} />
                            <Line type="stepAfter" dataKey="remaining" name="Remaining" stroke={SERIES.spent} strokeWidth={2} dot={false} activeDot={{ r: 4 }} connectNulls={false} isAnimationActive={false} />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Top variances */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Top variances</CardTitle>
              <p className="text-xs text-muted-foreground">
                Expected to date is each bucket's pro-rata share of its allocation for the part of the plan period already elapsed. Variance = spent − expected; positive means spending ahead of the plan.
              </p>
            </CardHeader>
            <CardContent>
              {!burn?.hasMovement ? (
                <p className="text-sm text-muted-foreground py-4">
                  Variances are measured against the budget ledger and appear once the first shift is rostered or invoiced against {scopeLabel}.
                </p>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <Table className="min-w-[760px]">
                      <TableHeader>
                        <TableRow>
                          <TableHead>Category</TableHead>
                          {selectedClient === "all" && <TableHead>Client</TableHead>}
                          <TableHead className="text-right">Allocated</TableHead>
                          <TableHead className="text-right">Spent</TableHead>
                          <TableHead className="text-right">Committed</TableHead>
                          <TableHead className="text-right">Available</TableHead>
                          <TableHead className="text-right">Expected to date</TableHead>
                          <TableHead className="text-right">Variance</TableHead>
                          <TableHead>Status</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {variances.map((r) => (
                          <TableRow key={r.bucketId} className="data-table-row">
                            <TableCell className="font-medium">{r.category}</TableCell>
                            {selectedClient === "all" && <TableCell className="text-muted-foreground">{r.clientName ?? "—"}</TableCell>}
                            <TableCell className="text-right tabular-nums">{formatAud(r.allocated, { cents: true })}</TableCell>
                            <TableCell className="text-right tabular-nums">{formatAud(r.spent, { cents: true })}</TableCell>
                            <TableCell className="text-right tabular-nums">{formatAud(r.committed, { cents: true })}</TableCell>
                            <TableCell className={cn("text-right tabular-nums", r.available < 0 && "text-primary font-medium")}>{formatAud(r.available, { cents: true })}</TableCell>
                            <TableCell className="text-right tabular-nums">{formatAud(r.expectedToDate, { cents: true })}</TableCell>
                            <TableCell className={cn("text-right tabular-nums", r.flag === "over_pace" && "text-primary font-medium")}>
                              {formatSignedAud(r.paceVariance)}
                              {r.paceVariancePct != null && <span className="text-muted-foreground"> ({r.paceVariancePct > 0 ? "+" : ""}{r.paceVariancePct}%)</span>}
                            </TableCell>
                            <TableCell><FlagBadge flag={r.flag} /></TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  {buckets.length > VARIANCE_LIMIT && (
                    <Button variant="ghost" size="sm" className="mt-2" onClick={() => setShowAllVariances((v) => !v)}>
                      {showAllVariances ? `Show top ${VARIANCE_LIMIT}` : `Show all ${buckets.length} buckets`}
                    </Button>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

// ---------- presentation pieces ----------

function Tile({ kicker, value, note, attention }: { kicker: string; value: string; note?: string; attention?: boolean }) {
  return (
    <div className="kpi-card">
      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">{kicker}</p>
      <p className={cn("text-2xl font-bold tracking-tight mt-1", attention && "text-primary")}>{value}</p>
      {note && <p className="text-xs text-muted-foreground mt-1 truncate" title={note}>{note}</p>}
    </div>
  );
}

// Category axis labels sit in a 150px gutter; at 11px that is ~24 characters. Recharts renders
// them as plain SVG text, so anything longer was sliced mid-word by the chart edge with no
// indication (QA 2026-09-24). Truncate deliberately and keep the full name in a tooltip.
const Y_AXIS_LABEL_CHARS = 24;
function CategoryTick({ x, y, payload }: { x?: number; y?: number; payload?: { value?: string | number } }) {
  const full = String(payload?.value ?? "");
  return (
    <text x={x} y={y} dy={4} textAnchor="end" fontSize={TICK.fontSize} fill={TICK.fill}>
      <title>{full}</title>
      {ellipsise(full, Y_AXIS_LABEL_CHARS)}
    </text>
  );
}

function SeriesLegend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground mb-2" aria-label="Series">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5" style={{ background: i.color }} aria-hidden />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

type TooltipItem = { name?: string; value?: number | string | null; color?: string };
function AudTooltip({ active, payload, label, labelFormatter }: {
  active?: boolean;
  payload?: TooltipItem[];
  label?: string | number;
  labelFormatter?: (label: string | number) => string;
}) {
  if (!active || !payload?.length) return null;
  const rows = payload.filter((p) => p.value != null && p.value !== "");
  if (!rows.length) return null;
  return (
    <div className="border border-border bg-popover text-popover-foreground px-3 py-2 text-xs shadow-sm">
      {label != null && <p className="font-medium mb-1">{labelFormatter ? labelFormatter(label) : String(label)}</p>}
      {rows.map((p) => (
        <div key={p.name} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span className="inline-block h-2 w-2" style={{ background: p.color }} aria-hidden />
            {p.name}
          </span>
          <span className="font-medium tabular-nums">{formatAud(Number(p.value), { cents: true })}</span>
        </div>
      ))}
    </div>
  );
}

/** The last drawn x-tick on or before today (ReferenceLine needs an existing category value). */
function todayTick(dates: string[], today: string): string | null {
  let last: string | null = null;
  for (const d of dates) { if (d <= today) last = d; else break; }
  return last;
}

function PaceBadge({ pace }: { pace: Pace }) {
  switch (pace.status) {
    case "over_pace":
      return <Badge variant="destructive">Over pace {formatSignedAud(pace.variance)}</Badge>;
    case "under_pace":
      return <Badge variant="secondary">Under pace {formatSignedAud(pace.variance)}</Badge>;
    case "on_pace":
      return <Badge variant="outline">On pace</Badge>;
    case "not_started":
      return <Badge variant="outline">Plan not started</Badge>;
    default:
      return null;
  }
}

function FlagBadge({ flag }: { flag: VarianceFlag }) {
  switch (flag) {
    case "overspent": return <Badge variant="destructive">Overspent</Badge>;
    case "over_pace": return <Badge variant="destructive">Over pace</Badge>;
    case "under_pace": return <Badge variant="secondary">Under pace</Badge>;
    case "on_pace": return <Badge variant="outline">On pace</Badge>;
    default: return <Badge variant="outline">No plan dates</Badge>;
  }
}

// ---------- empty states ----------

function NoBudgetState({ bucketCount, clientName, segment, onPlanCreated, onShowAll }: {
  bucketCount: number;
  clientName: string | null;
  segment: "ndis" | "aged_care";
  onPlanCreated: () => void;
  onShowAll: () => void;
}) {
  const title = bucketCount > 0
    ? "No allocation on file"
    : clientName ? `No funding plan for ${clientName}` : "No funding plans yet";
  const body = bucketCount > 0
    ? `${bucketCount} funding bucket${bucketCount === 1 ? "" : "s"} exist${bucketCount === 1 ? "s" : ""} for ${clientName ?? "this tenant"} but none carries an allocated amount, so there is nothing to chart. Re-upload the plan or set the allocation on the Care Plans tab.`
    : "This report shows allocated vs committed vs spent for every support category, a burn-down across each plan period, and the buckets drifting furthest from their glide path. Funding buckets are created when a care plan is uploaded and its supports are extracted — upload the first plan to start.";
  return (
    <Card>
      <CardContent className="py-14 px-6 flex flex-col items-center text-center">
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground mb-2">Budget Reports</p>
        <h2 className="text-lg font-semibold mb-2">{title}</h2>
        <p className="text-sm text-muted-foreground max-w-md mb-6">{body}</p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <CarePlanUpload segment={segment} onPlanCreated={onPlanCreated} />
          <Button asChild variant="outline"><Link to={CARE_PLANS_TAB} reloadDocument>Open Care Plans</Link></Button>
          {segment === "aged_care" && (
            <Button asChild variant="outline"><Link to="/settings/sah-budgets">Provision a Support at Home quarter budget</Link></Button>
          )}
          {clientName && <Button variant="ghost" onClick={onShowAll}>Show all clients</Button>}
        </div>
      </CardContent>
    </Card>
  );
}

function MovementEmptyState({ scopeLabel }: { scopeLabel: string }) {
  return (
    <div className="py-10 px-4 flex flex-col items-center text-center">
      <h3 className="text-base font-semibold mb-2">No budget movement yet</h3>
      <p className="text-sm text-muted-foreground max-w-md mb-5">
        The burn-down is drawn from the budget ledger: a commit is written when a shift is rostered against this budget and a debit when it is invoiced. Neither has happened yet for {scopeLabel}, so the remaining balance still equals the allocation.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button asChild size="sm"><Link to={SHIFTS_TAB} reloadDocument>Roster a shift</Link></Button>
        <Button asChild size="sm" variant="outline"><Link to="/planning">View the roster</Link></Button>
      </div>
    </div>
  );
}
