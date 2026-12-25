// Worker design → "Coordinator home" (ctabs/home): stats, new requests from clients and family,
// what needs attention, and today across the caseload with the notice-window cancellation.
import { useState } from "react";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { usePortal } from "@/components/mobile/PortalLayout";
import { useCoordHome, usePortalAction } from "@/hooks/use-mobile-portal";
import { coordCancelCopy, firstName, longDate, requestWhen } from "@/lib/mobile-portal";
import { greeting } from "@/components/mobile/kit";
import { rangeKicker } from "@/lib/worker-shift";
import { LoadFail, Spinner, caps, dateKicker, h1, muted, ruled, rowBtn, xBtn } from "./ui";
import WorkerBanningChecks from "@/components/WorkerBanningChecks";
import WorkerCredentials from "@/components/WorkerCredentials";

export default function CoordHome() {
  const ctx = usePortal();
  const navigate = useNavigate();
  const q = useCoordHome();
  const [confirming, setConfirming] = useState<string | null>(null);
  const cancel = usePortalAction<{ _shift_id: string }, { late: boolean; window_hours: number }>("mportal_coord_cancel_shift", {
    onDone: (r) => { setConfirming(null); toast(coordCancelCopy(r.late, r.window_hours).toast); },
  });
  if (q.isLoading) return <Spinner />;
  if (q.isError || !q.data) return <LoadFail what="your caseload" retry={() => q.refetch()} />;
  const h = q.data;
  const stats = [[h.stats.participants, "Participants"], [h.stats.shifts_today, "Shifts today"], [h.stats.open_items, "Open items"]] as const;
  const toApprovals = () => navigate("/m/c/approvals");
  return (
    <div data-screen-label="Coordinator home">
      <div style={dateKicker}>{longDate(h.today)}</div>
      <div style={{ ...h1, marginTop: 4 }}>{greeting()}{ctx.name ? `, ${firstName(ctx.name)}` : ""}</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", border: "2px solid var(--color-divider)", marginTop: 16 }}>
        {stats.map(([n, k], i) => (
          <div key={k} style={{ padding: "12px 14px", borderRight: i < 2 ? "2px solid var(--color-divider)" : "none" }}>
            <div style={{ fontFamily: "var(--font-heading)", fontSize: 24, fontWeight: 700 }}>{n}</div>
            <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 2 }}>{k}</div>
          </div>
        ))}
      </div>

      <div style={ruled}>
        <div style={{ ...caps, marginBottom: 8 }}>New requests</div>
        {h.requests.length === 0 && <div style={muted}>No new requests from clients or family right now.</div>}
        {h.requests.map((r) => (
          <button key={r.id} type="button" onClick={toApprovals} style={rowBtn}>
            <div style={{ minWidth: 0 }}><div style={{ fontSize: 14, fontWeight: 600 }}>Extra service — {r.client}</div>
              <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{r.service} · {requestWhen(r, h.today)} · requested by {r.requested_by === "family" ? "family" : "the client"}</div></div>
            <span className={`tag ${r.stage === "sent" ? "tag-accent" : "tag-neutral"}`} style={{ flex: "0 0 auto" }}>
              {r.stage === "sent" ? "Action" : r.stage === "rejected" ? "Declined" : r.stage === "approved" ? "Approved" : "Matched"}
            </span>
          </button>
        ))}
      </div>

      <div style={ruled}>
        <div style={{ ...caps, marginBottom: 8 }}>Needs your attention</div>
        {h.attention.length === 0 && <div style={muted}>Nothing needs you right now.</div>}
        {h.attention.map((a, i) => {
          const body = (
            <>
              <div style={{ minWidth: 0 }}><div style={{ fontSize: 14, fontWeight: 600 }}>{a.title}</div><div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{a.sub}</div></div>
              <span className={`tag ${a.accent ? "tag-accent" : "tag-outline"}`} style={{ flex: "0 0 auto" }}>{a.tag}</span>
            </>
          );
          // Approvals items open Approvals; an unfilled visit opens that participant's case. An
          // expiring worker document has no coordinator screen on the phone, so it isn't a button.
          if (a.kind === "document") return <div key={i} style={{ ...rowBtn, cursor: "default" }}>{body}</div>;
          const go = a.kind === "unfilled" && a.client_id ? () => navigate(`/m/c/case/${a.client_id}`) : toApprovals;
          return <button key={i} type="button" onClick={go} style={rowBtn}>{body}</button>;
        })}
      </div>

      <div style={ruled}>
        <div style={{ ...caps, marginBottom: 8 }}>Today across your caseload</div>
        {h.today_rows.length === 0 && <div style={muted}>Nothing rostered today.</div>}
        {h.today_rows.map((t) => {
          const late = t.notice_hours < h.window_hours;
          const canCancel = (t.status === "scheduled" || t.status === "approved") && !t.checked_in && t.notice_hours > 0;
          const tag = t.status === "cancelled" ? "Cancelled" : t.status === "completed" ? "Completed" : t.checked_in ? "In progress" : t.worker ? "Scheduled" : "Unfilled";
          const copy = coordCancelCopy(late, h.window_hours);
          return (
            <div key={t.id} style={{ borderBottom: "1px solid var(--color-neutral-300)", padding: "11px 0" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <div><div style={{ fontSize: 13, fontWeight: 600 }}>{t.client} · {t.worker ?? "no worker yet"}</div><div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{t.service} · {rangeKicker(t.start, t.end)}</div></div>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flex: "0 0 auto" }}>
                  <span className={`tag ${t.status === "completed" ? "tag-accent" : t.status === "cancelled" ? "tag-outline" : "tag-neutral"}`}>{tag}</span>
                  {canCancel && confirming !== t.id && <button type="button" aria-label="Cancel shift" onClick={() => setConfirming(t.id)} style={xBtn}>✕</button>}
                </span>
              </div>
              {t.worker && <><WorkerBanningChecks shiftId={t.id} /><WorkerCredentials shiftId={t.id} /></>}
              {confirming === t.id && (
                <div style={{ border: "2px solid var(--color-accent)", padding: "10px 12px", marginTop: 10 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: "var(--color-accent-700)" }}>{copy.head}</div>
                  <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 2, lineHeight: 1.5 }}>{copy.msg}</div>
                  <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                    <button type="button" className="btn btn-primary" disabled={cancel.isPending} onClick={() => cancel.mutate({ _shift_id: t.id })} style={{ flex: 1, minHeight: 40 }}>{cancel.isPending ? "Cancelling…" : "Cancel shift"}</button>
                    <button type="button" className="btn btn-ghost" onClick={() => setConfirming(null)} style={{ minHeight: 40 }}>Keep</button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
