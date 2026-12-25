// Worker design → In shift (Worker.dc.html, "In shift"): time on the clock, the rostered supports to
// tick off (they carry into the completion wizard), the "About" card for the client, and the shift's forms.
import { isTelehealthUrl, telehealthHost } from "@/lib/calendar-feed";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { useShift, useShiftTelehealth } from "@/hooks/use-worker-mobile";
import { ClientRisksCard } from "@/components/mobile/ClientRisksCard";
import { elapsedLabel, loadShiftDraft, saveShiftDraft, type ShiftDraft } from "@/lib/worker-shift";
import { LoadError } from "@/components/mobile/ds";
import { ShiftAlerts } from "@/components/mobile/ShiftAlerts";

const rowStyle: React.CSSProperties = { display: "flex", alignItems: "center", gap: 12, width: "100%", padding: "12px 0", background: "none", border: 0, borderBottom: "1px solid var(--color-neutral-300)", cursor: "pointer", textAlign: "left", minHeight: 44 };
export const tickBox = (done: boolean): React.CSSProperties => ({ width: 22, height: 22, flex: "0 0 auto", border: "2px solid var(--color-text)", background: done ? "var(--color-text)" : "var(--color-bg)", color: "var(--color-neutral-100)", display: "inline-flex", alignItems: "center", justifyContent: "center" });
export const Tick = () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>;

export function TaskRows({ draft, onToggle }: { draft: ShiftDraft; onToggle: (i: number) => void }) {
  return (
    <>
      {draft.tasks.map((t, i) => (
        <button key={t.label} role="checkbox" aria-checked={t.done} onClick={() => onToggle(i)} style={rowStyle}>
          <span style={tickBox(t.done)}>{t.done && <Tick />}</span>
          <span style={{ fontSize: 14, color: t.done ? "var(--color-neutral-500)" : "var(--color-text)", textDecoration: t.done ? "line-through" : "none", fontFamily: "var(--font-body)" }}>{t.label}</span>
        </button>
      ))}
    </>
  );
}

export default function OnShift() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data: shift, isLoading, isError, refetch, isFetching } = useShift(id);
  const { data: telehealth } = useShiftTelehealth(id);
  const [draft, setDraft] = useState<ShiftDraft | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { if (shift && !draft) setDraft(loadShiftDraft(shift.id, shift.tasks)); }, [shift, draft]);
  useEffect(() => { if (shift && draft) saveShiftDraft(shift.id, draft); }, [shift, draft]);
  // Not checked in (or already out) — back to the right place. Decide only on data the server has just
  // confirmed: while a refetch is in flight (or after it failed) the cached copy can predate the check-in
  // (E2E bug #7). A failed re-read shows the retry card below instead.
  useEffect(() => {
    if (!shift || isFetching || isError) return;
    if (shift.checked_out_at || shift.status === "completed") navigate("/m/today", { replace: true });
    else if (!shift.checked_in_at) navigate(`/m/shift/${shift.id}/checkin`, { replace: true });
  }, [shift, isFetching, isError, navigate]);

  if (isError) return <LoadError what="this shift" onRetry={() => refetch()} busy={isFetching} />;
  if (isLoading || !shift || !draft) {
    return <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}><Loader2 className="h-6 w-6 animate-spin" style={{ color: "var(--color-neutral-600)" }} /></div>;
  }

  const c = shift.client;
  const since = shift.checked_in_at ? new Date(shift.checked_in_at).getTime() : now;
  const toggle = (i: number) => setDraft((d) => d && ({ ...d, tasks: d.tasks.map((t, j) => (j === i ? { ...t, done: !t.done } : t)) }));
  const about = [c.about, c.about_detail].filter(Boolean).join(". ");

  return (
    <div data-screen-label="In shift" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "auto" }}>
      <div style={{ background: "var(--color-text)", color: "var(--color-neutral-100)", padding: "14px 20px", paddingTop: "calc(14px + env(safe-area-inset-top))", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <div style={{ fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", opacity: 0.7 }}>Checked in · {c.name ?? "Client"}</div>
          <div style={{ fontFamily: "var(--font-heading)", fontSize: 24, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{elapsedLabel(now - since)}</div>
        </div>
        <span className="tag tag-accent">On shift</span>
      </div>
      <div style={{ padding: "18px 20px", flex: 1, display: "flex", flexDirection: "column" }}>
        {isTelehealthUrl(telehealth) && (
          <a href={telehealth!} target="_blank" rel="noopener noreferrer" className="card"
             style={{ display: "block", padding: "12px 14px", marginBottom: 16, fontWeight: 600, textDecoration: "none" }}>
            Join the video call
            <span style={{ display: "block", fontSize: 12, fontWeight: 400, color: "var(--color-neutral-600)" }}>{telehealthHost(telehealth)}</span>
          </a>
        )}
        {(shift.alerts?.length ?? 0) > 0 && <div style={{ marginBottom: 16 }}><ShiftAlerts alerts={shift.alerts} first={c.first} compact /></div>}
        <div style={{ fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)", marginBottom: 8 }}>Rostered supports · set by your coordinator</div>
        {draft.tasks.length ? <TaskRows draft={draft} onToggle={toggle} />
          : <div style={{ fontSize: 13, color: "var(--color-neutral-700)", padding: "12px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>No supports are listed on {c.first ?? "the client"}’s care plan for this shift.</div>}
        {about && (
          <div className="card" style={{ padding: "12px 14px", marginTop: 16 }}>
            <div className="card-kicker">About {c.first ?? "the client"}</div>
            <div style={{ fontSize: 13, lineHeight: 1.55, marginTop: 4, color: "var(--color-neutral-800)" }}>{about}{/[.!?]$/.test(about) ? "" : "."}</div>
          </div>
        )}
        <ClientRisksCard shiftId={shift.id} first={c.first} stage="during" />
        <div style={{ marginTop: "auto", paddingTop: 16, paddingBottom: "env(safe-area-inset-bottom)" }}>
          <button className="btn btn-secondary btn-block" onClick={() => navigate(`/m/shift/${shift.id}/forms`)} style={{ minHeight: 48, marginBottom: 10 }}>Forms</button>
          <button className="btn btn-primary btn-block" onClick={() => navigate(`/m/shift/${shift.id}/complete`)} style={{ minHeight: 52 }}>Complete shift</button>
        </div>
      </div>
    </div>
  );
}
