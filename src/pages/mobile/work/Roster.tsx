// Worker design → Work › Roster: this week, every day, including client cancellations and whether
// they're paid.
import { addDays, format, parseISO } from "date-fns";
import { Loader2 } from "lucide-react";
import { useRosterWeek } from "@/hooks/use-worker-work";
import { rangeBare } from "@/lib/worker-shift";
import { fundingShort, isoDay, mondayOf, weekLabel } from "@/lib/worker-work";
import { LoadError } from "@/components/mobile/ds";

export function Roster() {
  const today = new Date();
  const week = isoDay(mondayOf(today));
  const { data = [], isLoading, isError, refetch, isFetching } = useRosterWeek(week);
  if (isError) return <LoadError what="your roster" onRetry={() => refetch()} busy={isFetching} />;
  if (isLoading) return <div style={{ display: "flex", justifyContent: "center", padding: 32 }}><Loader2 className="h-6 w-6 animate-spin" /></div>;

  const days = Array.from({ length: 7 }, (_, i) => isoDay(addDays(parseISO(week), i)));
  return (
    <div data-screen-label="Roster">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>{weekLabel(week)}</span><span className="tag tag-outline">This week</span>
      </div>
      {days.map((d) => {
        const items = data.filter((r) => r.shift_date === d);
        return (
          <div key={d} style={{ borderBottom: "1px solid var(--color-neutral-300)", padding: "10px 0" }}>
            <div style={{ fontSize: 11, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--color-neutral-600)" }}>{format(parseISO(d), "EEE d")}{d === isoDay(today) ? " · Today" : ""}</div>
            {items.length === 0 && <div style={{ fontSize: 13, color: "var(--color-neutral-500)", marginTop: 4 }}>Nothing scheduled</div>}
            {items.map((i) => {
              const what = i.cancelled
                ? `Cancelled by ${i.cancelled_by === "provider" ? "the provider" : i.cancelled_by === "worker" ? "you" : "client"}${i.cancel_paid == null ? "" : i.cancel_paid ? ` · paid${i.cancel_notice_hours != null && i.cancel_notice_hours < 48 ? " (under 48 h)" : ""}` : " · not paid"}`
                : [i.service, fundingShort(i.funding_tag)].filter(Boolean).join(" · ");
              return (
                <div key={i.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginTop: 6, gap: 8 }}>
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 600, textDecoration: i.cancelled ? "line-through" : "none" }}>{i.client_name ?? "Shift"}</div>
                    <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>{what}</div>
                  </div>
                  <span style={{ fontSize: 12, fontVariantNumeric: "tabular-nums", color: "var(--color-neutral-700)", flex: "0 0 auto" }}>{rangeBare(i.start_time, i.end_time)}</span>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
