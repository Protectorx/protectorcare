// Work › Roster → "Can't make it": the worker tells the office they can't work a rostered shift (sick, or
// declining it). The shift comes off their roster straight away; a manager approves who it is offered to next.
import { useState } from "react";
import { useReportAbsence } from "@/hooks/use-worker-work";
import { workerMobileError } from "@/lib/worker-mobile";

export function CannotAttendForm({ shiftId, label, onDone }: { shiftId: string; label: string; onDone: () => void }) {
  const [kind, setKind] = useState<"sick" | "declined" | "">("");
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const report = useReportAbsence();

  return (
    <form className="card" style={{ padding: 14, marginTop: 8, display: "flex", flexDirection: "column", gap: 10 }}
      onSubmit={(e) => {
        e.preventDefault(); setErr(null);
        if (!kind) { setErr("Choose why you can't work the shift."); return; }
        report.mutate({ shiftId, kind, reason }, { onSuccess: onDone, onError: (x) => setErr(workerMobileError(x)) });
      }}>
      <div className="card-kicker">Can't make it · {label}</div>
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 6 }}>
        <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Why?</legend>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, minHeight: 36 }}>
          <input type="radio" name={`ca-${shiftId}`} value="sick" checked={kind === "sick"} disabled={report.isPending} onChange={() => setKind("sick")} />
          I'm sick
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, minHeight: 36 }}>
          <input type="radio" name={`ca-${shiftId}`} value="declined" checked={kind === "declined"} disabled={report.isPending} onChange={() => setKind("declined")} />
          I can't work this shift
        </label>
      </fieldset>
      <div className="field">
        <label htmlFor={`ca-note-${shiftId}`}>Note for the office (optional)</label>
        <input id={`ca-note-${shiftId}`} className="input" value={reason} maxLength={1000} disabled={report.isPending} onChange={(e) => setReason(e.target.value)} />
      </div>
      {err && <div role="alert" style={{ fontSize: 13, color: "var(--color-accent-700)", fontWeight: 600 }}>{err}</div>}
      <div style={{ display: "flex", gap: 8 }}>
        <button type="submit" className="btn btn-primary" disabled={!kind || report.isPending} style={{ flex: 1, minHeight: 44 }}>{report.isPending ? "Sending…" : "Tell the office"}</button>
        <button type="button" className="btn btn-ghost" disabled={report.isPending} onClick={onDone} style={{ minHeight: 44 }}>Cancel</button>
      </div>
      <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>
        The shift comes off your roster and the office offers it to someone else. If you're sick, also request personal leave under Leave.
      </div>
    </form>
  );
}
