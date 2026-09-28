// Planning → Week: workers × days grid with an award flag on each shift, and Publish (blocked while
// any blocking flag remains). Shift creation/editing stays in Client Management → Rostering.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import {
  FLAG_LABEL, addDays, flagCounts, flagsByShift, mondayOf, publishError, shiftHours, weekDays, type RosterFlag,
} from "@/lib/roster";

interface WeekShift {
  id: string; shift_date: string; start_time: string | null; end_time: string | null; status: string;
  employee_id: string | null; clients?: { name: string | null } | null; employees?: { full_name: string | null } | null;
}

export function RosterWeek() {
  const { tenantId, hasRole } = useAuth();
  const qc = useQueryClient();
  const [week, setWeek] = useState(() => mondayOf(new Date()));
  const days = weekDays(week);
  const canPublish = hasRole("manager") || hasRole("company_admin") || hasRole("platform_admin");

  const shifts = useQuery({
    queryKey: ["roster_week_shifts", tenantId, week],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await supabase.from("client_shifts")
        .select("id, shift_date, start_time, end_time, status, employee_id, clients:client_id(name), employees:employee_id(full_name)")
        .eq("tenant_id", tenantId!).gte("shift_date", week).lte("shift_date", addDays(week, 6))
        .neq("status", "cancelled").order("start_time").limit(2000);
      if (error) throw error;
      return (data ?? []) as unknown as WeekShift[];
    },
  });
  const flags = useQuery({
    queryKey: ["roster_week_flags", tenantId, week],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await dbRpc<RosterFlag[]>("roster_week_flags", { _week_start: week });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const publication = useQuery({
    queryKey: ["roster_publication", tenantId, week],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("roster_publications").select("published_at, shift_count, warning_count").eq("week_start", week).maybeSingle();
      if (error) throw error;
      return data as { published_at: string; shift_count: number; warning_count: number } | null;
    },
  });
  const publish = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc<{ shifts: number; warnings: number; workers_notified: number }>("publish_roster_week", { _week_start: week, _notes: null });
      if (error) throw new Error(error.message);
      return data!;
    },
    onSuccess: (r) => {
      for (const k of ["roster_publication", "roster_week_flags"]) qc.invalidateQueries({ queryKey: [k] });
      toast.success(`Roster published — ${r.shifts} shifts, ${r.workers_notified} worker${r.workers_notified === 1 ? "" : "s"} notified${r.warnings ? `, ${r.warnings} warning${r.warnings === 1 ? "" : "s"} noted` : ""}.`);
    },
    onError: (e: Error) => toast.error(publishError(e.message)),
  });

  const byShift = useMemo(() => flagsByShift(flags.data ?? []), [flags.data]);
  const counts = flagCounts(flags.data ?? []);
  const rows = useMemo(() => {
    const m = new Map<string, { name: string; shifts: WeekShift[] }>();
    for (const s of shifts.data ?? []) {
      const key = s.employee_id ?? "__unassigned";
      const name = s.employee_id ? s.employees?.full_name ?? "Worker" : "Unassigned";
      m.set(key, { name, shifts: [...(m.get(key)?.shifts ?? []), s] });
    }
    return [...m.entries()].sort(([a, x], [b, y]) => (a === "__unassigned" ? 1 : b === "__unassigned" ? -1 : x.name.localeCompare(y.name)));
  }, [shifts.data]);

  const loading = shifts.isLoading || flags.isLoading;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button size="icon" variant="outline" aria-label="Previous week" onClick={() => setWeek(addDays(week, -7))}><ChevronLeft className="h-4 w-4" /></Button>
          <div className="min-w-[180px] text-center text-sm font-semibold">Week of {format(new Date(`${week}T00:00:00`), "d MMM yyyy")}</div>
          <Button size="icon" variant="outline" aria-label="Next week" onClick={() => setWeek(addDays(week, 7))}><ChevronRight className="h-4 w-4" /></Button>
          <Button size="sm" variant="ghost" onClick={() => setWeek(mondayOf(new Date()))}>This week</Button>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <span className={cn("font-semibold", counts.block ? "text-destructive" : "text-muted-foreground")}>{counts.block} blocking</span>
          <span className="text-muted-foreground">{counts.warn} warning{counts.warn === 1 ? "" : "s"}</span>
          {publication.data && <span className="text-xs text-muted-foreground">Published {format(new Date(publication.data.published_at), "d MMM, h:mm a")}</span>}
          {canPublish && (
            <Button disabled={counts.block > 0 || publish.isPending || loading || (shifts.data ?? []).length === 0}
              title={counts.block > 0 ? "Fix the blocking flags first" : undefined} onClick={() => publish.mutate()}>
              {publication.data ? "Re-publish" : "Publish week"}
            </Button>
          )}
        </div>
      </div>

      {loading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        : rows.length === 0 ? (
          <p className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
            No shifts this week. <Link to="/client-management" className="underline">Roster shifts in Client Management</Link>.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full min-w-[900px] text-xs">
              <thead>
                <tr className="border-b bg-muted/40">
                  <th className="w-40 px-2 py-2 text-left font-semibold">Worker</th>
                  {days.map((d) => <th key={d} className="px-2 py-2 text-left font-semibold">{format(new Date(`${d}T00:00:00`), "EEE d")}</th>)}
                  <th className="px-2 py-2 text-right font-semibold">Hours</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([key, row]) => (
                  <tr key={key} className="border-b align-top last:border-0">
                    <td className="px-2 py-2 font-semibold">{row.name}</td>
                    {days.map((d) => (
                      <td key={d} className="px-1 py-1">
                        <div className="space-y-1">
                          {row.shifts.filter((s) => s.shift_date === d).map((s) => {
                            const fl = byShift.get(s.id) ?? [];
                            const block = fl.some((f) => f.severity === "block");
                            return (
                              <div key={s.id} title={fl.map((f) => f.message).join("\n") || undefined}
                                className={cn("rounded border px-1.5 py-1", block ? "border-destructive bg-destructive/5" : fl.length ? "border-warning bg-warning/10" : "border-border bg-card")}>
                                <div className="font-semibold tabular-nums">{s.start_time?.slice(0, 5)}–{s.end_time?.slice(0, 5)}</div>
                                <div className="truncate text-muted-foreground">{s.clients?.name ?? "—"}</div>
                                {fl.map((f) => (
                                  <div key={f.code} className={cn("mt-0.5 text-[10px] font-bold uppercase", f.severity === "block" ? "text-destructive" : "text-warning-emphasis")}>
                                    {FLAG_LABEL[f.code] ?? f.code}
                                  </div>
                                ))}
                              </div>
                            );
                          })}
                        </div>
                      </td>
                    ))}
                    <td className="px-2 py-2 text-right tabular-nums">{row.shifts.reduce((t, s) => t + shiftHours(s.start_time, s.end_time), 0).toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

      {(flags.data ?? []).length > 0 && (
        <div className="rounded-md border">
          <div className="border-b px-3 py-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">Flags</div>
          <ul className="divide-y text-sm">
            {(flags.data ?? []).map((f, i) => (
              <li key={`${f.shift_id}-${f.code}-${i}`} className="flex flex-wrap items-baseline gap-2 px-3 py-2">
                <span className={cn("text-[10px] font-bold uppercase", f.severity === "block" ? "text-destructive" : "text-warning-emphasis")}>{f.severity === "block" ? "Blocks publish" : "Warning"}</span>
                <span className="font-medium">{format(new Date(`${f.shift_date}T00:00:00`), "EEE d MMM")}</span>
                <span className="text-muted-foreground">{f.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
