// Worker design → Work › Leave: balances (the same leave engine as the web portal), leave requests,
// and the request form with its month calendar.
import { useMemo, useState } from "react";
import { addDays, addMonths, endOfMonth, format, isSameDay, parseISO, startOfMonth } from "date-fns";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useMobileLeave } from "@/hooks/use-worker-mobile";
import { useLeaveBasis, useSubmitOrQueue } from "@/hooks/use-worker-work";
import { useQueue } from "@/lib/worker-queue";
import { computeFdvBalance, computeLeaveBalances } from "@/lib/leave-engine";
import { LEAVE_TYPES, isoDay, leaveTitle, mondayOf, statusTag } from "@/lib/worker-work";
import { ListHead, Seg, TagRow, smallCaps, LoadError } from "@/components/mobile/ds";

const fmtD = (d: Date) => format(d, "EEE d MMM");
const navBtn: React.CSSProperties = { background: "none", border: 0, cursor: "pointer", color: "var(--color-text)", width: 32, height: 32, display: "inline-flex", alignItems: "center", justifyContent: "center", padding: 0 };
const dateBtn = (active: boolean): React.CSSProperties => ({ width: "100%", textAlign: "left", padding: "12px 14px", minHeight: 44, border: `2px solid ${active ? "var(--color-accent)" : "var(--color-divider)"}`, background: "var(--color-bg)", fontFamily: "var(--font-body)", fontSize: 14, fontWeight: 600, cursor: "pointer", color: "var(--color-text)" });

export function Leave() {
  const { data: leaves = [], isLoading, isError, refetch, isFetching } = useMobileLeave();
  const { data: basis } = useLeaveBasis();
  const waiting = useQueue("leave");
  const submit = useSubmitOrQueue();
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const nextMon = addDays(mondayOf(today), 7);
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<(typeof LEAVE_TYPES)[number][0] | null>(null);
  const [from, setFrom] = useState(nextMon);
  const [to, setTo] = useState(addDays(nextMon, 4));
  const [calFor, setCalFor] = useState<"from" | "to" | null>(null);
  const [month, setMonth] = useState(startOfMonth(nextMon));

  const balances = useMemo(() => {
    if (!basis) return [];
    const approved = leaves.filter((l) => l.status === "approved");
    const b = computeLeaveBalances({ hireDate: basis.hire_date, employmentType: basis.employment_type }, approved, basis.today);
    const fdv = computeFdvBalance(basis.hire_date, approved, basis.today);
    const h = (k: string) => `${(b.find((x) => x.kind === k)?.balanceHours ?? 0).toFixed(1)} h`;
    return [
      { k: "Annual leave", v: h("annual") },
      { k: "Personal / carer’s leave", v: h("personal") },
      { k: "Paid family & domestic violence leave", v: `${fdv.balanceDays.toFixed(1)} d` },
    ];
  }, [basis, leaves]);

  const pickDay = (d: Date) => {
    if (calFor === "from") { setFrom(d); if (to < d) setTo(d); setCalFor("to"); }
    else { setTo(d); if (from > d) setFrom(d); setCalFor(null); }
  };
  const openCal = (which: "from" | "to") => { setCalFor(calFor === which ? null : which); setMonth(startOfMonth(which === "from" ? from : to)); };

  const save = () => {
    if (!type) { toast.error("Choose the type of leave."); return; }
    const code = LEAVE_TYPES.find(([l]) => l === type)![1];
    submit.mutate({
      kind: "leave", fn: "worker_mobile_request_leave", args: { _type: code, _start: isoDay(from), _end: isoDay(to), _reason: null },
      display: { title: leaveTitle(code), sub: `${fmtD(from)} – ${fmtD(to)} · awaiting approval` },
    }, { onSuccess: (r) => { setOpen(false); setCalFor(null); setType(null); toast(r === "queued" ? "Saved — will sync when online" : "Leave request sent to your manager"); } });
  };

  // Personal and FDV leave can be recorded after the fact (up to 30 days back); annual leave is booked ahead.
  const earliest = type === "Personal" || type === "FDV" ? addDays(today, -30) : today;
  const first = startOfMonth(month);
  const lead = (first.getDay() + 6) % 7;
  const days = Array.from({ length: endOfMonth(month).getDate() }, (_, i) => addDays(first, i));

  const rows = [
    ...waiting.map((q) => ({ key: q.id, title: q.display.title, sub: q.display.sub, st: "queued" as const })),
    ...leaves.map((l) => ({
      key: l.id, title: leaveTitle(l.type),
      sub: `${fmtD(parseISO(l.start_date))} – ${fmtD(parseISO(l.end_date))} · ${l.status === "pending" ? "awaiting approval" : l.status === "approved" ? "approved" : "declined"}`,
      st: (l.status === "rejected" ? "declined" : l.status) as "pending" | "approved" | "declined",
    })),
  ];

  if (isError) return <LoadError what="your leave" onRetry={() => refetch()} busy={isFetching} />;
  if (isLoading) return <div style={{ display: "flex", justifyContent: "center", padding: 32 }}><Loader2 className="h-6 w-6 animate-spin" /></div>;
  return (
    <div data-screen-label="Leave">
      <div style={{ ...smallCaps, marginBottom: 8 }}>Balances as at {format(basis ? parseISO(basis.today) : today, "d MMM yyyy")}</div>
      {balances.map((b) => (
        <div key={b.k} style={{ display: "flex", justifyContent: "space-between", padding: "9px 0", borderBottom: "1px solid var(--color-neutral-300)", fontSize: 13 }}>
          <span>{b.k}</span><span style={{ fontFamily: "var(--font-heading)", fontWeight: 700 }}>{b.v}</span>
        </div>
      ))}
      <div style={{ marginTop: 18 }}>
        <ListHead title="Leave requests" open={open} onToggle={() => { setOpen(!open); setCalFor(null); }} openLabel="+ Request" />
      </div>
      {open && (
        <div className="card" style={{ padding: 14, marginBottom: 14 }}>
          <div className="card-kicker">New leave request</div>
          <div style={{ ...smallCaps, margin: "10px 0 6px" }}>Type</div>
          <Seg<(typeof LEAVE_TYPES)[number][0]> options={LEAVE_TYPES.map(([l]) => l)} value={type} onChange={setType} />
          <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
            <div className="field" style={{ flex: 1 }}><label>From</label><button type="button" onClick={() => openCal("from")} style={dateBtn(calFor === "from")}>{fmtD(from)}</button></div>
            <div className="field" style={{ flex: 1 }}><label>To</label><button type="button" onClick={() => openCal("to")} style={dateBtn(calFor === "to")}>{fmtD(to)}</button></div>
          </div>
          {calFor && (
            <div style={{ border: "2px solid var(--color-divider)", marginTop: 12, background: "var(--color-bg)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 10px", borderBottom: "2px solid var(--color-divider)" }}>
                <button type="button" aria-label="Previous month" disabled={month <= startOfMonth(earliest)} onClick={() => setMonth(addMonths(month, -1))} style={navBtn}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg></button>
                <span style={{ fontFamily: "var(--font-heading)", fontSize: 13, fontWeight: 700, letterSpacing: ".08em", textTransform: "uppercase" }}>{format(month, "MMMM yyyy")}</span>
                <button type="button" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))} style={navBtn}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg></button>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(7,1fr)", padding: "6px 6px 0", gap: 2 }}>
                {["M", "T", "W", "T", "F", "S", "S"].map((x, i) => <span key={i} style={{ fontSize: 10, letterSpacing: ".08em", textTransform: "uppercase", color: "var(--color-neutral-600)", textAlign: "center", padding: "4px 0" }}>{x}</span>)}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(7,1fr)", padding: "0 6px 6px", gap: 2 }}>
                {Array.from({ length: lead }, (_, i) => <span key={`l${i}`} style={{ minHeight: 36 }} />)}
                {days.map((d) => {
                  const past = d < earliest, end = isSameDay(d, from) || isSameDay(d, to), inRange = d > from && d < to;
                  return (
                    <button key={d.getDate()} type="button" disabled={past} onClick={() => pickDay(d)} aria-pressed={end}
                      style={{ minHeight: 36, border: 0, cursor: past ? "default" : "pointer", fontFamily: "var(--font-body)", fontSize: 13, fontWeight: 600, padding: 0,
                        background: end ? "var(--color-accent)" : inRange ? "var(--color-accent-100)" : "var(--color-bg)",
                        color: past ? "var(--color-neutral-400)" : end ? "#fff" : inRange ? "var(--color-accent-900)" : "var(--color-text)" }}>
                      {d.getDate()}
                    </button>
                  );
                })}
              </div>
              <div style={{ fontSize: 11, color: "var(--color-neutral-600)", padding: "8px 10px", borderTop: "1px solid var(--color-neutral-300)" }}>{calFor === "from" ? "Pick the first day of leave" : "Pick the last day of leave"}</div>
            </div>
          )}
          <button className="btn btn-primary btn-block" disabled={submit.isPending} onClick={save} style={{ marginTop: 12, minHeight: 44 }}>Submit request</button>
        </div>
      )}
      {rows.length === 0 && <div style={{ fontSize: 13, color: "var(--color-neutral-600)", padding: "8px 0" }}>No leave requests yet.</div>}
      {rows.map((r) => { const [tag, cls] = statusTag(r.st); return <TagRow key={r.key} title={r.title} sub={r.sub} tag={tag} cls={cls} />; })}
    </div>
  );
}
