// Worker design → Leave: balances, a calendar range picker, and past requests.
import { useMemo, useState } from "react";
import type { DateRange } from "react-day-picker";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { computeFdvBalance, computeLeaveBalances } from "@/lib/leave-engine";
import { LEAVE_TYPES, isoDay, leaveProblems } from "@/lib/worker-mobile";
import { useMobileLeave, usePaySettings, useRequestLeave } from "@/hooks/use-worker-mobile";

const STATUS: Record<string, string> = { pending: "Waiting for approval", approved: "Approved", rejected: "Not approved" };
const label = (t: string) => LEAVE_TYPES.find(([k]) => k === t)?.[1] ?? t;

export function LeaveSection() {
  const leave = useMobileLeave();
  const pay = usePaySettings();
  const request = useRequestLeave();
  const [type, setType] = useState("annual");
  const [range, setRange] = useState<DateRange | undefined>();
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const rows = useMemo(() => leave.data ?? [], [leave.data]);
  const today = isoDay(new Date());
  const balances = useMemo(
    () => computeLeaveBalances({ hireDate: pay.data?.hire_date, employmentType: pay.data?.employment_type }, rows, today),
    [pay.data, rows, today],
  );
  const fdv = useMemo(() => computeFdvBalance(pay.data?.hire_date, rows, today), [pay.data, rows, today]);
  const problems = leaveProblems({ type, from: range?.from, to: range?.to });

  const submit = () => {
    setTouched(true);
    if (problems.length || !range?.from) return;
    request.mutate(
      { type, start: isoDay(range.from), end: isoDay(range.to ?? range.from), reason },
      { onSuccess: () => { setRange(undefined); setReason(""); setTouched(false); } },
    );
  };

  if (leave.isLoading) return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-2">
        {balances.map((b) => (
          <div key={b.kind} className="border-2 border-border p-2.5">
            <div className="text-[10px] uppercase tracking-[0.08em] text-muted-foreground">{b.label}</div>
            <div className="text-lg font-bold tabular-nums">{b.balanceDays.toFixed(1)} <span className="text-xs font-normal text-muted-foreground">days</span></div>
          </div>
        ))}
        <div className="border-2 border-border p-2.5">
          <div className="text-[10px] uppercase tracking-[0.08em] text-muted-foreground">Family & domestic violence</div>
          <div className="text-lg font-bold tabular-nums">{fdv.balanceDays} <span className="text-xs font-normal text-muted-foreground">of {fdv.entitlementDays} days</span></div>
        </div>
      </div>
      {pay.data?.employment_type?.toLowerCase() === "casual" && (
        <p className="text-xs text-muted-foreground">Casual workers don’t accrue paid annual or personal leave; FDV leave is paid for everyone.</p>
      )}

      <div className="space-y-3 border-2 border-border p-3">
        <div className="text-sm font-bold">Request leave</div>
        <div role="radiogroup" aria-label="Leave type" className="flex flex-wrap gap-1.5">
          {LEAVE_TYPES.map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={type === k} onClick={() => setType(k)}
              className={cn("min-h-10 border-2 px-3 text-xs font-semibold", type === k ? "border-foreground bg-foreground text-background" : "border-border bg-background")}>{l}</button>
          ))}
        </div>
        <Calendar mode="range" selected={range} onSelect={setRange} weekStartsOn={1} className="mx-auto border border-border" />
        <p className="text-sm">{range?.from ? `${format(range.from, "EEE d MMM")}${range.to && isoDay(range.to) !== isoDay(range.from) ? ` – ${format(range.to, "EEE d MMM")}` : ""}` : "Tap a start day, then an end day."}</p>
        <div className="space-y-1.5">
          <Label htmlFor="wm-leave-reason">Note for your manager (optional)</Label>
          <Textarea id="wm-leave-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        {type === "fdv" && <p className="text-xs text-muted-foreground">FDV leave is confidential — your manager is told you’ve requested leave, not which kind, and you don’t have to give a reason.</p>}
        {touched && problems.length > 0 && <ul className="list-disc pl-5 text-xs text-destructive">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        <Button className="w-full" disabled={request.isPending} onClick={submit}>{request.isPending ? "Sending…" : "Request leave"}</Button>
      </div>

      {rows.length > 0 && (
        <div className="divide-y border-2 border-border">
          {rows.map((l) => (
            <div key={l.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
              <div>
                <div className="font-semibold">{label(l.type)}</div>
                <div className="text-xs text-muted-foreground">{format(new Date(`${l.start_date}T00:00:00`), "d MMM")}{l.end_date !== l.start_date ? ` – ${format(new Date(`${l.end_date}T00:00:00`), "d MMM yyyy")}` : ""}</div>
              </div>
              <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">{STATUS[l.status] ?? l.status}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
