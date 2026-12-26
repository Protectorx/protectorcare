// A manager records the real check-out time of another worker's open (or hours-less) attendance record, or voids it;
// or records the end of a sleepover active period with none (Q65). The server checks, applies and audits it.
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { fixAttendanceRecord, recordSleepoverPeriodEnd } from "@/lib/payroll-server";
import { getOrgTimeZone } from "@/lib/org-date";

export type AttendanceFixTarget =
  | { kind: "attendance"; source: "care" | "hr"; id: string; label: string }
  | { kind: "sleepover"; id: string; label: string };

/** A datetime-local value ("2026-12-27T17:30") as an ISO time, read as the organisation's wall-clock time (not the
 *  browser's: a manager in another zone types the roster's times). */
export function localInputToIso(v: string, tz: string = getOrgTimeZone()): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v || "");
  if (!m) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  // the zone's offset at an instant: its wall-clock time there, read as UTC, less the instant
  const offset = (t: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-AU", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit",
      day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t;
  };
  let t = wall - offset(wall);
  t = wall - offset(t); // (again, across a daylight-saving change)
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export function AttendanceFixDialog({ target, onClose, onDone }: {
  target: AttendanceFixTarget | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [time, setTime] = useState("");
  const [hours, setHours] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const reset = () => { setTime(""); setHours(""); setReason(""); };

  const run = async (action: "check_out" | "void") => {
    if (!target) return;
    const iso = localInputToIso(time);
    if (action === "check_out" && !iso) { toast.error("Enter the real time"); return; }
    if (reason.trim().length < 5) { toast.error("Say why (at least 5 characters)"); return; }
    const h = hours.trim() === "" ? null : Number(hours);
    if (h !== null && !(h > 0)) { toast.error("Hours must be more than 0"); return; }
    setBusy(true);
    try {
      if (target.kind === "sleepover") {
        const r = await recordSleepoverPeriodEnd(target.id, iso!, reason.trim());
        // (an end after the shift is recorded at the shift's end, Q65B)
        toast.success(r.endTs && iso && new Date(r.endTs).getTime() !== new Date(iso).getTime()
          ? `Sleepover period end recorded at the shift's end (${new Date(r.endTs).toLocaleString("en-AU", { timeZone: getOrgTimeZone() })})`
          : "Sleepover period end recorded");
        if (r.inClosedRun) {
          toast.warning(`This night is inside pay run ${r.inClosedRun}, which has already worked out its pay: correct that run's entry for the worker (Payroll, Correct).`, { duration: 15000 });
        }
      } else {
        const r = await fixAttendanceRecord(target.source, target.id, action, reason.trim(), action === "check_out" ? iso : null, h);
        toast.success(action === "void" ? "Attendance record voided" : `Check-out recorded (${r.workedHours ?? 0} h)`);
        if (r.inClosedRun) {
          toast.warning(`This time is inside pay run ${r.inClosedRun}, which has already worked out its pay: correct that run's entry for the worker (Payroll, Correct).`, { duration: 15000 });
        }
      }
      reset();
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!target} onOpenChange={(o) => { if (!o) { reset(); onClose(); } }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{target?.kind === "sleepover" ? "Record the period's end" : "Record the real check-out"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{target?.label}</p>
          <div className="space-y-1">
            <Label htmlFor="fix-time">{target?.kind === "sleepover" ? "The period ended at" : "The worker checked out at"} ({getOrgTimeZone()} time)</Label>
            <Input id="fix-time" type="datetime-local" value={time} onChange={(e) => setTime(e.target.value)} />
          </div>
          {target?.kind === "attendance" && (
            <div className="space-y-1">
              <Label htmlFor="fix-hours">Hours worked (optional: the time from check-in to check-out; needed past 16 hours)</Label>
              <Input id="fix-hours" type="number" min="0" step="0.25" value={hours} onChange={(e) => setHours(e.target.value)} />
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="fix-reason">Why (kept in the audit log)</Label>
            <Input id="fix-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Forgot to check out; confirmed with the worker" />
          </div>
          <div className="flex gap-2">
            <Button className="flex-1" disabled={busy} onClick={() => run("check_out")}>
              {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {target?.kind === "sleepover" ? "Record the end" : "Record the check-out"}
            </Button>
            {target?.kind === "attendance" && (
              <Button variant="outline" disabled={busy} onClick={() => run("void")}>Void (entered by mistake)</Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
