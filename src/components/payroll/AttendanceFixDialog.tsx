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

export type AttendanceFixTarget =
  | { kind: "attendance"; source: "care" | "hr"; id: string; label: string }
  | { kind: "sleepover"; id: string; label: string };

/** A datetime-local value ("2026-12-27T17:30") as an ISO time, read in the browser's zone. */
export function localInputToIso(v: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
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
        await recordSleepoverPeriodEnd(target.id, iso!, reason.trim());
        toast.success("Sleepover period end recorded");
      } else {
        const r = await fixAttendanceRecord(target.source, target.id, action, reason.trim(), action === "check_out" ? iso : null, h);
        toast.success(action === "void" ? "Attendance record voided" : `Check-out recorded (${r.workedHours ?? 0} h)`);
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
            <Label htmlFor="fix-time">{target?.kind === "sleepover" ? "The period ended at" : "The worker checked out at"}</Label>
            <Input id="fix-time" type="datetime-local" value={time} onChange={(e) => setTime(e.target.value)} />
          </div>
          {target?.kind === "attendance" && (
            <div className="space-y-1">
              <Label htmlFor="fix-hours">Hours worked (optional: the time from check-in to check-out)</Label>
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
