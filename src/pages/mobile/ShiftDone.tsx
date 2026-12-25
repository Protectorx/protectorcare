// Worker design → Checkout complete (Worker.dc.html, "Checkout complete"): what just happened —
// only what the server actually did — and what's up next.
import { useEffect, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { format } from "date-fns";
import { useTodayShifts, useUpcomingShifts, useWorkerBrand, type CompleteResult } from "@/hooks/use-worker-mobile";
import { clock12, hoursLabel, range12, shiftPlace, t12 } from "@/lib/worker-shift";

type DoneInfo = CompleteResult & { first: string; client: string | null; service: string | null; checked_out_at: string };

export default function ShiftDone() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data: brand } = useWorkerBrand();
  const { data: today = [] } = useTodayShifts();
  const { data: upcoming = [] } = useUpcomingShifts(14);
  const [revealed, setRevealed] = useState(0);
  const info: DoneInfo | null = (() => { try { return JSON.parse(sessionStorage.getItem(`pc_wm_done_${id}`) ?? "null"); } catch { return null; } })();

  useEffect(() => {
    let n = 0;
    const t = setInterval(() => { n++; setRevealed(n); if (n >= 6) clearInterval(t); }, 350);
    return () => clearInterval(t);
  }, []);

  if (!info) return <Navigate to="/m/today" replace />;

  const after = [
    `Timesheet ${info.ref} created — ${hoursLabel(info.hours)}${info.schads_level ? ` @ SCHADS L${info.schads_level}` : ""}`,
    `Progress note saved to ${info.first}’s client record`,
    `Sent for billing — ${info.service ?? "shift"}, ${hoursLabel(info.hours)}${info.km ? ` + ${Number(info.km).toFixed(1)} km` : ""}`,
    info.km_amount ? `Travel claim added to your next pay — $${Number(info.km_amount).toFixed(2)}` : null,
    info.incident_id ? "Incident report sent to your coordinator" : null,
    info.coordinators_notified > 0 ? `${info.coordinator ?? "Your coordinator"} (coordinator) notified of completion` : "Completion visible to your manager",
  ].filter(Boolean) as string[];

  // Up next: a later shift today, else the next rostered one.
  const laterToday = today.find((s) => s.id !== id && s.status !== "completed" && s.status !== "cancelled" && !s.checked_out_at);
  const nextDay = upcoming.find((s) => s.id !== id && s.shift_date > (today[0]?.shift_date ?? ""));
  const doneToday = today.filter((s) => s.status === "completed" || s.checked_out_at || s.id === id).length;
  const next = laterToday
    ? { kicker: `Up next · ${t12(laterToday.start_time)}`, tag: laterToday.funding_tag ?? "Today", title: [laterToday.client_name, laterToday.service].filter(Boolean).join(" — "), meta: shiftPlace(laterToday.client_address, laterToday.service_place) ?? range12(laterToday.start_time, laterToday.end_time) }
    : nextDay
      ? { kicker: `Up next · ${format(new Date(`${nextDay.shift_date}T00:00:00`), "EEE d MMM")}`, tag: nextDay.title ?? "Rostered", title: nextDay.client_name ?? "Shift", meta: [range12(nextDay.start_time, nextDay.end_time), nextDay.suburb].filter(Boolean).join(" · ") }
      : { kicker: "That’s a wrap", tag: "Today", title: "No more shifts today", meta: `${doneToday} shift${doneToday === 1 ? "" : "s"}, ${doneToday} record${doneToday === 1 ? "" : "s"} filed. See you tomorrow.` };

  const rowStyle = (i: number): React.CSSProperties => ({ display: "flex", gap: 10, alignItems: "flex-start", fontSize: 13, lineHeight: 1.5, padding: "8px 0", borderBottom: "1px solid var(--color-neutral-300)", opacity: revealed > i ? 1 : 0, transform: revealed > i ? "none" : "translateY(6px)", transition: "all .35s" });

  return (
    <div data-screen-label="Checkout complete" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "auto" }}>
      <div style={{ background: "var(--color-accent)", color: "#fff", padding: "28px 24px", paddingTop: "calc(28px + env(safe-area-inset-top))" }}>
        <div style={{ fontSize: 11, letterSpacing: ".14em", textTransform: "uppercase", opacity: 0.85 }}>Checked out · {clock12(info.checked_out_at)}</div>
        <div style={{ fontFamily: "var(--font-heading)", fontSize: 30, fontWeight: 700, lineHeight: 1.1, marginTop: 8 }}>Shift complete.<br />Well done{brand?.first_name ? `, ${brand.first_name}` : ""}.</div>
      </div>
      <div style={{ padding: "18px 24px", flex: 1, display: "flex", flexDirection: "column", paddingBottom: "calc(18px + env(safe-area-inset-bottom))" }}>
        <div style={{ fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)", marginBottom: 8 }}>What just happened</div>
        {after.map((label, i) => (
          <div key={label} style={rowStyle(i)}>
            <span style={{ color: "var(--color-accent)", flex: "0 0 auto", display: "inline-flex" }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
            </span>
            <span>{label}</span>
          </div>
        ))}
        <div className="card" style={{ padding: 14, marginTop: 18 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
            <span className="card-kicker" style={{ color: "var(--color-accent-700)" }}>{next.kicker}</span><span className="tag tag-neutral">{next.tag}</span>
          </div>
          <div className="card-title" style={{ marginTop: 6, fontSize: 17 }}>{next.title}</div>
          <div className="card-meta" style={{ marginTop: 2 }}>{next.meta}</div>
        </div>
        <button className="btn btn-primary btn-block" onClick={() => navigate("/m/today")} style={{ marginTop: "auto", minHeight: 48 }}>Back to Today</button>
      </div>
    </div>
  );
}
