// Roster builder — Desktop design → Provider → "Roster builder": the week as a day list, an award
// check on every shift (roster_week_flags, re-run on every load), and Publish — refused while a
// blocking flag remains. Shift creation/editing stays in Client Management → Rostering.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Helmet } from "react-helmet-async";
import { format } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Tag } from "@/components/workspace/primitives";
import { SectionState } from "@/components/provider/DesignTable";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { addDays, flagCounts, flagsByShift, mondayOf, publishError, type RosterFlag } from "@/lib/roster";
import { shiftTag, time12 as t12 } from "@/lib/provider-workspace";
import { fetchEffectiveHolidays } from "@/lib/holidays";
import { ShiftSwapRequests } from "@/components/provider/ShiftSwapRequests";

interface WeekShift {
  id: string; shift_date: string; start_time: string | null; end_time: string | null; status: string; title: string | null;
  service_type: string | null; employee_id: string | null;
  clients?: { name: string | null } | null; employees?: { full_name: string | null } | null;
}

const d = (iso: string) => new Date(`${iso}T00:00:00`);

export default function RosterBuilder() {
  const { tenantId, isReadOnly } = useAuth();
  const qc = useQueryClient();
  const [week, setWeek] = useState(() => mondayOf(new Date()));
  const end = addDays(week, 6);

  const shifts = useQuery({
    queryKey: ["roster_week_shifts", tenantId, week, "day-list"],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await supabase.from("client_shifts")
        .select("id, shift_date, start_time, end_time, status, title, service_type, employee_id, clients:client_id(name), employees:employee_id(full_name)")
        .eq("tenant_id", tenantId!).gte("shift_date", week).lte("shift_date", end)
        .neq("status", "cancelled").order("shift_date").order("start_time").limit(2000);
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
  const holidays = useQuery({
    queryKey: ["public_holidays_week", week],
    queryFn: async () => {
      // The organisation's effective calendar in its own state (shared + its overrides) — not every
      // state's holidays, which tagged a WA-only day as a public holiday on an NSW roster.
      const rows = await fetchEffectiveHolidays(null, week, end);
      return new Set(rows.map((h) => h.holiday_date));
    },
  });
  const publication = useQuery({
    queryKey: ["roster_publication", tenantId, week],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("roster_publications").select("published_at").eq("week_start", week).maybeSingle();
      if (error) throw error;
      return data as { published_at: string } | null;
    },
  });

  const counts = flagCounts(flags.data ?? []);
  const publish = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc<{ shifts: number; warnings: number; workers_notified: number }>("publish_roster_week", { _week_start: week, _notes: null });
      if (error) throw new Error(publishError(error.message));
      return data!;
    },
    onSuccess: (r) => {
      for (const k of ["roster_publication", "roster_week_flags", "provider_nav_counts"]) qc.invalidateQueries({ queryKey: [k] });
      toast.success(`Published — ${r.shifts} shift${r.shifts === 1 ? "" : "s"}, ${r.workers_notified} worker${r.workers_notified === 1 ? "" : "s"} notified${r.warnings ? `, ${r.warnings} warning${r.warnings === 1 ? "" : "s"} noted` : ""}`);
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const onPublish = () => {
    if (counts.block > 0) { toast.error(`${counts.block} SCHADS flag${counts.block === 1 ? "" : "s"} must be resolved first`); return; }
    if ((shifts.data ?? []).length === 0) { toast.error("Nothing rostered this week."); return; }
    publish.mutate();
  };

  const byShift = useMemo(() => flagsByShift(flags.data ?? []), [flags.data]);
  const days = useMemo(() => {
    const m = new Map<string, WeekShift[]>();
    for (const s of shifts.data ?? []) m.set(s.shift_date, [...(m.get(s.shift_date) ?? []), s]);
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [shifts.data]);

  const range = `${format(d(week), "EEE d")} – ${format(d(end), "EEE d MMM")}`;
  return (
    <div className="space-y-5">
      <Helmet><title>Roster builder — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Roster builder"
        description={<>Week of {range} · SCHADS checks run on every change.{publication.data ? ` Published ${format(new Date(publication.data.published_at), "d MMM, h:mm a")}.` : ""}</>}
        actions={!isReadOnly && <Button className="min-h-[42px]" disabled={publish.isPending || flags.isLoading} onClick={onPublish}>{publication.data ? "Re-publish roster" : "Publish roster"}</Button>}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="icon" variant="outline" aria-label="Previous week" onClick={() => setWeek(addDays(week, -7))}><ChevronLeft className="h-4 w-4" /></Button>
        <Button size="icon" variant="outline" aria-label="Next week" onClick={() => setWeek(addDays(week, 7))}><ChevronRight className="h-4 w-4" /></Button>
        <Button size="sm" variant="ghost" onClick={() => setWeek(mondayOf(new Date()))}>This week</Button>
        <span className="ml-auto text-xs text-foreground/60">{counts.block} blocking · {counts.warn} warning{counts.warn === 1 ? "" : "s"} · <Link to="/client-management?tab=rostering" className="underline">Add or edit shifts</Link></span>
      </div>

      <ShiftSwapRequests readOnly={!!isReadOnly} />
      {holidays.error && (
        <p role="alert" className="text-xs text-destructive">{(holidays.error as Error).message} Public-holiday tags below may be missing.</p>
      )}
      <SectionState loading={shifts.isLoading || flags.isLoading} error={shifts.error || flags.error} empty={days.length === 0 ? "Nothing rostered this week." : null}>
        <div>
          {days.map(([day, list]) => (
            <div key={day} className="border-b border-border py-2.5">
              <div className="text-[11px] uppercase tracking-[0.1em] text-foreground/60">{format(d(day), "EEE d")}</div>
              {list.map((s) => {
                const fl = byShift.get(s.id) ?? [];
                const tag = shiftTag(fl, day, holidays.data ?? new Set());
                const what = [s.clients?.name, s.title || s.service_type].filter(Boolean).join(" — ") || "Shift";
                return (
                  <div key={s.id} className="mt-2 flex items-center justify-between gap-3" title={fl.map((f) => f.message).join("\n") || undefined}>
                    <div className="min-w-0">
                      <span className="text-[13px] font-bold">{s.employees?.full_name ?? "Unassigned"}</span>
                      <span className="text-xs text-foreground/60"> — {what}</span>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-2">
                      <span className="text-xs tabular-nums text-foreground/70">{t12(s.start_time)} – {t12(s.end_time)}</span>
                      <Tag tone={tag.tone}>{tag.tag}</Tag>
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </SectionState>
    </div>
  );
}
