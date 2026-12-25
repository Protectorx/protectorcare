import { orgToday } from "@/lib/org-date";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loader2, TrendingUp, AlertTriangle, Search } from "lucide-react";
import { format, parseISO } from "date-fns";
import {
  summariseParticipantUtilisation,
  summariseCohort,
  formatRatio,
  BAND_LABELS,
  type FundingBucketInput,
  type UtilisationBand,
  type ParticipantUtilisation,
} from "@/lib/sc-utilisation";

/**
 * Caseload budget utilisation for a plan manager / support coordinator.
 *
 * Fills the gap that made the portal read-only-ish: an entity could see a participant's buckets one
 * at a time, but had no way to see WHICH of their participants need attention. Monitoring plan
 * spend is the coordinator's actual recurring job — a participant who burns funding early loses
 * supports mid-plan, and one who barely spends gets a smaller plan at review.
 *
 * The maths lives in src/lib/sc-utilisation.ts (pure + unit-tested); this component only renders it.
 */

type CaseloadRow = {
  participant_id: string;
  participant_name: string | null;
  service_kind: string;
  entity_id: string;
  entity_name: string | null;
  engaged_since: string | null;
  care_plan_id: string | null;
  plan_start_date: string | null;
  plan_end_date: string | null;
  plan_status: string | null;
  management_type: string | null;
  plan_total_budget: number | null;
  buckets: FundingBucketInput[] | null;
};

const money = (n: number | null) =>
  n == null ? "—" : n.toLocaleString(undefined, { style: "currency", currency: "AUD", maximumFractionDigits: 0 });

const BAND_STYLE: Record<UtilisationBand, string> = {
  under: "bg-info/15 text-info border-info/15",
  attention: "bg-warning/15 text-warning-emphasis border-warning/15",
  on_track: "bg-success/15 text-success border-success/15",
  over: "bg-destructive/15 text-destructive border-destructive/15",
  unknown: "bg-muted text-muted-foreground",
};

const PACE_LABEL: Record<ParticipantUtilisation["pace"], string> = {
  underspending: "Underspending",
  on_pace: "On pace",
  overspending: "Overspending",
  exhausted: "Exhausted",
  unknown: "Not assessable",
};

const TILES: { band: UtilisationBand | "all"; label: string; hint: string }[] = [
  { band: "all", label: "Whole caseload", hint: "All engaged participants" },
  { band: "over", label: BAND_LABELS.over, hint: "Over 95% committed" },
  { band: "attention", label: BAND_LABELS.attention, hint: "50–70% used" },
  { band: "on_track", label: BAND_LABELS.on_track, hint: "70–95% used" },
  { band: "under", label: BAND_LABELS.under, hint: "Under 50% used" },
];

export default function CaseloadUtilisationPanel({ onOpenParticipant }: { onOpenParticipant?: (id: string) => void }) {
  const [band, setBand] = useState<UtilisationBand | "all">("all");
  const [q, setQ] = useState("");

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["entity_caseload_utilisation"],
    queryFn: async () => {
      const { data, error } = await dbRpc<CaseloadRow[]>("get_entity_caseload_utilisation");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  // asOf is passed explicitly — the engine never reads the clock itself, so it stays pure/testable.
  const asOf = useMemo(() => orgToday(), []);

  const computed = useMemo(
    () =>
      rows.map((r) => ({
        row: r,
        participantId: r.participant_id,
        participantName: r.participant_name || "Participant",
        utilisation: summariseParticipantUtilisation(Array.isArray(r.buckets) ? r.buckets : [], {
          planStartDate: r.plan_start_date,
          planEndDate: r.plan_end_date,
          asOf,
        }),
      })),
    [rows, asOf],
  );

  const cohort = useMemo(() => summariseCohort(computed), [computed]);

  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return computed
      .filter((c) => band === "all" || c.utilisation.band === band)
      .filter((c) => !needle || c.participantName.toLowerCase().includes(needle))
      .sort((a, b) => (b.utilisation.ratio ?? -1) - (a.utilisation.ratio ?? -1));
  }, [computed, band, q]);

  if (isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-destructive flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Couldn't load budget utilisation: {(error as Error).message}
        </CardContent>
      </Card>
    );
  }

  if (rows.length === 0) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">
          No participants are currently engaged with your business, so there is no budget to track.
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {/* RAG tiles — click to filter the table. */}
      <div className="grid gap-3 grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
        {TILES.map((t) => {
          const count = t.band === "all" ? cohort.total : cohort.byBand[t.band];
          const pct = cohort.total > 0 ? Math.round((count / cohort.total) * 100) : 0;
          const active = band === t.band;
          return (
            <button
              key={t.band}
              type="button"
              onClick={() => setBand(t.band)}
              className={`text-left rounded-lg border p-3 transition-colors ${
                active ? "border-primary ring-1 ring-primary" : "border-border hover:border-primary/40"
              }`}
            >
              <p className="text-2xl font-semibold tabular-nums">{count}</p>
              <p className="text-xs font-medium mt-0.5">{t.label}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                {t.band === "all" ? t.hint : `${pct}% of caseload · ${t.hint}`}
              </p>
            </button>
          );
        })}
      </div>

      {/* Cohort totals. */}
      <Card>
        <CardContent className="py-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
          <span className="flex items-center gap-1.5 font-medium">
            <TrendingUp className="h-4 w-4 text-muted-foreground" /> Caseload total
          </span>
          <span className="text-muted-foreground">
            Allocated <span className="tabular-nums text-foreground">{money(cohort.allocated)}</span>
          </span>
          <span className="text-muted-foreground">
            Used <span className="tabular-nums text-foreground">{money(cohort.used)}</span>
          </span>
          <span className="text-muted-foreground">
            Utilisation <span className="tabular-nums text-foreground">{formatRatio(cohort.ratio)}</span>
          </span>
          {cohort.needsAttention.length > 0 && (
            <Badge variant="outline" className="border-warning/15 bg-warning/15 text-warning-emphasis">
              {cohort.needsAttention.length} need{cohort.needsAttention.length === 1 ? "s" : ""} attention
            </Badge>
          )}
        </CardContent>
      </Card>

      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search participants…" className="pl-8 h-9" />
        </div>
        {band !== "all" && (
          <Button variant="ghost" size="sm" onClick={() => setBand("all")}>
            Clear filter
          </Button>
        )}
      </div>

      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Participant</TableHead>
                  <TableHead>Plan period</TableHead>
                  <TableHead className="text-right">Allocated</TableHead>
                  <TableHead className="text-right">Used</TableHead>
                  <TableHead className="text-right">Remaining</TableHead>
                  <TableHead>Utilisation</TableHead>
                  <TableHead>Pace</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center text-sm text-muted-foreground py-8">
                      No participants match this filter.
                    </TableCell>
                  </TableRow>
                ) : (
                  visible.map((c) => {
                    const u = c.utilisation;
                    return (
                      <TableRow
                        key={c.participantId}
                        className={onOpenParticipant ? "cursor-pointer" : ""}
                        onClick={() => onOpenParticipant?.(c.participantId)}
                      >
                        <TableCell>
                          <p className="font-medium text-sm">{c.participantName}</p>
                          {u.flags.length > 0 && (
                            <p className="text-[11px] text-warning-emphasis mt-0.5">{u.flags[0]}</p>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                          {c.row.plan_start_date && c.row.plan_end_date ? (
                            <>
                              {format(parseISO(c.row.plan_start_date), "dd MMM yy")} –{" "}
                              {format(parseISO(c.row.plan_end_date), "dd MMM yy")}
                              {u.daysRemaining != null && (
                                <span className="block">
                                  {u.daysRemaining >= 0 ? `${u.daysRemaining} days left` : "ended"}
                                </span>
                              )}
                            </>
                          ) : (
                            "No plan dates"
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-sm">{money(u.allocated)}</TableCell>
                        <TableCell className="text-right tabular-nums text-sm">{money(u.used)}</TableCell>
                        <TableCell className="text-right tabular-nums text-sm">{money(u.remaining)}</TableCell>
                        <TableCell className="min-w-[140px]">
                          <div className="flex items-center gap-2">
                            <Progress value={Math.min(100, Math.round((u.ratio ?? 0) * 100))} className="h-1.5 flex-1" />
                            <span className="text-xs tabular-nums w-9 text-right">{formatRatio(u.ratio)}</span>
                          </div>
                          <Badge variant="outline" className={`mt-1 text-[10px] ${BAND_STYLE[u.band]}`}>
                            {BAND_LABELS[u.band]}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs">
                          <span
                            className={
                              u.pace === "overspending" || u.pace === "exhausted"
                                ? "text-destructive font-medium"
                                : u.pace === "underspending"
                                  ? "text-info"
                                  : "text-muted-foreground"
                            }
                          >
                            {PACE_LABEL[u.pace]}
                          </span>
                          {u.exhaustsBeforePlanEnd && u.projectedExhaustDate && (
                            <span className="block text-[11px] text-destructive">
                              runs out ~{format(parseISO(u.projectedExhaustDate), "dd MMM yy")}
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <p className="text-[11px] text-muted-foreground">
        Utilisation counts committed funds as used. Pace compares spend against how much of the plan has
        elapsed; the projected run-out date is a straight-line estimate from spending so far, not a forecast.
      </p>
    </div>
  );
}
