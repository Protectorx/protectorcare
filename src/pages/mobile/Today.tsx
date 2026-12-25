// Worker design → Today (Worker.dc.html, "Today"): date + greeting, the document-watch reminder, the
// day's first shift (next / cancelled / completed), then "Later today".
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import { useMobileAlerts, useRecentAccepts, useTodayShifts, useWorkerBrand, type TodayShift } from "@/hooks/use-worker-mobile";
import { countdown, distanceLabel, metresBetween, range12, rangeBare, rangeKicker, shiftPlace, t12 } from "@/lib/worker-shift";
import { greeting } from "@/components/mobile/kit";
import { usePassivePosition } from "@/hooks/use-passive-position";
import { ReadinessCard } from "@/components/mobile/ReadinessCard";

const kickerLabel: React.CSSProperties = { fontFamily: "var(--font-heading)", fontSize: 12, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)" };
const sectionLabel: React.CSSProperties = { fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)", marginBottom: 10 };
const dismissStyle: React.CSSProperties = { background: "none", border: 0, cursor: "pointer", color: "var(--color-neutral-600)", fontSize: 14, padding: "2px 4px", flex: "0 0 auto" };

/** 90 / 30 / 7-day document reminders: which one this is, and the ones still to come. */
function reminderStage(days: number): { kicker: string; next: number[] } {
  if (days < 0) return { kicker: "expired", next: [] };
  const stage = days <= 7 ? 7 : days <= 30 ? 30 : 90;
  return { kicker: `${stage}-day reminder`, next: [30, 7].filter((n) => n < stage) };
}

export default function Today() {
  const navigate = useNavigate();
  const { data: shifts = [], isLoading, isError, refetch, isFetching } = useTodayShifts();
  const alerts = useMobileAlerts();
  const { data: brand } = useWorkerBrand();
  const { data: accepts = [] } = useRecentAccepts();
  const pos = usePassivePosition();
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);

  const a = alerts.data;
  const doc = useMemo(() => [...(a?.documents ?? [])].sort((x, y) => x.days - y.days)[0] ?? null, [a]);
  const stage = doc ? reminderStage(doc.days) : null;
  const dismissKey = doc && stage ? `pc_wm_docwatch_${doc.name}_${stage.kicker}` : null;
  const [dismissed, setDismissed] = useState<string | null>(null);
  const docShown = !!doc && !!dismissKey && dismissed !== dismissKey && (() => { try { return localStorage.getItem(dismissKey) !== "1"; } catch { return true; } })();

  const first = shifts[0] ?? null;
  const later = shifts.slice(1);
  const done = (s: TodayShift) => s.status === "completed" || !!s.checked_out_at;
  const cancelled = (s: TodayShift) => s.status === "cancelled";
  // The shift that can be started now: the first one that isn't done or cancelled.
  const actionable = shifts.find((s) => !done(s) && !cancelled(s)) ?? null;
  const away = (s: TodayShift) => pos && s.client_lat != null && s.client_lng != null
    ? ` · ${distanceLabel(metresBetween(pos, { lat: s.client_lat, lng: s.client_lng }))} away` : "";
  const cxPay = (s: TodayShift) => (a?.cancellations ?? []).find((c) => c.shift_date === s.shift_date && (!c.client || c.client === s.client_name));
  const go = (s: TodayShift) => navigate(`/m/shift/${s.id}/${s.status === "in_progress" || (s.checked_in_at && !s.checked_out_at) ? "on" : "checkin"}`);
  const submittedMeta = (s: TodayShift) => [`Timesheet ${s.ref}`, "progress note filed", s.mileage_km ? `${Number(s.mileage_km).toFixed(1)} km logged` : null].filter(Boolean).join(" · ");

  return (
    <div data-screen-label="Today">
      <div style={kickerLabel}>{format(new Date(), "EEEE d MMMM")}</div>
      <div style={{ fontFamily: "var(--font-heading)", fontSize: 28, fontWeight: 700, marginTop: 4 }}>
        {greeting()}{brand?.first_name ? `, ${brand.first_name}` : ""}
      </div>

      <ReadinessCard />

      {a?.compliance_gap && (
        <div className="card" style={{ marginTop: 16, padding: 14, borderLeft: "4px solid var(--color-accent)" }}>
          <span className="card-kicker" style={{ color: "var(--color-accent-700)" }}>You can’t start shifts</span>
          <div style={{ fontSize: 13, lineHeight: 1.5, marginTop: 6 }}>{a.compliance_gap.replace(/^the worker's /, "Your ")}. Contact your coordinator.</div>
        </div>
      )}

      {docShown && doc && stage && (
        <div className="card" style={{ marginTop: 16, padding: 14, borderLeft: "4px solid var(--color-accent)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
            <span className="card-kicker" style={{ color: "var(--color-accent-700)" }}>AI document watch · {stage.kicker}</span>
            <button aria-label="Dismiss" onClick={() => { try { localStorage.setItem(dismissKey!, "1"); } catch { /* ignore */ } setDismissed(dismissKey); }} style={dismissStyle}>✕</button>
          </div>
          <div style={{ fontSize: 13, lineHeight: 1.5, marginTop: 6 }}>
            {doc.days < 0 ? (
              <>Your <strong>{doc.name}</strong> expired {format(new Date(`${doc.expiry_date}T00:00:00`), "d MMM yyyy")} — upload the renewal so you can keep working.</>
            ) : (
              <>Your <strong>{doc.name}</strong> expires {format(new Date(`${doc.expiry_date}T00:00:00`), "d MMM yyyy")} — in {doc.days} day{doc.days === 1 ? "" : "s"}.{stage.next.length ? ` Next reminders at ${stage.next.join(" and ")} days if not renewed.` : ""}</>
            )}
          </div>
          <button className="btn btn-secondary" onClick={() => navigate("/m/profile?sec=quals")} style={{ marginTop: 10, minHeight: 44 }}>Upload renewal</button>
        </div>
      )}

      {isLoading && <div style={{ display: "flex", justifyContent: "center", padding: "48px 0" }}><Loader2 className="h-6 w-6 animate-spin" style={{ color: "var(--color-neutral-600)" }} /></div>}

      {isError && (
        <div className="card" style={{ marginTop: 18, padding: 16 }}>
          <span className="card-kicker">Today</span>
          <div className="card-title" style={{ marginTop: 6 }}>Couldn’t load your shifts</div>
          <div className="card-meta" style={{ marginTop: 4 }}>Check your connection and try again.</div>
          <button className="btn btn-secondary" disabled={isFetching} onClick={() => refetch()} style={{ marginTop: 10, minHeight: 44 }}>{isFetching ? "Trying…" : "Try again"}</button>
        </div>
      )}

      {!isLoading && !isError && !first && (
        <div className="card" style={{ marginTop: 18, padding: 16 }}>
          <span className="card-kicker">Today</span>
          <div className="card-title" style={{ marginTop: 6 }}>No shifts today</div>
          <div className="card-meta" style={{ marginTop: 4 }}>Check Work for your roster and new offers.</div>
        </div>
      )}

      {first && cancelled(first) && (() => {
        const pay = cxPay(first);
        return (
          <div className="card" style={{ marginTop: 18, padding: 16, borderLeft: "4px solid var(--color-accent-300)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
              <span className="card-kicker">{t12(first.start_time)} shift · cancelled by client</span>
              <span className={`tag ${pay ? "tag-accent" : "tag-neutral"}`}>{pay ? "Paid" : "Not paid"}</span>
            </div>
            <div className="card-title" style={{ marginTop: 6 }}>{first.client_name ?? "Client"}</div>
            <div className="card-body" style={{ marginTop: 2 }}>
              {pay ? "Cancelled under 48 hours notice — you’re paid for the booked time." : "Cancelled with more than 48 hours notice — not paid."}
            </div>
            {pay && (
              <div className="card-meta" style={{ marginTop: 4 }}>
                Booked time ({rangeBare(first.start_time, first.end_time)}{pay.hours != null ? ` · ${pay.hours}h` : ""}) cancellation pay{pay.status === "paid" ? " · paid" : " · timesheet created"}
              </div>
            )}
          </div>
        );
      })()}

      {first && !cancelled(first) && !done(first) && (
        <div className="card elev-sm" style={{ marginTop: 18, borderLeft: "4px solid var(--color-accent)", padding: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
            <span className="card-kicker" style={{ color: "var(--color-accent-700)" }}>
              {first.checked_in_at && !first.checked_out_at ? `On shift · checked in ${t12(format(new Date(first.checked_in_at), "HH:mm"))}` : `Next shift · ${countdown(first.shift_date, first.start_time)}`}
            </span>
            {first.funding_tag && <span className="tag tag-neutral">{first.funding_tag}</span>}
          </div>
          <div className="card-title" style={{ marginTop: 6 }}>{first.client_name ?? "Client"}</div>
          <div className="card-body" style={{ marginTop: 2 }}>{[first.service, range12(first.start_time, first.end_time)].filter(Boolean).join(" · ")}</div>
          {shiftPlace(first.client_address, first.service_place) && <div className="card-meta" style={{ marginTop: 4 }}>{shiftPlace(first.client_address, first.service_place)}{away(first)}</div>}
          <button className="btn btn-primary btn-block" onClick={() => go(first)} disabled={!!a?.compliance_gap} style={{ marginTop: 14, minHeight: 48 }}>
            {first.checked_in_at && !first.checked_out_at ? "Continue shift" : "Check in"}
          </button>
        </div>
      )}

      {first && done(first) && (
        <div className="card" style={{ marginTop: 18, padding: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
            <span className="card-kicker">Completed · {first.checked_in_at && first.checked_out_at ? `${rangeBare(format(new Date(first.checked_in_at), "HH:mm"), format(new Date(first.checked_out_at), "HH:mm"))}` : rangeBare(first.start_time, first.end_time)}</span>
            <span className="tag tag-accent">Submitted</span>
          </div>
          <div className="card-title" style={{ marginTop: 6 }}>{first.client_name ?? "Client"}</div>
          <div className="card-meta" style={{ marginTop: 4 }}>{submittedMeta(first)}</div>
        </div>
      )}

      {(later.length > 0 || accepts.length > 0) && (
        <div style={{ borderTop: "2px solid var(--color-divider)", marginTop: 20, paddingTop: 12 }}>
          <div style={sectionLabel}>Later today</div>
          {later.map((s, i) => (
            <div key={s.id} className="card" style={{ padding: 14, marginTop: i ? 10 : 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                <span className="card-kicker">{rangeKicker(s.start_time, s.end_time)}</span>
                {done(s) ? <span className="tag tag-accent">Submitted</span>
                  : cancelled(s) ? <span className="tag tag-neutral">{cxPay(s) ? "Cancelled · paid" : "Cancelled"}</span>
                  : s.funding_tag ? <span className="tag tag-neutral">{s.funding_tag}</span> : null}
              </div>
              <div className="card-title" style={{ marginTop: 6, fontSize: 17 }}>{s.client_name ?? "Client"}</div>
              <div className="card-meta" style={{ marginTop: 2 }}>{[s.service, shiftPlace(s.client_address, s.service_place)].filter(Boolean).join(" · ")}</div>
              {actionable?.id === s.id && (
                <button className="btn btn-primary btn-block" onClick={() => go(s)} disabled={!!a?.compliance_gap} style={{ marginTop: 12, minHeight: 48 }}>
                  {s.checked_in_at && !s.checked_out_at ? "Continue shift" : "Check in"}
                </button>
              )}
              {done(s) && <div className="card-meta" style={{ marginTop: 4 }}>{submittedMeta(s)}</div>}
            </div>
          ))}
          {accepts.map((o) => (
            <div key={o.shift_id} className="card" style={{ padding: 14, marginTop: 10, borderLeft: "4px solid var(--color-accent-300)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                <span className="card-kicker">{format(new Date(`${o.shift_date}T00:00:00`), "EEE d MMM")} · {rangeBare(o.start_time, o.end_time)}</span>
                <span className="tag tag-accent">New</span>
              </div>
              <div className="card-title" style={{ marginTop: 6, fontSize: 17 }}>{o.client_name ?? "Client"}</div>
              <div className="card-meta" style={{ marginTop: 2 }}>{[o.service, "accepted from offers"].filter(Boolean).join(" · ")}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
