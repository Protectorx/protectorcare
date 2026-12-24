// Worker design → Work › Timesheets: a week's entries (check-ins create them), manual corrections for a
// coordinator to approve, whether pay rates are verified for the period, and submitting the week for approval
// (worker_mobile_submit_timesheet: a PIN-only worker has no other way to submit, Q08).
import { useState } from "react";
import { addDays, format, parseISO } from "date-fns";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useSubmitOrQueue, useSubmitTimesheetWeek, useTimesheetWeek } from "@/hooks/use-worker-work";
import { useQueue } from "@/lib/worker-queue";
import { hoursLabel, range12 } from "@/lib/worker-shift";
import { isoDay, mondayOf, statusTag, weekLabel, weekSubmitState } from "@/lib/worker-work";
import { ListHead, TagRow, emptyText, LoadError } from "@/components/mobile/ds";

const hm = (t: string | null) => t?.slice(0, 5) ?? "";

export function Timesheets() {
  const thisWeek = isoDay(mondayOf(new Date()));
  // Workers usually submit the week just finished, so earlier weeks are one tap away; never a future week.
  const [week, setWeek] = useState(thisWeek);
  const shiftWeek = (n: number) => setWeek(isoDay(addDays(parseISO(week), 7 * n)));
  const { data, isLoading, isError, refetch, isFetching } = useTimesheetWeek(week);
  const waiting = useQueue("timesheet");
  const submit = useSubmitOrQueue();
  const submitWeek = useSubmitTimesheetWeek();
  const [open, setOpen] = useState(false);
  const today = isoDay(new Date());
  // A new entry's day defaults to, and stays within, the week shown (never after today).
  const weekLast = isoDay(addDays(parseISO(week), 6));
  const entryMax = weekLast < today ? weekLast : today;
  const [f, setF] = useState({ day: today, start: "", end: "" });
  const entryDay = f.day >= week && f.day <= entryMax ? f.day : entryMax;

  const save = () => {
    if (!entryDay || !f.start || !f.end) { toast.error("Add the day, start and end."); return; }
    submit.mutate({
      kind: "timesheet", fn: "worker_mobile_add_manual_timesheet", args: { _work_date: entryDay, _start: f.start, _end: f.end },
      display: { title: `${format(parseISO(entryDay), "EEE d MMM")} · Manual entry`, sub: `${f.start} – ${f.end} · awaiting coordinator approval` },
    }, {
      onSuccess: (r) => { setOpen(false); setF({ day: today, start: "", end: "" }); toast(r === "queued" ? "Saved — will sync when online" : "Timesheet entry submitted"); },
    });
  };

  const weekNav = (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
      <button type="button" className="btn btn-secondary" aria-label="Previous week" onClick={() => shiftWeek(-1)} style={{ minHeight: 40 }}><ChevronLeft className="h-4 w-4" /></button>
      {week !== thisWeek && <button type="button" className="btn btn-secondary" onClick={() => setWeek(thisWeek)} style={{ minHeight: 40 }}>This week</button>}
      <button type="button" className="btn btn-secondary" aria-label="Next week" disabled={week >= thisWeek} onClick={() => shiftWeek(1)} style={{ minHeight: 40 }}><ChevronRight className="h-4 w-4" /></button>
    </div>
  );
  if (isError) return <>{weekNav}<LoadError what="your timesheets" onRetry={() => refetch()} busy={isFetching} /></>;
  if (isLoading || !data) return <>{weekNav}<div style={{ display: "flex", justifyContent: "center", padding: 32 }}><Loader2 className="h-6 w-6 animate-spin" /></div></>;
  const state = weekSubmitState(data, waiting.length, week, today);
  // No new entries for a week that is submitted or approved (the server refuses them: week_already_submitted),
  // nor for one wholly older than the 28 days manual entries may go back (manual_entry_window).
  const canAdd = !data.space_worker && data.status !== "submitted" && data.status !== "approved"
    && weekLast >= isoDay(addDays(new Date(), -28));
  const sending = submitWeek.isPending && submitWeek.variables === week;
  const send = () => submitWeek.mutate(week, {
    onSuccess: (r) => toast(`Week submitted for approval: ${hoursLabel(Number(r.total_hours) || 0)}`),
  });
  const rows = [
    ...waiting.map((q) => ({ key: q.id, title: q.display.title, sub: q.display.sub, st: "queued" as const })),
    ...data.entries.map((e) => ({
      key: e.id,
      title: `${format(parseISO(e.work_date), "EEE d MMM")} · ${e.kind === "manual" ? "Manual entry" : e.client ?? "Shift"}`,
      sub: e.kind === "manual"
        ? `${hm(e.start)} – ${hm(e.end)} · ${e.status === "pending" ? "awaiting coordinator approval" : e.status === "approved" ? `approved${e.client ? ` · ${e.client}` : ""}` : `declined${e.review_note ? ` — ${e.review_note}` : ""}`}`
        : [range12(e.start, e.end), hoursLabel(e.hours ?? 0), e.ref].filter(Boolean).join(" · "),
      st: e.status,
    })),
  ];

  return (
    <div data-screen-label="Timesheets">
      {weekNav}
      <ListHead title={weekLabel(week)} open={open && canAdd} onToggle={canAdd ? () => setOpen(!open) : undefined} openLabel="+ New entry" />
      {open && canAdd && (
        <div className="card" style={{ padding: 14, marginBottom: 14 }}>
          <div className="card-kicker">New timesheet entry</div>
          <div style={{ display: "flex", gap: 10, marginTop: 10 }}>
            <div className="field" style={{ flex: 1 }}><label htmlFor="ts-day">Day</label><input id="ts-day" className="input" type="date" value={entryDay} min={week} max={entryMax} onChange={(e) => setF({ ...f, day: e.target.value })} /></div>
          </div>
          <div style={{ display: "flex", gap: 10, marginTop: 10 }}>
            <div className="field" style={{ flex: 1 }}><label htmlFor="ts-start">Start</label><input id="ts-start" className="input" type="time" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></div>
            <div className="field" style={{ flex: 1 }}><label htmlFor="ts-end">End</label><input id="ts-end" className="input" type="time" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></div>
          </div>
          <button className="btn btn-primary btn-block" disabled={submit.isPending} onClick={save} style={{ marginTop: 12, minHeight: 44 }}>Save entry</button>
        </div>
      )}
      <div style={{ border: "2px solid var(--color-divider)", background: "var(--color-neutral-100)", padding: "9px 12px", marginBottom: 12, fontSize: 12, lineHeight: 1.5, color: "var(--color-neutral-700)" }}>
        Payroll submits only once award pay rates and SCHADS levels are verified for the period. <strong>This period: {data.verified ? "verified ✓" : "not verified yet — your manager is checking"}</strong>
      </div>
      {rows.length === 0 && <div style={emptyText}>No entries yet this week. Check-ins create timesheets automatically; use New entry for manual corrections.</div>}
      {rows.map((r) => { const [tag, cls] = statusTag(r.st); return <TagRow key={r.key} title={r.title} sub={r.sub} tag={tag} cls={cls} />; })}
      <div className="card" data-testid="week-submit" style={{ padding: 14, marginTop: 14 }}>
        <div className="card-kicker">Timesheet for the week</div>
        <p style={{ fontSize: 13, lineHeight: 1.5, margin: "8px 0 0" }}>{state.text}</p>
        {(state.kind === "submit" || state.kind === "resubmit") && (
          <button className="btn btn-primary btn-block" disabled={submitWeek.isPending} onClick={send} style={{ marginTop: 12, minHeight: 44 }}>
            {sending ? "Submitting…" : state.kind === "resubmit" ? "Submit again" : "Submit week"}
          </button>
        )}
      </div>
    </div>
  );
}
