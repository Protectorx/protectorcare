import { orgToday } from "@/lib/org-date";
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Plane, Send, ShieldAlert } from "lucide-react";
import { validateRequired, hasErrors, reportFieldErrors, reportSaveError, reportSaveSuccess, fieldA11y, errorId, type FieldErrors } from "@/lib/form-feedback";
import { computeLeaveBalances, computeFdvBalance } from "@/lib/leave-engine";

const TYPE_LABEL: Record<string, string> = {
  annual: "Annual leave", sick: "Sick leave", personal: "Personal / carer's leave",
  unpaid: "Unpaid leave", fdv: "Family & Domestic Violence leave",
};
const STATUS: Record<string, { label: string; variant: "default" | "secondary" | "destructive" }> = {
  pending: { label: "Pending", variant: "secondary" },
  approved: { label: "Approved", variant: "default" },
  rejected: { label: "Rejected", variant: "destructive" },
};
type Leave = { id: string; type: string; status: string; start_date: string; end_date: string; reason: string | null };
const fmt = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const today = () => orgToday();

/** Worker leave: request→approve + balances. FDV (10-day NES) is always shown, for every employee. */
export default function WorkerLeaveTab({ employee, employeeId }: { employee?: any; employeeId?: string }) {
  const qc = useQueryClient();
  const [type, setType] = useState("annual");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});

  const { data: leaves = [], isLoading } = useQuery({
    queryKey: ["my_leave", employeeId],
    queryFn: async (): Promise<Leave[]> => {
      const { data, error } = await dbUntyped.from("leave_requests")
        .select("id, type, status, start_date, end_date, reason")
        .eq("employee_id", employeeId!).order("start_date", { ascending: false });
      if (error) throw error;
      return (data ?? []) as Leave[];
    },
    enabled: !!employeeId,
  });

  const balances = useMemo(
    () => computeLeaveBalances({ hireDate: employee?.hire_date, employmentType: employee?.schads_employment_type }, leaves as any, today()),
    [employee, leaves],
  );
  const fdv = useMemo(() => computeFdvBalance(employee?.hire_date, leaves as any, today()), [employee, leaves]);

  const request = useMutation({
    mutationFn: async () => { const { error } = await dbRpc("request_leave", { _type: type, _start: start, _end: end || start, _reason: reason.trim() || null }); if (error) throw new Error(error.message); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["my_leave", employeeId] }); reportSaveSuccess("Leave", "requested", { description: "Pending approval." }); setStart(""); setEnd(""); setReason(""); setErrors({}); },
    onError: (e) => reportSaveError(e, { entity: "leave request", verb: "send" }),
  });

  const submit = () => {
    const errs = validateRequired({ start, end }, {
      start: { required: true, kind: "date", label: "From" },
      end: { kind: "date", label: "To", notBefore: "start" },
    });
    setErrors(errs);
    if (hasErrors(errs)) { reportFieldErrors(errs); return; }
    request.mutate();
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2"><Plane className="h-4 w-4" /> Leave balances</CardTitle>
          <CardDescription>Based on your start date and approved leave. Balances are indicative.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {balances.map((b) => (
              <div key={b.kind} className="rounded-md border p-3">
                <div className="text-lg font-bold tabular-nums">{b.balanceDays.toFixed(1)}<span className="text-xs font-normal text-muted-foreground"> days</span></div>
                <div className="text-[11px] text-muted-foreground leading-tight mt-0.5">{b.label}</div>
              </div>
            ))}
            <div className="rounded-md border border-primary/30 bg-primary/5 p-3">
              <div className="text-lg font-bold tabular-nums flex items-center gap-1"><ShieldAlert className="h-3.5 w-3.5 text-primary" />{fdv.balanceDays}<span className="text-xs font-normal text-muted-foreground"> / {fdv.entitlementDays} days</span></div>
              <div className="text-[11px] text-muted-foreground leading-tight mt-0.5">Family &amp; Domestic Violence leave (NES)</div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Request leave</CardTitle></CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label className="text-xs">Type</Label>
              <Select value={type} onValueChange={setType}>
                <SelectTrigger className="h-8 w-[200px] text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(TYPE_LABEL).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1"><Label htmlFor="leave-from" className="text-xs">From *</Label><Input type="date" className="h-8 w-[150px] text-sm" value={start} onChange={(e) => { setStart(e.target.value); setErrors({}); }} {...fieldA11y(errors, "start", "leave-from")} />{errors.start && <p id={errorId("leave-from")} className="text-xs text-destructive">{errors.start}</p>}</div>
            <div className="space-y-1"><Label htmlFor="leave-to" className="text-xs">To</Label><Input type="date" className="h-8 w-[150px] text-sm" value={end} min={start} onChange={(e) => { setEnd(e.target.value); setErrors({}); }} {...fieldA11y(errors, "end", "leave-to")} />{errors.end && <p id={errorId("leave-to")} className="text-xs text-destructive">{errors.end}</p>}</div>
            <div className="space-y-1 flex-1 min-w-[160px]"><Label className="text-xs">Reason (optional)</Label><Input className="h-8 text-sm" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
            <Button size="sm" className="h-8" disabled={request.isPending} onClick={submit}>
              {request.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Send className="h-4 w-4 mr-1" />} Request
            </Button>
          </div>
          {type === "fdv" && <p className="text-[11px] text-muted-foreground mt-2">FDV leave is a confidential NES entitlement — a reason is optional and not required.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">My leave</CardTitle></CardHeader>
        <CardContent className="p-0 divide-y">
          {isLoading ? <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : leaves.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">No leave requests yet.</p>
          : leaves.map((l) => {
            const st = STATUS[l.status] ?? STATUS.pending;
            return (
              <div key={l.id} className="flex items-center justify-between gap-3 p-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{TYPE_LABEL[l.type] ?? l.type}</p>
                  <p className="text-[11px] text-muted-foreground">{fmt(l.start_date)}{l.end_date !== l.start_date ? ` – ${fmt(l.end_date)}` : ""}</p>
                </div>
                <Badge variant={st.variant}>{st.label}</Badge>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
