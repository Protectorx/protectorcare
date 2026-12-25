// Worker design → "Participant home" (ptabs/home) and "Family home" (ftabs/home): today's visit with
// the worker, Request extra support (plan-funded services → coordinator approval → worker matching),
// upcoming visits with the notice-window cancellation, the request board, plan at a glance, and for
// family the wellbeing summary, and a card for forms the provider sent. Family with care-updates-only consent see
// no money and change nothing.
import { TelehealthLinks } from "@/components/calendar/TelehealthLinks";
import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { usePortal } from "@/components/mobile/PortalLayout";
import WorkerBanningChecks from "@/components/WorkerBanningChecks";
import WorkerCredentials from "@/components/WorkerCredentials";
import { usePortalAction, usePortalForms, usePortalHome } from "@/hooks/use-mobile-portal";
import {
  cancelCopy, canCancelVisit, firstName, groupNote, longDate, money, planGroups, requestColumns, requestCopy,
  visitTag, visitWhen, visitWho, wellbeingRows, type PortalRequest, type Visit,
} from "@/lib/mobile-portal";
import { clock12, range12, t12 } from "@/lib/worker-shift";
import { Bar, Face, LoadFail, Spinner, caps, dateKicker, h1, muted, ruled, segStyle, smallBtn } from "./ui";

export default function ClientHome() {
  const ctx = usePortal();
  const family = ctx.role === "family";
  const full = !family || ctx.scope === "full";
  const q = usePortalHome();
  const forms = usePortalForms();
  const openForms = forms.data?.open.length ?? 0;
  const [confirming, setConfirming] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const cancel = usePortalAction<{ _shift_id: string }, { late: boolean; fee: number | null; window_hours: number }>("mportal_cancel_visit", {
    onDone: (r) => { setConfirming(null); toast(cancelCopy(r.late, r.fee, r.window_hours).toast); },
  });

  if (q.isLoading) return <Spinner />;
  if (q.isError || !q.data) return <LoadFail what="your visits" retry={() => q.refetch()} />;
  const h = q.data;
  const clientFirst = ctx.client?.first_name ?? "";
  const coord = ctx.coordinator ?? null;
  const coordFirst = firstName(coord?.split(",")[0]) || "your coordinator";
  const active = h.visits.filter((v) => v.status !== "cancelled");
  const todays = active.filter((v) => v.date === h.today);
  const lead = todays[0] ?? active[0] ?? null;
  const latest: PortalRequest | undefined = h.requests[0];
  const inFlight = latest && (latest.stage === "sent" || latest.stage === "approved");
  const showButton = !formOpen && !inFlight;

  return (
    <div data-screen-label={family ? "Family home" : "Participant home"}>
      <div style={dateKicker}>{family ? `${clientFirst}’s care · ` : ""}{longDate(h.today)}</div>
      <div style={{ ...h1, marginTop: 4 }}>Hi, {firstName(ctx.name) || "there"}</div>
      <TelehealthLinks />

      {openForms > 0 && (
        <Link to={family ? "/m/f/forms" : "/m/p/forms"} className="card" style={{ display: "block", marginTop: 14, padding: 14, textDecoration: "none", color: "inherit" }}>
          <div className="card-kicker">From {ctx.brand?.provider_name ?? "your provider"}</div>
          <div className="card-title" style={{ marginTop: 2 }}>{openForms === 1 ? "A form to fill in" : `${openForms} forms to fill in`}</div>
          <div className="card-meta" style={{ marginTop: 2 }}>{forms.data!.open[0].title}{openForms > 1 ? " and more" : ""} ›</div>
        </Link>
      )}

      <LeadVisit v={lead} today={h.today} family={family} clientFirst={clientFirst} notesShared={!!ctx.notes_shared} />

      {full && (
        <>
          {showButton && (
            <button type="button" className="btn btn-secondary btn-block" onClick={() => setFormOpen(true)} style={{ marginTop: 14, minHeight: 48, display: "inline-flex", gap: 8, alignItems: "center" }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5v14" /><path d="M5 12h14" /></svg>
              {family ? `Request extra support for ${clientFirst}` : latest ? "Request another service" : "Request extra support"}
            </button>
          )}
          {formOpen && (
            <RequestForm family={family} services={h.services} coordFirst={coordFirst} clientFirst={clientFirst}
              aged={ctx.funding === "aged_care"} today={h.today} onDone={() => setFormOpen(false)} />
          )}
          {!formOpen && latest && <RequestStatus r={latest} coord={coord} today={h.today} self={!family} onAgain={() => setFormOpen(true)} />}
        </>
      )}
      {family && !full && (
        <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 12, lineHeight: 1.5 }}>
          {clientFirst} has shared care updates with you. Budgets, approvals and changes aren’t enabled — {clientFirst} can grant full access in their Settings.
        </div>
      )}

      {family && (
        <div style={ruled}>
          <div style={{ ...caps, marginBottom: 6 }}>Wellbeing · last {h.wellbeing?.visits || 5} visits</div>
          {!h.wellbeing && <div style={muted}>Wellbeing and care notes are shared once {clientFirst} has chosen what to share with you.</div>}
          {wellbeingRows(h.wellbeing).map((w) => (
            <div key={w.k} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>{w.k}</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><span style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>{w.v}</span><span className={`tag ${w.cls}`}>{w.tag}</span></span>
            </div>
          ))}
          {h.wellbeing && <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 8, lineHeight: 1.5 }}>Drawn from workers’ wellbeing checks each visit. You’re notified immediately if an incident is reported — for the most serious kinds, the care team decides how you’re told.</div>}
          {h.wellbeing && <Link to="/m/f/plan" style={{ display: "inline-block", marginTop: 10, fontSize: 13, fontWeight: 600, color: "var(--color-accent-700)", minHeight: 24 }}>{clientFirst}’s plan &amp; goals ›</Link>}
        </div>
      )}

      <div style={ruled}>
        <div style={{ ...caps, marginBottom: 4 }}>Upcoming visits</div>
        {h.visits.length === 0 && <div style={muted}>No visits booked in the next three weeks.</div>}
        {h.visits.map((v) => {
          const t = visitTag(v);
          const copy = cancelCopy(v.notice_hours < h.window_hours, v.fee, h.window_hours);
          return (
            <div key={v.id} style={{ borderBottom: "1px solid var(--color-neutral-300)", padding: "12px 0" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <div><div style={{ fontSize: 14, fontWeight: 600 }}>{v.service}{v.from_request ? " — extra visit" : ""}</div><div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{visitWho(v)}</div></div>
                <div style={{ textAlign: "right", flex: "0 0 auto" }}><div style={{ fontSize: 12, fontWeight: 600 }}>{visitWhen(v, h.today)}</div><span className={`tag ${t.cls}`} style={{ marginTop: 4 }}>{t.tag}</span></div>
              </div>
              {(v.worker || v.offered_to) && <><WorkerBanningChecks shiftId={v.id} /><WorkerCredentials shiftId={v.id} /></>}
              {full && canCancelVisit(v) && confirming !== v.id && (
                <button type="button" onClick={() => setConfirming(v.id)} style={smallBtn}>Cancel visit</button>
              )}
              {confirming === v.id && (
                <div style={{ border: "2px solid var(--color-accent)", padding: "10px 12px", marginTop: 10 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: "var(--color-accent-700)" }}>{copy.head}</div>
                  <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 2, lineHeight: 1.5 }}>{copy.msg}</div>
                  <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                    <button type="button" className="btn btn-primary" disabled={cancel.isPending} onClick={() => cancel.mutate({ _shift_id: v.id })} style={{ flex: 1, minHeight: 40 }}>{cancel.isPending ? "Cancelling…" : "Confirm cancellation"}</button>
                    <button type="button" className="btn btn-ghost" onClick={() => setConfirming(null)} style={{ minHeight: 40 }}>Keep</button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {!family && latest && (
        <div style={ruled}>
          <div style={{ ...caps, marginBottom: 8 }}>Your requests</div>
          <div style={{ display: "flex", gap: 10, overflowX: "auto", paddingBottom: 8 }}>
            {requestColumns(latest, h.today, coord).map((col) => (
              <div key={col.name} style={{ flex: "0 0 140px", minWidth: 140 }}>
                <div style={{ borderBottom: "2px solid var(--color-divider)", paddingBottom: 6 }}>
                  <span style={{ fontSize: 10, letterSpacing: ".1em", textTransform: "uppercase", fontWeight: 700, color: col.reached ? "var(--color-accent-700)" : "var(--color-neutral-500)" }}>{col.name}</span>
                </div>
                <div style={{ paddingTop: 8 }}>
                  {col.hasCard && (
                    <div className="card" style={{ padding: "9px 10px" }}>
                      <div style={{ fontSize: 12, fontWeight: 700, lineHeight: 1.3 }}>{latest.service}</div>
                      <div style={{ fontSize: 10, color: "var(--color-neutral-600)", marginTop: 3, lineHeight: 1.45 }}>{col.cardSub}</div>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {!family && h.buckets.length > 0 && (
        <div style={ruled}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, marginBottom: 10 }}>
            <span style={caps}>Plan at a glance</span>
            <Link to="/m/p/plan" style={{ fontSize: 12, fontWeight: 600, color: "var(--color-accent-700)" }}>Plan &amp; goals ›</Link>
          </div>
          {planGroups(h.buckets).map((b) => (
            <div key={b.name} style={{ padding: "10px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, gap: 8 }}>
                <span style={{ fontWeight: 600 }}>{b.name}</span>
                <span style={{ fontVariantNumeric: "tabular-nums" }}>{b.total != null ? `${money((b.total ?? 0) - (b.used ?? 0), false)} left of ${money(b.total, false)}` : `${b.pct ?? 0}% used`}</span>
              </div>
              <Bar pct={b.pct} />
              <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 4 }}>{groupNote(b, h.today)}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function LeadVisit({ v, today, family, clientFirst, notesShared }: { v: Visit | null; today: string; family: boolean; clientFirst: string; notesShared: boolean }) {
  if (!v) {
    return (
      <div className="card elev-sm" style={{ marginTop: 18, borderLeft: "4px solid var(--color-accent)", padding: 16 }}>
        <span className="card-kicker" style={{ color: "var(--color-accent-700)" }}>No visits booked</span>
        <div className="card-meta" style={{ marginTop: 4 }}>Nothing is booked in the next three weeks.</div>
      </div>
    );
  }
  const isToday = v.date === today;
  const done = v.status === "completed" || !!v.checked_out_at;
  const wFirst = firstName(v.worker);
  // Design: the participant's kicker is "Today’s visit · completed"; family also see the finish time.
  const kicker = done
    ? `Today’s visit · completed${family && v.checked_out_at ? " " + clock12(v.checked_out_at) : ""}`
    : isToday ? `Today · ${t12(v.start)}` : `Next visit · ${visitWhen(v, today).split(" · ")[0]} · ${t12(v.start)}`;
  const meta = !v.worker ? "A worker is being matched for this visit — you’ll see who here."
    : done ? [v.has_note && (!family || notesShared) ? `${wFirst}’s note is in Care notes.` : `${wFirst} has finished the visit.`,
              family && notesShared ? (v.has_incident ? "An incident was reported at this visit." : "No incidents reported.") : null].filter(Boolean).join(" ")
    : v.checked_in_at ? `${wFirst} checked in at ${clock12(v.checked_in_at)}.`
    : family ? `You’ll see ${wFirst}’s check-in here the moment they arrive.` : `${wFirst} checks in when they arrive — you’ll see it here.`;
  const tag = family ? visitTag(v) : null;
  return (
    <div className="card elev-sm" style={{ marginTop: 18, borderLeft: "4px solid var(--color-accent)", padding: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
        <span className="card-kicker" style={{ color: "var(--color-accent-700)" }}>{kicker}</span>
        {family ? <span className={`tag ${tag!.cls}`}>{done ? "Completed" : v.checked_in_at ? "In progress" : "Scheduled"}</span> : <span className="tag tag-neutral">{v.service}</span>}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 6 }}>
        <Face name={v.worker} url={v.worker_photo} />
        <div style={{ minWidth: 0 }}>
          <div className="card-title">{v.worker ? (family ? `${v.worker} with ${clientFirst}` : v.worker) : "Worker being matched"}</div>
          <div className="card-body" style={{ marginTop: 2 }}>{family ? `${v.service} · ${range12(v.start, v.end)}` : `Your support worker · ${range12(v.start, v.end)}`}</div>
        </div>
      </div>
      <div className="card-meta" style={{ marginTop: 4 }}>{meta}</div>
      {(v.worker || v.offered_to) && <><WorkerBanningChecks shiftId={v.id} /><WorkerCredentials shiftId={v.id} /></>}
    </div>
  );
}

function RequestForm({ family, services, coordFirst, clientFirst, aged, today, onDone }: {
  family: boolean; services: string[]; coordFirst: string; clientFirst: string; aged: boolean; today: string; onDone: () => void;
}) {
  const tomorrow = (() => { const [y, m, d] = today.split("-").map(Number); const t = new Date(Date.UTC(y, m - 1, d + 1)); return t.toISOString().slice(0, 10); })();
  const [svc, setSvc] = useState<string | null>(null);
  const [date, setDate] = useState(tomorrow);
  const [start, setStart] = useState("10:00");
  const [end, setEnd] = useState("12:00");
  const [note, setNote] = useState("");
  const send = usePortalAction<Record<string, unknown>>("mportal_request_service", {
    onDone: () => { toast(`Request sent to ${coordFirst} for approval`); onDone(); },
  });
  const submit = () => {
    if (!svc) { toast.error("Pick a service first"); return; }
    send.mutate({ _service: svc, _date: date, _start: start, _end: end, _note: note.trim() || null });
  };
  return (
    <div className="card" style={{ marginTop: 12, padding: 14 }}>
      <div className="card-kicker">Request extra support</div>
      <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 4, lineHeight: 1.5 }}>
        {family
          ? `As ${clientFirst}’s authorised contact. Goes to ${coordFirst} for approval; the system then matches a suitable worker.`
          : `Goes to ${coordFirst}, your support coordinator, for approval. Once approved, the system matches a suitable worker automatically.`}
      </div>
      <div style={{ ...caps, margin: "12px 0 4px" }}>Service</div>
      <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginBottom: 8 }}>
        {aged ? "Showing only services funded in the Support at Home plan." : "Showing only supports allowed and allocated in the NDIS plan, with funds left."}
      </div>
      {services.length === 0
        ? <div style={{ fontSize: 12, color: "var(--color-neutral-700)" }}>No funded services have money left right now — message {coordFirst} to talk about options.</div>
        : <div role="radiogroup" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{services.map((s) => <button key={s} type="button" role="radio" aria-checked={svc === s} onClick={() => setSvc(s)} style={segStyle(svc === s)}>{s}</button>)}</div>}
      <div className="field" style={{ marginTop: 12 }}>
        <label htmlFor="mp-req-date">When</label>
        <div style={{ display: "flex", gap: 6 }}>
          <input id="mp-req-date" className="input" type="date" min={tomorrow} value={date} onChange={(e) => setDate(e.target.value)} style={{ flex: 1.4 }} />
          <input aria-label="From" className="input" type="time" value={start} onChange={(e) => setStart(e.target.value)} style={{ flex: 1 }} />
          <input aria-label="To" className="input" type="time" value={end} onChange={(e) => setEnd(e.target.value)} style={{ flex: 1 }} />
        </div>
      </div>
      {!family && (
        <div className="field" style={{ marginTop: 10 }}>
          <label htmlFor="mp-req-note">Anything we should know? (optional)</label>
          <input id="mp-req-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. prefer a quiet activity" />
        </div>
      )}
      <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
        <button type="button" className="btn btn-primary btn-block" disabled={send.isPending || services.length === 0} onClick={submit} style={{ marginTop: 0, minHeight: 44, flex: 1 }}>{send.isPending ? "Sending…" : "Send request"}</button>
        <button type="button" className="btn btn-ghost" onClick={onDone} style={{ minHeight: 44 }}>Close</button>
      </div>
    </div>
  );
}

function RequestStatus({ r, coord, today, self, onAgain }: { r: PortalRequest; coord: string | null; today: string; self: boolean; onAgain: () => void }) {
  const c = requestCopy(r, coord, today, self);
  return (
    <div className="card" style={{ marginTop: 12, padding: 14, borderLeft: "4px solid var(--color-accent)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
        <span className="card-kicker" style={{ color: "var(--color-accent-700)" }}>Extra support request</span><span className={`tag ${c.cls}`}>{c.tag}</span>
      </div>
      <div className="card-title" style={{ marginTop: 6, fontSize: 16 }}>{c.title}</div>
      <div style={{ fontSize: 13, lineHeight: 1.5, marginTop: 4, color: "var(--color-neutral-700)" }}>{c.body}</div>
      {c.settled && <button type="button" className="btn btn-ghost" onClick={onAgain} style={{ marginTop: 10, minHeight: 40, alignSelf: "flex-start" }}>Make another request</button>}
    </div>
  );
}
