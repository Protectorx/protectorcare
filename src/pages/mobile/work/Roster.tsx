// Worker design → Work › Roster: this week (or next), every day, including client cancellations and
// whether they're paid. Upcoming shifts can be offered to a colleague as a swap (G21): the colleague
// accepts or declines here, then the manager approves or declines; requests involving this worker are
// listed with where they are. A shift the worker can't work (sick, or declining it) is reported with "Can't make
// it": it comes off their roster and the office approves who it is offered to.
import { useState } from "react";
import { addDays, format, parseISO } from "date-fns";
import { Loader2 } from "lucide-react";
import { useCancelSwap, useRosterWeek, useSwaps } from "@/hooks/use-worker-work";
import { isOpenSwap, swapLine } from "@/lib/shift-swap";
import { ShiftSwapForm } from "@/components/mobile/ShiftSwapForm";
import { ShiftSwapAnswer } from "@/components/mobile/ShiftSwapAnswer";
import { CannotAttendForm } from "@/components/mobile/CannotAttendForm";
import { rangeBare } from "@/lib/worker-shift";
import { fundingShort, isoDay, mondayOf, weekLabel } from "@/lib/worker-work";
import { LoadError } from "@/components/mobile/ds";

export function Roster() {
  const today = new Date();
  const [next, setNext] = useState(false);
  const week = isoDay(addDays(mondayOf(today), next ? 7 : 0));
  const { data = [], isLoading, isError, refetch, isFetching } = useRosterWeek(week);
  const swaps = useSwaps();
  const cancelSwap = useCancelSwap();
  const [swapFor, setSwapFor] = useState<string | null>(null);
  const [offFor, setOffFor] = useState<string | null>(null);
  // My shifts already in an open request (asked of a colleague, or offered in return for theirs).
  const pendingShift = new Set((swaps.data ?? []).filter((r) => isOpenSwap(r.status)).map((r) => (r.mine ? r.shift_id : r.return_shift_id)).filter((x): x is string => !!x));
  const nowIso = isoDay(today);
  if (isError) return <LoadError what="your roster" onRetry={() => refetch()} busy={isFetching} />;
  if (isLoading) return <div style={{ display: "flex", justifyContent: "center", padding: 32 }}><Loader2 className="h-6 w-6 animate-spin" /></div>;

  const days = Array.from({ length: 7 }, (_, i) => isoDay(addDays(parseISO(week), i)));
  return (
    <div data-screen-label="Roster">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>{weekLabel(week)}</span>
        <button type="button" className="btn btn-ghost" onClick={() => { setNext(!next); setSwapFor(null); setOffFor(null); }} style={{ minHeight: 40 }}>{next ? "← This week" : "Next week →"}</button>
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
                <div key={i.id}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginTop: 6, gap: 8 }}>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 600, textDecoration: i.cancelled ? "line-through" : "none" }}>{i.client_name ?? "Shift"}</div>
                      <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>{what}</div>
                    </div>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flex: "0 0 auto" }}>
                      <span style={{ fontSize: 12, fontVariantNumeric: "tabular-nums", color: "var(--color-neutral-700)" }}>{rangeBare(i.start_time, i.end_time)}</span>
                      {!i.cancelled && d > nowIso && (pendingShift.has(i.id)
                        ? <span className="tag tag-outline">Swap pending</span>
                        : <button type="button" className="btn btn-ghost" onClick={() => { setOffFor(null); setSwapFor(swapFor === i.id ? null : i.id); }} style={{ minHeight: 36, padding: "4px 8px", fontSize: 12 }}>Swap</button>)}
                      {!i.cancelled && d >= nowIso && !pendingShift.has(i.id) && (
                        <button type="button" className="btn btn-ghost" onClick={() => { setSwapFor(null); setOffFor(offFor === i.id ? null : i.id); }} style={{ minHeight: 36, padding: "4px 8px", fontSize: 12 }}>Can't make it</button>
                      )}
                    </span>
                  </div>
                  {swapFor === i.id && <ShiftSwapForm shiftId={i.id} label={`${format(parseISO(d), "EEE d MMM")} · ${rangeBare(i.start_time, i.end_time)}`} onDone={() => setSwapFor(null)} />}
                  {offFor === i.id && <CannotAttendForm shiftId={i.id} label={`${format(parseISO(d), "EEE d MMM")} · ${rangeBare(i.start_time, i.end_time)}`} onDone={() => setOffFor(null)} />}
                </div>
              );
            })}
          </div>
        );
      })}
      <div style={{ borderTop: "2px solid var(--color-divider)", marginTop: 16, paddingTop: 10 }}>
        <div style={{ fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)", marginBottom: 4 }}>Shift swaps</div>
        {swaps.isError ? <LoadError what="your swap requests" onRetry={() => swaps.refetch()} busy={swaps.isFetching} />
          : swaps.isLoading ? <div style={{ display: "flex", justifyContent: "center", padding: 12 }}><Loader2 className="h-5 w-5 animate-spin" /></div>
          : (swaps.data ?? []).length === 0 ? <div style={{ fontSize: 13, color: "var(--color-neutral-600)", padding: "6px 0" }}>No swap requests. Tap “Swap” on an upcoming shift to ask a colleague.</div>
          : swaps.data!.map((r) => {
            const l = swapLine(r);
            return (
              <div key={r.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{l.title}</div><span className={`tag ${l.cls}`} style={{ flex: "0 0 auto" }}>{l.tag}</span>
                </div>
                <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{l.sub}</div>
                {r.can_answer && <ShiftSwapAnswer id={r.id} />}
                {r.mine && isOpenSwap(r.status) && (
                  <button type="button" className="btn btn-ghost" disabled={cancelSwap.isPending} onClick={() => cancelSwap.mutate(r.id)} style={{ minHeight: 36, paddingLeft: 0, fontSize: 12 }}>Cancel request</button>
                )}
              </div>
            );
          })}
      </div>
    </div>
  );
}
