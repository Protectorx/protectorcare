// "View availability" under a worker's name: capacity for the week, any compliance block, approved
// leave, unavailability and standing availability in the period shown.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { dbUntyped } from "@/integrations/supabase/db";
import { hoursLine } from "@/lib/capacity";
import type { StaffRowSource } from "@/lib/schedule";

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const hm = (t: string | null) => (t ? t.slice(0, 5) : "");
const d = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short" });

interface Leave { id: string; type: string | null; start_date: string; end_date: string }
interface Unavail { id: string; is_recurring: boolean; day_of_week: number | null; start_date: string | null; end_date: string | null; start_time: string | null; end_time: string | null; reason: string | null }
interface Avail { id: string; day_of_week: number; start_time: string | null; end_time: string | null }

export function AvailabilityPopover({ employeeId, name, capacity, hours, weekTotal, start, end }: {
  employeeId: string; name: string; capacity: StaffRowSource | null; hours: number; start: string; end: string;
  /** `hours` is the roster week's total (Day view), not the period's. */
  weekTotal?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ["schedule_availability", employeeId, start, end],
    enabled: open,
    queryFn: async () => {
      const [leave, unav, avail] = await Promise.all([
        dbUntyped.from("leave_requests").select("id, type, start_date, end_date").eq("employee_id", employeeId)
          .eq("status", "approved").lte("start_date", end).gte("end_date", start).order("start_date"),
        dbUntyped.from("worker_unavailability").select("id, is_recurring, day_of_week, start_date, end_date, start_time, end_time, reason")
          .eq("employee_id", employeeId).or(`is_recurring.eq.true,and(start_date.lte.${end},end_date.gte.${start})`),
        dbUntyped.from("worker_availability").select("id, day_of_week, start_time, end_time").eq("employee_id", employeeId)
          .or(`effective_until.is.null,effective_until.gte.${start}`).order("day_of_week"),
      ]);
      const err = leave.error ?? unav.error ?? avail.error;
      if (err) throw err;
      return { leave: (leave.data ?? []) as Leave[], unav: (unav.data ?? []) as Unavail[], avail: (avail.data ?? []) as Avail[] };
    },
  });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`View availability for ${name}`} className="text-left text-[11px] font-medium text-success underline-offset-2 hover:underline">View Availability</button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 text-sm">
        <p className="font-semibold">{name}</p>
        {capacity && (
          <p className="text-xs text-muted-foreground">
            {hoursLine({ rostered_hours: hours, capacity_hours: capacity.capacity_hours })} {weekTotal ? "this week" : "this period"}
            {capacity.capacity_is_default ? " (default capacity)" : ""}
          </p>
        )}
        {capacity?.blocked_reason && <p className="mt-1 text-xs font-semibold text-destructive">{capacity.blocked_reason} — can't be rostered until it clears.</p>}
        {q.isLoading ? <p className="mt-2 text-xs text-muted-foreground">Loading…</p>
          : q.error ? <p role="alert" className="mt-2 text-xs text-destructive">Couldn't load availability: {(q.error as Error).message}</p>
          : q.data && (
            <div className="mt-2 space-y-2 text-xs">
              <div>
                <p className="font-semibold">Approved leave</p>
                {q.data.leave.length === 0 ? <p className="text-muted-foreground">None in this period.</p>
                  : q.data.leave.map((l) => <p key={l.id}>{d(l.start_date)} – {d(l.end_date)}{l.type ? ` · ${l.type.replace(/_/g, " ")}` : ""}</p>)}
              </div>
              <div>
                <p className="font-semibold">Unavailable</p>
                {q.data.unav.length === 0 ? <p className="text-muted-foreground">Nothing marked.</p>
                  : q.data.unav.map((u) => (
                    <p key={u.id}>
                      {u.is_recurring ? `Every ${DOW[u.day_of_week ?? 0]}` : `${d(u.start_date!)}${u.end_date && u.end_date !== u.start_date ? ` – ${d(u.end_date)}` : ""}`}
                      {u.start_time ? ` ${hm(u.start_time)}–${hm(u.end_time)}` : " (all day)"}{u.reason ? ` · ${u.reason}` : ""}
                    </p>
                  ))}
              </div>
              <div>
                <p className="font-semibold">Usually available</p>
                {q.data.avail.length === 0 ? <p className="text-muted-foreground">No standing availability recorded.</p>
                  : q.data.avail.map((a) => <p key={a.id}>{DOW[a.day_of_week]} {hm(a.start_time)}–{hm(a.end_time)}</p>)}
              </div>
            </div>
          )}
      </PopoverContent>
    </Popover>
  );
}
