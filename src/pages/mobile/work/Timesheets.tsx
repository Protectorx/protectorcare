// Worker design → Work › Timesheets: this week's entries (check-ins create them), manual
// corrections for a coordinator to approve, and whether pay rates are verified for the period.
import { useState } from "react";
import { format, parseISO } from "date-fns";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useSubmitOrQueue, useTimesheetWeek } from "@/hooks/use-worker-work";
import { useQueue } from "@/lib/worker-queue";
import { hoursLabel, range12 } from "@/lib/worker-shift";
import { isoDay, mondayOf, statusTag, weekLabel } from "@/lib/worker-work";
import { ListHead, TagRow, emptyText, LoadError } from "@/components/mobile/ds";

const hm = (t: string | null) => t?.slice(0, 5) ?? "";

export function Timesheets() {
  const week = isoDay(mondayOf(new Date()));
  const { data, isLoading, isError, refetch, isFetching } = useTimesheetWeek(week);
  const waiting = useQueue("timesheet");
  const submit = useSubmitOrQueue();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ day: isoDay(new Date()), start: "", end: "" });

  const save = () => {
    if (!f.day || !f.start || !f.end) { toast.error("Add the day, start and end."); return; }
    submit.mutate({
      kind: "timesheet", fn: "worker_mobile_add_manual_timesheet", args: { _work_date: f.day, _start: f.start, _end: f.end },
      display: { title: `${format(parseISO(f.day), "EEE d MMM")} · Manual entry`, sub: `${f.start} – ${f.end} · awaiting coordinator approval` },
    }, {
      onSuccess: (r) => { setOpen(false); setF({ day: isoDay(new Date()), start: "", end: "" }); toast(r === "queued" ? "Saved — will sync when online" : "Timesheet entry submitted"); },
    });
  };

  if (isError) return <LoadError what="your timesheets" onRetry={() => refetch()} busy={isFetching} />;
  if (isLoading || !data) return <div style={{ display: "flex", justifyContent: "center", padding: 32 }}><Loader2 className="h-6 w-6 animate-spin" /></div>;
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
      <ListHead title={weekLabel(week)} open={open} onToggle={() => setOpen(!open)} openLabel="+ New entry" />
      {open && (
        <div className="card" style={{ padding: 14, marginBottom: 14 }}>
          <div className="card-kicker">New timesheet entry</div>
          <div style={{ display: "flex", gap: 10, marginTop: 10 }}>
            <div className="field" style={{ flex: 1 }}><label htmlFor="ts-day">Day</label><input id="ts-day" className="input" type="date" value={f.day} max={isoDay(new Date())} onChange={(e) => setF({ ...f, day: e.target.value })} /></div>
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
    </div>
  );
}
