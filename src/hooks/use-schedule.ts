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
import { useRegisterFindings } from "@/hooks/use-register-findings";
import { registerFlags } from "@/lib/register-findings";

export const SCHEDULE_SHIFT_COLUMNS =
  "id, client_id, employee_id, shift_date, start_time, end_time, status, compliance_status, segment, ndis_support_item_number, " +
  "service_type, unit_price, title, notes, is_locked, shift_pay_locked, is_sleepover, is_broken_shift, schads_level, care_plan_id, " +
  "service_postcode, service_locality, service_location_reason, " +
  "authorization_status, coordinator_authorized_at, provider_authorized_at, telehealth_url, " +
  "clients:client_id(name, segment, latitude, longitude), employees:employee_id(full_name)";

export interface OpenAlert { id: string; shift_id: string | null; severity: string; alert_type: string; title: string }
export interface Publication { week_start: string; published_at: string; shift_count: number; warning_count: number }

const MAX_SHIFTS = 20000;
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** One row per worker across the period's weeks: capacity, rostered hours and leave add up. */
function mergeWeeks(perWeek: StaffRowSource[][]): StaffRowSource[] {
  if (perWeek.length === 1) return perWeek[0];
  const m = new Map<string, StaffRowSource>();
  for (const week of perWeek) for (const r of week) {
    const prev = m.get(r.employee_id);
    m.set(r.employee_id, prev ? {
      ...prev,
      capacity_hours: prev.capacity_hours + r.capacity_hours,
      rostered_hours: prev.rostered_hours + r.rostered_hours,
      leave_days: prev.leave_days + r.leave_days,
      blocked_reason: prev.blocked_reason ?? r.blocked_reason,
      capacity_is_default: prev.capacity_is_default || r.capacity_is_default,
    } : r);
  }
  return [...m.values()];
}

export function useSchedule(days: string[], weeks: string[]) {
  const { tenantId } = useAuth();
  const start = days[0];
  const end = days[days.length - 1];
  const on = !!tenantId && !!start;
  const registerFindings = useRegisterFindings();

  const shifts = useQuery({
    // "client_shifts" prefix: the completion wizard and other writers invalidate it.
    queryKey: ["client_shifts", "schedule", tenantId, start, end],
    enabled: on,
    // Paged by what the server actually returned (its row cap may be lower than a page), so a busy
    // fortnight is never silently cut short; `total` is the server's own count.
    queryFn: async (): Promise<ScheduleShift[]> => {
      const rows: ScheduleShift[] = [];
      let total = Infinity;
      while (rows.length < total && rows.length < MAX_SHIFTS) {
        const { data, error, count } = await supabase.from("client_shifts").select(SCHEDULE_SHIFT_COLUMNS, { count: "exact" })
          .eq("tenant_id", tenantId!).gte("shift_date", start).lte("shift_date", end)
          .order("shift_date").order("start_time").order("id").range(rows.length, rows.length + 999);
        if (error) throw error;
        if (count != null) total = count;
        if (!data || data.length === 0) break;
        rows.push(...(data as unknown as ScheduleShift[]));
      }
      if (rows.length < total && Number.isFinite(total)) {
        throw new Error(`${total.toLocaleString()} shifts in this period — more than the Schedule shows at once (${rows.length.toLocaleString()}). Pick a shorter period.`);
      }
      return rows;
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

  // Staff rows: every active worker with capacity, rostered hours, leave and a compliance block, per
  // roster week; a fortnight adds its two weeks up (capacity is compared with the period's hours).
  const capacityWeeks = useQueries({
    queries: weeks.map((week) => ({
      queryKey: ["worker_capacity_week", tenantId, week],
      enabled: !!tenantId,
      queryFn: async (): Promise<StaffRowSource[]> => {
        const { data, error } = await dbRpc<StaffRowSource[]>("worker_capacity_week", { _week_start: week });
        if (error) throw new Error(error.message);
        return (data ?? []).map((r) => ({
          ...r, capacity_hours: Number(r.capacity_hours), rostered_hours: Number(r.rostered_hours), leave_days: Number(r.leave_days),
        }));
      },
    })),
  });
  const capacity = {
    data: capacityWeeks.every((q) => q.data) ? mergeWeeks(capacityWeeks.map((q) => q.data!)) : undefined,
    isLoading: capacityWeeks.some((q) => q.isLoading),
    error: (capacityWeeks.find((q) => q.error)?.error ?? null) as Error | null,
    refetch: () => capacityWeeks.forEach((q) => q.refetch()),
  };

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
  const vacantIds = (shifts.data ?? []).filter((s) => !s.employee_id && s.status !== "cancelled").map((s) => s.id).sort();
  const offers = useQuery({
    queryKey: ["shift-offers-monitor", tenantId, "schedule", vacantIds.join(",")],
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

  // Vacant shifts from today on, across every period — the old Vacant Shifts board's reach — so the
  // Vacant row never says "none" while later weeks have shifts to fill.
  const today = localToday();
  const upcomingVacant = useQuery({
    queryKey: ["client_shifts", "upcoming-vacant", tenantId, today],
    enabled: !!tenantId,
    queryFn: async (): Promise<{ count: number; next: string | null }> => {
      const { data, error, count } = await supabase.from("client_shifts").select("shift_date", { count: "exact" })
        .eq("tenant_id", tenantId!).is("employee_id", null).in("status", ["scheduled", "draft"]).gte("shift_date", today)
        .order("shift_date").limit(1);
      if (error) throw error;
      return { count: count ?? 0, next: (data?.[0] as { shift_date: string } | undefined)?.shift_date ?? null };
    },
  });

  const holidays = useQuery({
    queryKey: ["public_holidays_range", tenantId, start, end],
    enabled: on,
    queryFn: async () => new Set((await fetchEffectiveHolidays(null, start, end)).map((h) => h.holiday_date)),
  });

  // Q22: a register check that found a record (and does not block) is a warning on the shifts rostered to that worker.
  const flagList = [...flags.flatMap((q) => q.data ?? []), ...registerFlags(shifts.data ?? [], registerFindings)];
  return {
    shifts, capacity, alerts, offers, holidays, upcomingVacant,
    flags: flagList,
    flagsLoading: flags.some((q) => q.isLoading),
    flagsError: flags.find((q) => q.error)?.error as Error | undefined,
    publications: weeks.map((w, i) => ({
      week: w, data: publications[i]?.data ?? null, loading: publications[i]?.isLoading ?? true, error: (publications[i]?.error ?? null) as Error | null,
    })),
    weekFlags: weeks.map((w, i) => ({ week: w, flags: flags[i]?.data ?? [], loading: flags[i]?.isLoading ?? true })),
  };
}
