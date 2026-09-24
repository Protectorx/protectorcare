import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Star, Users, ShieldCheck, HeartPulse, MessageSquareText, AlertCircle, Info } from "lucide-react";
import { MetricValue } from "@/components/dashboard/MetricValue";
import { NOT_COMPUTABLE_TITLE } from "@/lib/metric-format";
import { useTenantCapabilities } from "@/hooks/use-tenant-capabilities";

// Indicative residential aged-care Quality Indicators ("Star Ratings"). ACQSC computes the OFFICIAL
// Star Rating quarterly from four sub-categories (Compliance, Quality Measures, Residents'
// Experience, Staffing) using its own algorithm/thresholds — we do NOT reproduce that. This is an
// internal readiness view that rolls up the signals the platform actually holds, and fails closed
// where data is absent (e.g. no residents' experience survey). Numbers here are indicative only.

const PERIOD_DAYS = 90;

type SubScore = { stars: number | null; label: string; detail: string };

function starsFromPct(pct: number): number {
  if (pct >= 95) return 5; if (pct >= 85) return 4; if (pct >= 70) return 3; if (pct >= 50) return 2; return 1;
}

function StarRow({ value }: { value: number | null }) {
  if (value == null) return <span className="text-xs text-muted-foreground" title={NOT_COMPUTABLE_TITLE}>Not computable</span>;
  return (
    <div className="flex gap-0.5" title={`${value} of 5 (indicative)`}>
      {[1, 2, 3, 4, 5].map((i) => (
        // fill-current: no raw palette classes (Modernist) — the fill follows the semantic text token.
        <Star key={i} className={`h-4 w-4 ${i <= value ? "fill-current text-warning-emphasis" : "text-muted-foreground/30"}`} />
      ))}
    </div>
  );
}

export function StarRatingsTab() {
  const { tenant } = useAuth();
  // Star Ratings / Quality Indicators are published for RESIDENTIAL services only —
  // a Support at Home provider is never rated on them.
  const { residentialAgedCare, isLoading: capsLoading } = useTenantCapabilities();
  const tenantId = tenant?.id;
  const since = useMemo(() => { const d = new Date(); d.setDate(d.getDate() - PERIOD_DAYS); return d.toISOString().split("T")[0]; }, []);
  const nowIso = new Date().toISOString();

  // Staffing — care minutes vs the loaded sector-baseline target.
  const { data: staffing = { stars: null, label: "Staffing (Care Minutes)", detail: "Loading…" } as SubScore } = useQuery({
    queryKey: ["star_staffing", tenantId, since],
    queryFn: async (): Promise<SubScore> => {
      const [{ data: entries, error: e1 }, { data: target, error: e2 }] = await Promise.all([
        dbUntyped.from("care_minute_entries").select("rn_minutes, en_minutes, pcw_minutes").eq("tenant_id", tenantId!).gte("entry_date", since),
        dbUntyped.from("care_minute_targets").select("rn_minutes_target, total_minutes_target").eq("tenant_id", tenantId!).is("an_acc_class", null).lte("effective_from", nowIso.split("T")[0]).order("effective_from", { ascending: false }).limit(1).maybeSingle(),
      ]);
      if (e1) throw e1; if (e2) throw e2;
      const rows = (entries ?? []) as any[];
      if (!target) return { stars: null, label: "Staffing (Care Minutes)", detail: "No care-minute target loaded — set one to score staffing." };
      if (rows.length === 0) return { stars: null, label: "Staffing (Care Minutes)", detail: "No care-minute entries in the last 90 days." };
      const met = rows.filter((r) => (Number(r.rn_minutes) + Number(r.en_minutes) + Number(r.pcw_minutes)) >= Number((target as any).total_minutes_target) && Number(r.rn_minutes) >= Number((target as any).rn_minutes_target)).length;
      const pct = Math.round((met / rows.length) * 100);
      return { stars: starsFromPct(pct), label: "Staffing (Care Minutes)", detail: `${pct}% of ${rows.length} resident-days met the RN + total target` };
    },
    enabled: !!tenantId,
  });

  // Compliance — open + overdue regulatory (SIRS) notifications.
  const { data: compliance = { stars: null, label: "Compliance (SIRS)", detail: "Loading…" } as SubScore } = useQuery({
    queryKey: ["star_compliance", tenantId],
    queryFn: async (): Promise<SubScore> => {
      const { data, error } = await dbUntyped.from("regulatory_notifications").select("status, due_at, submitted_at").eq("tenant_id", tenantId!);
      if (error) throw error;
      const rows = (data ?? []) as any[];
      // An EMPTY register is not evidence of compliance — it used to score five stars. Fail closed.
      if (rows.length === 0) return { stars: null, label: "Compliance (SIRS)", detail: "No regulatory notifications recorded yet — not computable." };
      const open = rows.filter((r) => !r.submitted_at && r.status !== "submitted" && r.status !== "resolved" && r.status !== "closed");
      const overdue = open.filter((r) => r.due_at && r.due_at < nowIso);
      const stars = overdue.length > 0 ? (overdue.length >= 3 ? 1 : 2) : open.length === 0 ? 5 : 4;
      return { stars, label: "Compliance (SIRS)", detail: `${open.length} open notification${open.length === 1 ? "" : "s"}${overdue.length ? `, ${overdue.length} OVERDUE` : ""}` };
    },
    enabled: !!tenantId,
  });

  // Quality Measures — incident-derived indicators (partial; official set has 5 clinical measures).
  // No zero-filled default: while loading (or on error) the counts are unknown and render "—".
  const { data: quality } = useQuery({
    queryKey: ["star_quality", tenantId, since],
    queryFn: async () => {
      const { data, error } = await supabase.from("incidents").select("incident_type").eq("tenant_id", tenantId!).gte("created_at", since);
      if (error) throw error;
      const rows = (data ?? []) as { incident_type: string }[];
      const c = (t: string[]) => rows.filter((r) => t.includes(r.incident_type)).length;
      return { falls: c(["fall"]), meds: c(["medication_error"]), restraint: c(["restrictive_practice", "unauthorised_use_of_restraint"]), total: rows.length };
    },
    enabled: !!tenantId,
  });

  const computed = [staffing.stars, compliance.stars].filter((s): s is number => s != null);
  const overall = computed.length ? Math.round(computed.reduce((a, b) => a + b, 0) / computed.length) : null;

  // Placed after every hook so the guard can never change the hook order.
  if (!capsLoading && !residentialAgedCare) {
    return (
      <div className="rounded-md border border-border p-6 text-sm text-muted-foreground">
        <p className="font-medium text-foreground">Residential aged care is not enabled</p>
        <p className="mt-1">
          Quality Indicators and Star Ratings are published for residential aged-care services only —
          they do not apply to Support at Home. Switch it on in Settings → Care Services if you run a
          residential service.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold flex items-center gap-2"><Star className="h-5 w-5 text-warning-emphasis" /> Quality Indicators <span className="text-sm font-normal text-muted-foreground">(indicative)</span></h2>
        <p className="text-sm text-muted-foreground">An internal readiness view over the last {PERIOD_DAYS} days.</p>
      </div>

      <div className="flex items-start gap-2 rounded-lg border border-border bg-secondary/40 p-3 text-sm">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
        <span>These are <strong>indicative internal indicators, not the official ACQSC Star Rating.</strong> ACQSC publishes the official rating quarterly using its own algorithm across Compliance, Quality Measures, Residents' Experience and Staffing. Sub-categories without data are shown as not computable — never assumed.</span>
      </div>

      {/* Overall indicative */}
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-5">
          <div>
            <div className="text-xs uppercase tracking-wide text-muted-foreground">Indicative overall</div>
            <div className="mt-1"><StarRow value={overall} /></div>
          </div>
          <div className="text-sm text-muted-foreground">{computed.length} of 4 sub-categories computable from your data</div>
        </CardContent>
      </Card>

      {/* Sub-categories */}
      <div className="grid gap-4 sm:grid-cols-2">
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Users className="h-4 w-4 text-primary" /> {staffing.label}</CardTitle></CardHeader>
          <CardContent className="space-y-2"><StarRow value={staffing.stars} /><p className="text-xs text-muted-foreground">{staffing.detail}</p></CardContent></Card>

        <Card><CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-primary" /> {compliance.label}</CardTitle></CardHeader>
          <CardContent className="space-y-2"><StarRow value={compliance.stars} /><p className="text-xs text-muted-foreground">{compliance.detail}</p></CardContent></Card>

        <Card><CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><HeartPulse className="h-4 w-4 text-primary" /> Quality Measures</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge variant="secondary">Falls: <MetricValue value={quality?.falls} format={(n) => String(n)} reason="Not computable — incidents have not loaded" className="ml-1" /></Badge>
              <Badge variant="secondary">Medication errors: <MetricValue value={quality?.meds} format={(n) => String(n)} reason="Not computable — incidents have not loaded" className="ml-1" /></Badge>
              <Badge variant="secondary">Restrictive practice: <MetricValue value={quality?.restraint} format={(n) => String(n)} reason="Not computable — incidents have not loaded" className="ml-1" /></Badge>
            </div>
            <p className="text-xs text-muted-foreground">Incident-derived (last 90d). Pressure injuries &amp; unplanned weight loss aren't tracked yet, so this isn't a full 5-measure score.</p>
          </CardContent></Card>

        <Card><CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><MessageSquareText className="h-4 w-4 text-primary" /> Residents' Experience</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            <span className="inline-flex items-center gap-1.5 text-sm text-warning-emphasis"><AlertCircle className="h-4 w-4" /> Not available</span>
            <p className="text-xs text-muted-foreground">No resident experience survey data. This sub-category can't be computed until survey results are captured.</p>
          </CardContent></Card>
      </div>
    </div>
  );
}
