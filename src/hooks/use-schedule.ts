// Data for the Schedule calendar. Query keys reuse the ones the old screens used where other code
// invalidates them (roster_week_flags, roster_publication, worker_capacity_week, shift_alerts,
// shift-offers-monitor, client_shifts), so a completion, swap approval or broadcast elsewhere refreshes
// the calendar too.
import { useQueries, useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { fetchEffectiveHolidays } from "@/lib/holidays";
import type { RosterFlag } from "@/lib/roster";
import type { ScheduleShift, StaffRowSource } from "@/lib/schedule";

export const SCHEDULE_SHIFT_COLUMNS =
  "id, client_id, employee_id, shift_date, start_time, end_time, status, compliance_status, segment, ndis_support_item_number, " +
  "service_type, unit_price, title, notes, is_locked, shift_pay_locked, regulatory_override, is_sleepover, is_broken_shift, schads_level, " +
  "clients:client_id(name, segment, latitude, longitude), employees:employee_id(full_name)";

export interface OpenAlert { id: string; shift_id: string | null; severity: string; alert_type: string; title: string }
export interface Publication { week_start: string; published_at: string; shift_count: number; warning_count: number }

export function useSchedule(days: string[], weeks: string[]) {
  const { tenantId } = useAuth();
  const start = days[0];
  const end = days[days.length - 1];
  const on = !!tenantId && !!start;

  const shifts = useQuery({
    // "client_shifts" prefix: the completion wizard and other writers invalidate it.
    queryKey: ["client_shifts", "schedule", tenantId, start, end],
    enabled: on,
    queryFn: async (): Promise<ScheduleShift[]> => {
      const { data, error } = await supabase.from("client_shifts").select(SCHEDULE_SHIFT_COLUMNS)
        .eq("tenant_id", tenantId!).gte("shift_date", start).lte("shift_date", end)
        .order("shift_date").order("start_time").limit(5000);
      if (error) throw error;
      return (data ?? []) as unknown as ScheduleShift[];
    },
  });

  const flags = useQueries({
    queries: weeks.map((week) => ({
      queryKey: ["roster_week_flags", tenantId, week],
      enabled: !!tenantId,
      queryFn: async (): Promise<RosterFlag[]> => {
        const { data, error } = await dbRpc<RosterFlag[]>("roster_week_flags", { _week_start: week });
        if (error) throw new Error(error.message);
        return data ?? [];
      },
    })),
  });

  const publications = useQueries({
    queries: weeks.map((week) => ({
      queryKey: ["roster_publication", tenantId, week],
      enabled: !!tenantId,
      queryFn: async (): Promise<Publication | null> => {
        const { data, error } = await dbUntyped.from("roster_publications")
          .select("week_start, published_at, shift_count, warning_count").eq("week_start", week).maybeSingle();
        if (error) throw error;
        return (data as Publication | null) ?? null;
      },
    })),
  });

  // Staff rows: every active worker with capacity, rostered hours, leave and a compliance block — the
  // first week of the period (a fortnight shows the first week's capacity; hours are summed per row).
  const capacity = useQuery({
    queryKey: ["worker_capacity_week", tenantId, weeks[0]],
    enabled: !!tenantId && !!weeks[0],
    queryFn: async (): Promise<StaffRowSource[]> => {
      const { data, error } = await dbRpc<StaffRowSource[]>("worker_capacity_week", { _week_start: weeks[0] });
      if (error) throw new Error(error.message);
      return (data ?? []).map((r) => ({ ...r, capacity_hours: Number(r.capacity_hours), leave_days: Number(r.leave_days) }));
    },
  });

  // Open alerts across the whole tenant (the drawer's badge) — and per shift for the cards.
  const alerts = useQuery({
    queryKey: ["shift_alerts", tenantId, "schedule-open"],
    enabled: !!tenantId,
    queryFn: async (): Promise<OpenAlert[]> => {
      const { data, error } = await dbUntyped.from("shift_alerts").select("id, shift_id, severity, alert_type, title")
        .eq("tenant_id", tenantId!).in("status", ["open", "escalated"]).order("created_at", { ascending: false }).limit(1000);
      if (error) throw error;
      return (data ?? []) as OpenAlert[];
    },
  });

  // Pending offers per vacant shift in the period ("Offered to 3").
  const vacantIds = (shifts.data ?? []).filter((s) => !s.employee_id && s.status !== "cancelled").map((s) => s.id);
  const offers = useQuery({
    queryKey: ["shift-offers-monitor", tenantId, "schedule", start, end, vacantIds.length],
    enabled: on && vacantIds.length > 0,
    queryFn: async (): Promise<Map<string, number>> => {
      const m = new Map<string, number>();
      for (let i = 0; i < vacantIds.length; i += 200) {
        const { data, error } = await dbUntyped.from("shift_offers").select("shift_id")
          .in("shift_id", vacantIds.slice(i, i + 200)).eq("status", "pending");
        if (error) throw error;
        for (const o of (data ?? []) as { shift_id: string }[]) m.set(o.shift_id, (m.get(o.shift_id) ?? 0) + 1);
      }
      return m;
    },
  });

  const holidays = useQuery({
    queryKey: ["public_holidays_range", tenantId, start, end],
    enabled: on,
    queryFn: async () => new Set((await fetchEffectiveHolidays(null, start, end)).map((h) => h.holiday_date)),
  });

  const flagList = flags.flatMap((q) => q.data ?? []);
  return {
    shifts, capacity, alerts, offers, holidays,
    flags: flagList,
    flagsLoading: flags.some((q) => q.isLoading),
    flagsError: flags.find((q) => q.error)?.error as Error | undefined,
    publications: weeks.map((w, i) => ({ week: w, data: publications[i]?.data ?? null, loading: publications[i]?.isLoading ?? true })),
    weekFlags: weeks.map((w, i) => ({ week: w, flags: flags[i]?.data ?? [], loading: flags[i]?.isLoading ?? true })),
  };
}
