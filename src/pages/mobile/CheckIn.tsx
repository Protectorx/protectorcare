// Worker design → Check in (Worker.dc.html, "Check in"): the geofence map, where the worker is
// relative to the client's service address, and the check-in button that unlocks inside the fence.
// The design's "Simulate arrival (demo)" is replaced by the phone's real location.
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { useCheckIn, useShift } from "@/hooks/use-worker-mobile";
import { ClientRisksCard } from "@/components/mobile/ClientRisksCard";
import { distanceLabel, metresBetween, t12 } from "@/lib/worker-shift";
import { LoadError } from "@/components/mobile/ds";
import { ShiftAlerts } from "@/components/mobile/ShiftAlerts";
import { criticalAlerts } from "@/lib/contact-preference";

const backBtnStyle: React.CSSProperties = { background: "none", border: 0, cursor: "pointer", color: "var(--color-text)", width: 36, height: 36, display: "inline-flex", alignItems: "center", justifyContent: "center", padding: 0 };

export function BackBar({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 20px", paddingTop: "calc(12px + env(safe-area-inset-top))", borderBottom: "2px solid var(--color-divider)" }}>
      <button aria-label="Back" onClick={onBack} style={backBtnStyle}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m12 19-7-7 7-7" /><path d="M19 12H5" /></svg>
      </button>
      <div style={{ fontFamily: "var(--font-heading)", fontWeight: 700, fontSize: 16 }}>{title}</div>
    </div>
  );
}

type Fix = { lat: number; lng: number; acc: number } | "denied" | "unavailable" | null;

function useWatchPosition(): Fix {
  const [fix, setFix] = useState<Fix>(null);
  useEffect(() => {
    if (!("geolocation" in navigator)) { setFix("unavailable"); return; }
    const id = navigator.geolocation.watchPosition(
      (p) => setFix({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
      (e) => setFix(e.code === 1 ? "denied" : "unavailable"),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, []);
  return fix;
}

export default function CheckIn() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data: shift, isLoading, isError, refetch, isFetching } = useShift(id);
  const fix = useWatchPosition();
  const checkIn = useCheckIn();
  // A critical alert (an anaphylaxis risk, a staff "critical" flag) must be read before check-in.
  const [readAlerts, setReadAlerts] = useState(false);

  if (isError) return <LoadError what="this shift" onRetry={() => refetch()} busy={isFetching} />;
  if (isLoading || !shift) {
    return <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}><Loader2 className="h-6 w-6 animate-spin" style={{ color: "var(--color-neutral-600)" }} /></div>;
  }

  const c = shift.client;
  const fenced = c.lat != null && c.lng != null;
  const radius = c.radius_m || 100;
  const here = fix && typeof fix === "object" ? fix : null;
  const dist = fenced && here ? metresBetween(here, { lat: c.lat!, lng: c.lng! }) : null;
  const inside = !fenced || (dist != null && dist <= radius);
  // The support may happen away from the participant's address (#182): then there is no pin to fence on.
  const elsewhere = shift.service_place ?? null;
  const addrShort = elsewhere ?? c.address_short ?? c.address ?? "the service address";

  // Worker dot: 75 px on the map = the geofence radius; clamp to the map edges when far away.
  let dot = { left: "78%", top: "18%" };
  if (fenced && here) {
    const mPerDegLat = 111_320, mPerDegLng = 111_320 * Math.cos((c.lat! * Math.PI) / 180);
    const dx = (here.lng - c.lng!) * mPerDegLng, dy = (here.lat - c.lat!) * mPerDegLat;
    const scale = 75 / radius;
    const px = Math.max(-170, Math.min(170, dx * scale)), py = Math.max(-125, Math.min(125, -dy * scale));
    dot = { left: `calc(50% + ${px - 8}px)`, top: `calc(50% + ${py - 8}px)` };
  } else if (!fenced) {
    dot = { left: "calc(50% + 24px)", top: "calc(50% - 30px)" };
  }

  // Away from the participant's address the location isn't fenced, but it is still required (and recorded).
  const needsFix = fenced || !!elsewhere;
  const geoTitle = elsewhere ? (here ? "Ready to check in" : fix === "denied" ? "Turn on location" : fix === "unavailable" ? "Location unavailable" : "Finding your location…")
    : !fenced ? "Ready to check in"
    : fix === "denied" ? "Turn on location"
    : fix === "unavailable" ? "Location unavailable"
    : !here ? "Finding your location…"
    : inside ? "You’ve arrived" : "Outside service area";
  const geoTag = elsewhere ? "Support location" : !fenced ? "No geofence" : dist == null ? "Locating" : inside ? `Within ${radius} m` : `${distanceLabel(dist)} away`;
  const geoBody = elsewhere
    ? (here || !fix
      ? `This support happens in ${elsewhere}, not at ${c.first ?? "the client"}’s home address, so location isn’t checked against a pin. It’s recorded at check-in and check-out.`
      : fix === "denied"
        ? `This support happens in ${elsewhere}. Check-in needs your location, which is recorded with it. Allow location for this app in your phone’s settings.`
        : `This support happens in ${elsewhere}. Check-in needs your location, which is recorded with it, and the phone can’t find it right now. Try again outside or by a window.`)
    : !fenced
    ? "This client has no service-address pin, so location isn’t checked. It’s recorded at check-in and check-out."
    : fix === "denied" ? `Check-in needs your location for ${c.first ?? "the client"}’s service address. Allow location for this app in your phone’s settings.`
    : inside && here ? `Location verified against ${c.first ?? "the client"}’s service address. You can check in now.`
    : `Check-in unlocks when you’re within ${radius} m of ${addrShort}. Location is only recorded at check-in and check-out.`;

  const critical = criticalAlerts(shift.alerts);
  const needsRead = critical.length > 0 && !readAlerts;

  const doCheckIn = () => checkIn.mutate(shift.id, {
    onSuccess: (r) => { if (r.ok) navigate(`/m/shift/${shift.id}/on`, { replace: true }); },
  });

  return (
    <div data-screen-label="Check in" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "auto" }}>
      <BackBar title={`Check in — ${c.name ?? "Client"}`} onBack={() => navigate("/m/today")} />
      <div style={{ position: "relative", height: 280, flex: "0 0 auto", background: "var(--color-neutral-100)", backgroundImage: "linear-gradient(var(--color-neutral-300) 1px, transparent 1px), linear-gradient(90deg, var(--color-neutral-300) 1px, transparent 1px)", backgroundSize: "28px 28px", overflow: "hidden", borderBottom: "2px solid var(--color-divider)" }}>
        {fenced && <div style={{ position: "absolute", left: "50%", top: "50%", width: 150, height: 150, margin: "-75px 0 0 -75px", border: "2px solid var(--color-accent)", background: "color-mix(in oklch, var(--color-accent) 8%, transparent)" }} />}
        <div style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%,-50%)", width: 14, height: 14, background: "var(--color-text)" }} />
        <div style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, 14px)", fontSize: 10, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--color-neutral-700)", whiteSpace: "nowrap" }}>{addrShort}</div>
        {(here || !fenced) && (
          <div style={{ position: "absolute", width: 16, height: 16, left: dot.left, top: dot.top, transition: "left 1.2s ease, top 1.2s ease" }}>
            <span style={{ position: "absolute", inset: 0, background: "var(--color-accent)", animation: "pcPulse 1.6s infinite" }} />
            <span style={{ position: "absolute", inset: 0, background: "var(--color-accent)" }} />
          </div>
        )}
      </div>
      <div style={{ padding: "18px 20px", flex: 1, display: "flex", flexDirection: "column" }}>
        {(shift.alerts?.length ?? 0) > 0 && (
          <div style={{ marginBottom: 16 }}>
            <ShiftAlerts alerts={shift.alerts} first={c.first} />
            {critical.length > 0 && (
              <label style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 10, fontSize: 13, minHeight: 44, cursor: "pointer" }}>
                <input type="checkbox" checked={readAlerts} onChange={(e) => setReadAlerts(e.target.checked)} style={{ width: 22, height: 22, accentColor: "var(--color-accent)" }} />
                I have read the critical {critical.length === 1 ? "alert" : "alerts"} for {c.first ?? "this client"}
              </label>
            )}
          </div>
        )}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
          <div style={{ fontFamily: "var(--font-heading)", fontWeight: 700, fontSize: 18 }}>{geoTitle}</div>
          <span className={`tag ${inside && (here || !needsFix) ? "tag-accent" : "tag-outline"}`}>{geoTag}</span>
        </div>
        <div style={{ fontSize: 13, color: "var(--color-neutral-700)", marginTop: 6, lineHeight: 1.5 }}>{geoBody}</div>
        {/* read the client's risks and controls before going in */}
        <ClientRisksCard shiftId={shift.id} first={c.first} stage="before" />
        <div style={{ marginTop: "auto", paddingTop: 16, paddingBottom: "env(safe-area-inset-bottom)" }}>
          <button className="btn btn-primary btn-block" onClick={doCheckIn}
            disabled={!inside || (needsFix && !here) || needsRead || checkIn.isPending} style={{ minHeight: 52 }}>
            {checkIn.isPending ? "Checking in…" : needsRead ? "Read the critical alerts first" : `Check in — ${t12(shift.start_time)} shift`}
          </button>
        </div>
      </div>
    </div>
  );
}
