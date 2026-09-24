import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { toast } from "sonner";
import { Loader2, ShieldCheck, ShieldAlert, AlertCircle, ChevronLeft, ChevronRight, ChevronDown, UserCog, Plus, CheckCircle2 } from "lucide-react";
import { addDays, formatDayEnAu, formatWeekRange, mondayOf, todayIso, weekDays } from "@/lib/rn-coverage-week";
import { useTenantCapabilities } from "@/hooks/use-tenant-capabilities";

// Residential aged-care 24/7 Registered Nurse coverage — reuses the existing rostering (client_shifts
// of RN-flagged employees). For each day it reconstructs the hour-by-hour RN presence (handling
// overnight shifts) and flags any gap. Rural/remote exemption windows show as Exempt.

const toMin = (t: string | null): number => {
  if (!t) return 0;
  const [h, m] = t.split(":");
  return (Number(h) || 0) * 60 + (Number(m) || 0);
};
const fmtHM = (min: number): string => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
// Date arithmetic and day/range labels live in src/lib/rn-coverage-week.ts (pure, tz-safe, Mon–Sun week).

interface Shift { shift_date: string; start_time: string | null; end_time: string | null; employee_id: string | null; status: string | null; }
interface Emp { id: string; full_name: string | null; position: string | null; is_registered_nurse: boolean; }
interface Exemption { id: string; effective_from: string; effective_to: string | null; reason: string; }

// Merge [start,end) minute intervals for one day, return covered minutes + gap spans.
function dayCoverage(intervals: [number, number][]): { covered: number; gaps: [number, number][] } {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const iv of sorted) {
    const last = merged[merged.length - 1];
    if (!last || iv[0] > last[1]) merged.push([iv[0], iv[1]]);
    else last[1] = Math.max(last[1], iv[1]);
  }
  const gaps: [number, number][] = [];
  let cursor = 0;
  for (const [a, b] of merged) {
    if (a > cursor) gaps.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  if (cursor < 1440) gaps.push([cursor, 1440]);
  return { covered: 1440 - gaps.reduce((s, [a, b]) => s + (b - a), 0), gaps };
}

export function RnCoverageTab() {
  const { tenant, hasRole } = useAuth();
  // 24/7 on-site RN coverage is a RESIDENTIAL obligation. A Support at Home provider
  // has no such duty, so reaching this tab directly must say so rather than show an
  // all-red coverage grid the provider is not required to meet.
  const { residentialAgedCare, isLoading: capsLoading } = useTenantCapabilities();
  const tenantId = tenant?.id;
  const isAdmin = hasRole("company_admin") || hasRole("platform_admin") || hasRole("manager");
  const qc = useQueryClient();
  // Local calendar date — not the UTC date, which is "yesterday" until ~10am AEST.
  const today = todayIso();
  // Default window: the current Monday–Sunday week (the roster's week convention).
  const [windowStart, setWindowStart] = useState(() => mondayOf(todayIso()));
  const days = useMemo(() => weekDays(windowStart), [windowStart]);
  const windowEnd = days[6];
  const [staffOpen, setStaffOpen] = useState(false);
  const [exOpen, setExOpen] = useState(false);
  const [exForm, setExForm] = useState({ effective_from: today, effective_to: "", reason: "" });

  const { data: employees = [] } = useQuery({
    queryKey: ["rn_employees", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("employees")
        .select("id, full_name, position, is_registered_nurse")
        .eq("tenant_id", tenantId!).eq("is_active", true).is("deleted_at", null).order("full_name");
      if (error) throw error;
      return (data ?? []) as Emp[];
    },
    enabled: !!tenantId,
  });
  const rnIds = useMemo(() => new Set(employees.filter((e) => e.is_registered_nurse).map((e) => e.id)), [employees]);

  // Shifts across the window + one day before (to catch overnight spillover into windowStart).
  const { data: shifts = [], isLoading, isError } = useQuery({
    queryKey: ["rn_coverage_shifts", tenantId, windowStart],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("client_shifts")
        .select("shift_date, start_time, end_time, employee_id, status")
        .eq("tenant_id", tenantId!)
        .gte("shift_date", addDays(windowStart, -1)).lte("shift_date", windowEnd)
        .not("status", "in", "(cancelled,missed)")
        .limit(2000);
      if (error) throw error;
      return (data ?? []) as Shift[];
    },
    enabled: !!tenantId,
  });

  const { data: exemptions = [] } = useQuery({
    queryKey: ["rn_exemptions", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("rn_coverage_exemptions")
        .select("id, effective_from, effective_to, reason").eq("tenant_id", tenantId!)
        .order("effective_from", { ascending: false });
      if (error) throw error;
      return (data ?? []) as Exemption[];
    },
    enabled: !!tenantId,
  });
  const isExempt = (date: string) => exemptions.some((x) => x.effective_from <= date && (!x.effective_to || x.effective_to >= date));

  // Build per-date RN coverage intervals (overnight shifts split across the two dates).
  const coverageByDate = useMemo(() => {
    const byDate = new Map<string, [number, number][]>();
    for (const s of shifts) {
      if (!s.employee_id || !rnIds.has(s.employee_id)) continue;
      const start = toMin(s.start_time), end = toMin(s.end_time);
      if (end > start) {
        (byDate.get(s.shift_date) ?? byDate.set(s.shift_date, []).get(s.shift_date)!).push([start, end]);
      } else {
        // overnight: [start,1440) on shift_date, [0,end) on the next date
        (byDate.get(s.shift_date) ?? byDate.set(s.shift_date, []).get(s.shift_date)!).push([start, 1440]);
        const nd = addDays(s.shift_date, 1);
        (byDate.get(nd) ?? byDate.set(nd, []).get(nd)!).push([0, end]);
      }
    }
    return byDate;
  }, [shifts, rnIds]);

  const rows = useMemo(() => days.map((date) => {
    const { covered, gaps } = dayCoverage(coverageByDate.get(date) ?? []);
    return { date, covered, gaps, exempt: isExempt(date) };
  }), [days, coverageByDate, exemptions]);

  const summary = useMemo(() => ({
    fullyCovered: rows.filter((r) => r.gaps.length === 0 && !r.exempt).length,
    withGaps: rows.filter((r) => r.gaps.length > 0 && !r.exempt).length,
    exempt: rows.filter((r) => r.exempt).length,
  }), [rows]);

  const toggleRn = useMutation({
    mutationFn: async ({ id, val }: { id: string; val: boolean }) => {
      const { error } = await dbUntyped.from("employees").update({ is_registered_nurse: val }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["rn_employees"] }),
    onError: (e: any) => toast.error(e?.message ?? "Couldn't update"),
  });

  const addExemption = useMutation({
    mutationFn: async () => {
      if (!exForm.reason.trim()) throw new Error("A reason/reference is required");
      const { error } = await dbUntyped.from("rn_coverage_exemptions").insert({
        tenant_id: tenantId!, effective_from: exForm.effective_from,
        effective_to: exForm.effective_to || null, reason: exForm.reason.trim(),
      });
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["rn_exemptions"] }); setExOpen(false); setExForm({ effective_from: today, effective_to: "", reason: "" }); toast.success("Exemption added"); },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't add exemption"),
  });

  const rnCount = rnIds.size;

  // Placed after every hook so the guard can never change the hook order.
  if (!capsLoading && !residentialAgedCare) {
    return (
      <div className="rounded-md border border-border p-6 text-sm text-muted-foreground">
        <p className="font-medium text-foreground">Residential aged care is not enabled</p>
        <p className="mt-1">
          24/7 Registered Nurse coverage is a residential aged-care obligation and does not apply to
          Support at Home. Switch it on in Settings → Care Services if you run a residential service.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-primary" /> 24/7 RN Coverage</h2>
          <p className="text-sm text-muted-foreground">A Registered Nurse must be on-site 24 hours a day. Built from RN-rostered shifts.</p>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" className="h-9 w-9" onClick={() => setWindowStart((s) => addDays(s, -7))}><ChevronLeft className="h-4 w-4" /></Button>
          <span className="px-2 text-sm text-muted-foreground whitespace-nowrap">{formatWeekRange(days[0], days[6])}</span>
          <Button variant="outline" size="icon" className="h-9 w-9" onClick={() => setWindowStart((s) => addDays(s, 7))}><ChevronRight className="h-4 w-4" /></Button>
        </div>
      </div>

      {rnCount === 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-warning/15 bg-warning/15 p-3 text-sm">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning-emphasis" />
          <span>No employees are marked as Registered Nurses, so coverage can't be assessed. {isAdmin ? "Mark your RNs below." : "Ask an admin to mark your RN staff."}</span>
        </div>
      )}

      {/* Summary */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card><CardContent className="flex items-center gap-3 p-4"><ShieldCheck className="h-5 w-5 text-success" /><div><div className="text-2xl font-bold">{summary.fullyCovered}</div><div className="text-xs text-muted-foreground">Days fully covered</div></div></CardContent></Card>
        <Card><CardContent className="flex items-center gap-3 p-4"><ShieldAlert className={`h-5 w-5 ${summary.withGaps > 0 ? "text-destructive" : "text-muted-foreground"}`} /><div><div className="text-2xl font-bold">{summary.withGaps}</div><div className="text-xs text-muted-foreground">Days with gaps</div></div></CardContent></Card>
        <Card><CardContent className="flex items-center gap-3 p-4"><CheckCircle2 className="h-5 w-5 text-muted-foreground" /><div><div className="text-2xl font-bold">{summary.exempt}</div><div className="text-xs text-muted-foreground">Exempt</div></div></CardContent></Card>
      </div>

      {/* Per-day coverage */}
      <Card><CardHeader className="pb-2"><CardTitle className="text-sm">Daily coverage</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {isLoading ? <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
          : isError ? <div className="text-sm text-destructive">Couldn't load shifts.</div>
          : rows.map((r) => (
            <div key={r.date} className="flex items-center gap-3">
              <div className="w-28 shrink-0 text-sm font-medium">{formatDayEnAu(r.date)}</div>
              {/* 24h bar */}
              <div className="relative h-4 flex-1 overflow-hidden rounded bg-muted" title={`${Math.round(r.covered / 60 * 10) / 10}h covered`}>
                {!r.exempt && (r.covered > 0) && (
                  <div className="absolute inset-0">
                    {(coverageByDate.get(r.date) ?? []).map(([a, b], i) => (
                      <div key={i} className="absolute top-0 h-full bg-success/15" style={{ left: `${(a / 1440) * 100}%`, width: `${((b - a) / 1440) * 100}%` }} />
                    ))}
                  </div>
                )}
                {r.exempt && <div className="absolute inset-0 bg-muted-foreground/20" />}
              </div>
              <div className="w-40 shrink-0 text-right">
                {r.exempt ? <Badge variant="secondary" className="bg-muted text-muted-foreground">Exempt</Badge>
                  : r.gaps.length === 0 ? <Badge variant="secondary" className="bg-success/15 text-success"><ShieldCheck className="h-3 w-3 mr-0.5" />Covered</Badge>
                  : <Badge variant="secondary" className="bg-destructive/15 text-destructive" title={r.gaps.map(([a, b]) => `${fmtHM(a)}–${fmtHM(b)}`).join(", ")}><ShieldAlert className="h-3 w-3 mr-0.5" />Gap {Math.round((1440 - r.covered) / 60 * 10) / 10}h</Badge>}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* RN staff marking (admin) */}
      {isAdmin && (
        <Collapsible open={staffOpen} onOpenChange={setStaffOpen}>
          <CollapsibleTrigger asChild>
            <Button variant="outline" className="w-full justify-between"><span className="flex items-center gap-2"><UserCog className="h-4 w-4" /> Registered Nurse staff ({rnCount} of {employees.length})</span><ChevronDown className={`h-4 w-4 transition-transform ${staffOpen ? "rotate-180" : ""}`} /></Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-2">
            <Card><CardContent className="divide-y p-0">
              {employees.length === 0 ? <div className="p-4 text-sm text-muted-foreground">No active employees.</div>
              : employees.map((e) => (
                <div key={e.id} className="flex items-center justify-between px-4 py-2.5">
                  <div><div className="text-sm font-medium">{e.full_name || "—"}</div>{e.position && <div className="text-xs text-muted-foreground">{e.position}</div>}</div>
                  <div className="flex items-center gap-2"><Label htmlFor={`rn-${e.id}`} className="text-xs text-muted-foreground">RN</Label>
                    <Switch id={`rn-${e.id}`} checked={e.is_registered_nurse} onCheckedChange={(v) => toggleRn.mutate({ id: e.id, val: v })} /></div>
                </div>
              ))}
            </CardContent></Card>
          </CollapsibleContent>
        </Collapsible>
      )}

      {/* Exemptions */}
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">Exemptions: {exemptions.length === 0 ? "none" : exemptions.map((x) => `${x.effective_from}${x.effective_to ? "→" + x.effective_to : "→"}`).join(", ")}</span>
        {isAdmin && (
          <Dialog open={exOpen} onOpenChange={setExOpen}>
            <DialogTrigger asChild><Button variant="ghost" size="sm"><Plus className="h-4 w-4 mr-1" /> Add exemption</Button></DialogTrigger>
            <DialogContent>
              <DialogHeader><DialogTitle>Add RN coverage exemption</DialogTitle></DialogHeader>
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5"><Label className="text-xs">From</Label><Input type="date" value={exForm.effective_from} onChange={(e) => setExForm((f) => ({ ...f, effective_from: e.target.value }))} /></div>
                  <div className="space-y-1.5"><Label className="text-xs">To (optional)</Label><Input type="date" value={exForm.effective_to} onChange={(e) => setExForm((f) => ({ ...f, effective_to: e.target.value }))} /></div>
                </div>
                <div className="space-y-1.5"><Label className="text-xs">Reason / approval reference</Label><Input placeholder="e.g. ACQSC-approved rural/remote exemption ref" value={exForm.reason} onChange={(e) => setExForm((f) => ({ ...f, reason: e.target.value }))} /></div>
                <Button className="w-full" disabled={addExemption.isPending} onClick={() => addExemption.mutate()}>{addExemption.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null} Save exemption</Button>
              </div>
            </DialogContent>
          </Dialog>
        )}
      </div>
    </div>
  );
}
