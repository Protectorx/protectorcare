// Worker design → "Coordinator approvals": Approvals / Approved tabs. Pending: completed visits to
// sign off (with what billing already did by funding route), extra service requests (approve → the
// shift is created and offered to the best match; decline with a note), invoice queries, leave.
import { orgToday } from "@/lib/org-date";
import { useState } from "react";
import { toast } from "sonner";
import { mcall, useCoordApprovals, useCoordHome, usePortalAction } from "@/hooks/use-mobile-portal";
import { dayLabel, money, portalError, requestWhen, routingText } from "@/lib/mobile-portal";
import { rangeBare } from "@/lib/worker-shift";
import { LoadFail, Spinner, caps, h1, muted } from "./ui";
import WorkerBanningChecks from "@/components/WorkerBanningChecks";
import WorkerCredentials from "@/components/WorkerCredentials";

const tab = (on: boolean): React.CSSProperties => ({ padding: "10px 14px", minHeight: 42, background: "none", border: 0, borderBottom: `3px solid ${on ? "var(--color-accent)" : "transparent"}`, fontFamily: "var(--font-body)", fontSize: 13, fontWeight: 600, cursor: "pointer", color: on ? "var(--color-accent-700)" : "var(--color-neutral-600)" });

export default function CoordApprovals() {
  const q = useCoordApprovals();
  const home = useCoordHome();
  const today = home.data?.today ?? orgToday();
  const [view, setView] = useState<"pending" | "done">("pending");
  const [declining, setDeclining] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [leaveBusy, setLeaveBusy] = useState<string | null>(null);
  const sign = usePortalAction<{ _note_id: string; _verdict: string; _save_to_record: boolean }>("mportal_coord_review_note", { onDone: () => toast("Signed off — marked satisfied") });
  const decide = usePortalAction<{ _request_id: string; _approve: boolean; _note: string | null }, { stage: string; worker: string | null }>("mportal_coord_decide_request", {
    onDone: (r, a) => {
      setDeclining(null); setReason("");
      toast(!a._approve ? "Declined — the client and family are notified with your note"
        : r.worker ? `Approved — matched and offered to ${r.worker}` : "Approved — no eligible worker is free yet; you’ve been notified to arrange cover");
    },
  });
  const resolve = usePortalAction<{ _invoice_id: string; _note: string | null }>("mportal_coord_resolve_invoice", { onDone: () => toast("Query resolved — invoice released for payment") });
  const approveLeave = async (id: string) => {
    setLeaveBusy(id);
    try { await mcall("review_leave", { _leave_id: id, _approve: true, _note: "Approved from the coordinator app" }); toast("Leave approved — roster and payroll updated"); q.refetch(); home.refetch(); }
    catch (e) { toast.error(portalError(e)); } finally { setLeaveBusy(null); }
  };

  return (
    <div data-screen-label="Coordinator approvals">
      <div style={h1}>Approvals</div>
      <div role="tablist" style={{ display: "flex", gap: 2, borderBottom: "2px solid var(--color-divider)", marginTop: 12 }}>
        <button type="button" role="tab" aria-selected={view === "pending"} onClick={() => setView("pending")} style={tab(view === "pending")}>Approvals</button>
        <button type="button" role="tab" aria-selected={view === "done"} onClick={() => setView("done")} style={tab(view === "done")}>Approved</button>
      </div>
      {q.isLoading && <Spinner />}
      {q.isError && <LoadFail what="approvals" retry={() => q.refetch()} />}
      {q.data && view === "pending" && (
        <>
          <div style={{ marginTop: 14 }}>
            <div style={{ ...caps, marginBottom: 8 }}>Visit sign-off — completed visits</div>
            {q.data.reviews.length === 0 && <div style={muted}>No completed visits waiting for sign-off.</div>}
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {q.data.reviews.map((r) => (
                <div key={r.note_id} className="card" style={{ padding: 14 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}><span className="card-kicker">Awaiting your review</span><span className="tag tag-accent">Pending</span></div>
                  <div className="card-title" style={{ marginTop: 6, fontSize: 16 }}>{r.client} — {r.service}</div>
                  <div className="card-meta" style={{ marginTop: 2 }}>{[`${dayLabel(r.date, today)} ${rangeBare(r.start, r.end)}`, r.worker, r.worked_hours != null ? `${Number(r.worked_hours).toFixed(2)}h` : null, r.km ? `${Number(r.km).toFixed(1)} km` : null, "note filed"].filter(Boolean).join(" · ")}</div>
                  <div style={{ fontSize: 12, lineHeight: 1.55, color: "var(--color-neutral-700)", marginTop: 8 }}>{routingText(r.route, r.invoice, r.claim)}</div>
                  {r.worker && <><WorkerBanningChecks shiftId={r.shift_id} /><WorkerCredentials shiftId={r.shift_id} /></>}
                  <button type="button" className="btn btn-primary" disabled={sign.isPending} onClick={() => sign.mutate({ _note_id: r.note_id, _verdict: "satisfied", _save_to_record: false })} style={{ marginTop: 12, minHeight: 44, width: "100%" }}>Mark satisfied</button>
                </div>
              ))}
            </div>
          </div>
          <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 12 }}>
            {q.data.requests.map((r) => (
              <div key={r.id} className="card elev-sm" style={{ padding: 14, borderLeft: "4px solid var(--color-accent)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}><span className="card-kicker" style={{ color: "var(--color-accent-700)" }}>Extra service request</span><span className="tag tag-accent">Pending</span></div>
                <div className="card-title" style={{ marginTop: 6, fontSize: 16 }}>{r.client} — {r.service}</div>
                <div className="card-meta" style={{ marginTop: 2, flexWrap: "wrap" }}>
                  {requestWhen(r, today)} · requested via the app by {r.requested_by === "family" ? "family" : "the client"} · budget check: {r.funds_left != null ? `${r.service} has ${money(r.funds_left, false)} left` : "no funds recorded for this service"}
                </div>
                {r.note && <div style={{ fontSize: 12, marginTop: 6, color: "var(--color-neutral-700)" }}>“{r.note}”</div>}
                {declining === r.id ? (
                  <div style={{ marginTop: 12 }}>
                    <input className="input" aria-label="Reason" placeholder="Why — the client and family see this" value={reason} onChange={(e) => setReason(e.target.value)} />
                    <div style={{ display: "flex", gap: 10, marginTop: 8 }}>
                      <button type="button" className="btn btn-primary" disabled={decide.isPending || !reason.trim()} onClick={() => decide.mutate({ _request_id: r.id, _approve: false, _note: reason.trim() })} style={{ flex: 1, minHeight: 44 }}>Send decline</button>
                      <button type="button" className="btn btn-ghost" onClick={() => setDeclining(null)} style={{ minHeight: 44 }}>Back</button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
                    <button type="button" className="btn btn-primary" disabled={decide.isPending} onClick={() => decide.mutate({ _request_id: r.id, _approve: true, _note: null })} style={{ flex: 1, minHeight: 44 }}>Approve</button>
                    <button type="button" className="btn btn-ghost" onClick={() => { setDeclining(r.id); setReason(""); }} style={{ minHeight: 44 }}>Decline</button>
                  </div>
                )}
              </div>
            ))}
            {q.data.invoices.map((i) => (
              <div key={i.id} className="card" style={{ padding: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}><span className="card-kicker">Invoice query — {i.client}</span><span className="tag tag-outline">On hold</span></div>
                <div className="card-meta" style={{ marginTop: 6, flexWrap: "wrap" }}>{i.number} ({money(i.total)}) queried by the client. Review the line items and respond.</div>
                {i.notes && <div style={{ fontSize: 12, marginTop: 4, color: "var(--color-neutral-700)", whiteSpace: "pre-wrap" }}>{i.notes.split("\n").filter((l) => l.startsWith("Queried")).slice(-1)[0]}</div>}
                <button type="button" className="btn btn-secondary" disabled={resolve.isPending} onClick={() => resolve.mutate({ _invoice_id: i.id, _note: null })} style={{ marginTop: 10, minHeight: 44, alignSelf: "flex-start" }}>Resolve &amp; release</button>
              </div>
            ))}
            {q.data.leave.map((l) => (
              <div key={l.id} className="card" style={{ padding: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}><span className="card-kicker">Leave — {l.worker}</span><span className="tag tag-accent">Pending</span></div>
                <div className="card-meta" style={{ marginTop: 6 }}>{l.type.charAt(0).toUpperCase() + l.type.slice(1)} leave · {dayLabel(l.start, today)} – {dayLabel(l.end, today)}{l.reason ? ` · ${l.reason}` : ""}</div>
                <button type="button" className="btn btn-secondary" disabled={leaveBusy === l.id} onClick={() => approveLeave(l.id)} style={{ marginTop: 10, minHeight: 44, alignSelf: "flex-start" }}>Approve leave</button>
              </div>
            ))}
          </div>
        </>
      )}
      {q.data && view === "done" && (
        <div style={{ marginTop: 14 }}>
          {q.data.done.length === 0 && <div style={muted}>Nothing approved in the last 7 days.</div>}
          {q.data.done.map((a, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "11px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
              <div style={{ minWidth: 0 }}><div style={{ fontSize: 13, fontWeight: 600 }}>{a.title}</div><div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 2, lineHeight: 1.5 }}>{a.sub}</div></div>
              <span className="tag tag-neutral" style={{ flex: "0 0 auto" }}>{a.tag}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
