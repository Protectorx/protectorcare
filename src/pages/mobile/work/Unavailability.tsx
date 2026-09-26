// Worker design → Work › Unavailability: recurring and one-off blocks. Rostering and offers skip
// these times straight away (no approval step), so saved entries show "Saved".
import { useState } from "react";
import { format, parseISO } from "date-fns";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useSubmitOrQueue, useUnavailability, type Unavailability as U } from "@/hooks/use-worker-work";
import { useQueue } from "@/lib/worker-queue";
import { rangeBare } from "@/lib/worker-shift";
import { isoDay, statusTag } from "@/lib/worker-work";
import { ListHead, TagRow, emptyText, LoadError } from "@/components/mobile/ds";

const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const d = (iso: string) => format(parseISO(iso), "EEE d MMM");
export const unavRange = (from: string, to: string | null) => (to && to !== from ? `${d(from)} – ${d(to)}` : `${d(from)} · all day`);
function label(u: U): string {
  const times = u.start_time && u.end_time ? ` · ${rangeBare(u.start_time, u.end_time)}` : "";
  if (u.is_recurring) return `Every ${DOW[u.day_of_week ?? 0]}${times || " · all day"}`;
  if (!u.start_date) return "Unavailable";
  return times ? `${unavRange(u.start_date, u.end_date).replace(" · all day", "")}${times}` : unavRange(u.start_date, u.end_date);
}

export function Unavailability() {
  const { data = [], isLoading, isError, refetch, isFetching } = useUnavailability();
  const waiting = useQueue("unav");
  const submit = useSubmitOrQueue();
  const [open, setOpen] = useState(false);
  const blank = { from: isoDay(new Date()), to: isoDay(new Date()), reason: "" };
  const [f, setF] = useState(blank);

  const save = () => {
    if (!f.from || !f.to || f.to < f.from) { toast.error("Check the dates — To can’t be before From."); return; }
    submit.mutate({
      kind: "unav", fn: "worker_mobile_add_unavailability", args: { _from: f.from, _to: f.to, _reason: f.reason.trim() || null },
      display: { title: unavRange(f.from, f.to), sub: f.reason.trim() || "No reason given" },
    }, { onSuccess: (r) => { setOpen(false); setF(blank); toast(r === "queued" ? "Saved — will sync when online" : "Unavailability added"); } });
  };

  if (isError) return <LoadError what="your unavailability" onRetry={() => refetch()} busy={isFetching} />;
  if (isLoading) return <div style={{ display: "flex", justifyContent: "center", padding: 32 }}><Loader2 className="h-6 w-6 animate-spin" /></div>;
  const rows = [
    ...waiting.map((q) => ({ key: q.id, title: q.display.title, sub: q.display.sub, st: "queued" as const })),
    ...data.map((u) => ({ key: u.id, title: label(u), sub: u.reason || "No reason given", st: "saved" as const })),
  ];
  return (
    <div data-screen-label="Unavailability">
      <ListHead title="Recurring & one-off unavailability" open={open} onToggle={() => setOpen(!open)} openLabel="+ Add" />
      {open && (
        <div className="card" style={{ padding: 14, marginBottom: 14 }}>
          <div className="card-kicker">Add unavailability</div>
          <div style={{ display: "flex", gap: 10, marginTop: 10 }}>
            <div className="field" style={{ flex: 1 }}><label htmlFor="un-from">From</label><input id="un-from" className="input" type="date" min={isoDay(new Date())} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value, to: f.to < e.target.value ? e.target.value : f.to })} /></div>
            <div className="field" style={{ flex: 1 }}><label htmlFor="un-to">To</label><input id="un-to" className="input" type="date" min={f.from} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></div>
          </div>
          <div className="field" style={{ marginTop: 10 }}><label htmlFor="un-reason">Reason (optional)</label><input id="un-reason" className="input" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Uni class" /></div>
          <button className="btn btn-primary btn-block" disabled={submit.isPending} onClick={save} style={{ marginTop: 12, minHeight: 44 }}>Save</button>
        </div>
      )}
      {rows.length === 0 && <div style={emptyText}>You haven’t added any unavailability. Rostering won’t offer you shifts in blocked times.</div>}
      {rows.map((r) => { const [tag, cls] = statusTag(r.st); return <TagRow key={r.key} title={r.title} sub={r.sub} tag={tag} cls={cls} />; })}
    </div>
  );
}
