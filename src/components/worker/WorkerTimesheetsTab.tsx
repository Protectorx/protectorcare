import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loader2, ChevronLeft, ChevronRight, Send, Timer } from "lucide-react";
import { reportSaveError, reportSaveSuccess } from "@/lib/form-feedback";
import { useAuth } from "@/contexts/AuthContext";
import { localMidnightMs } from "@/lib/payroll-export";

// Monday (ISO date string) of the week containing `d`.
function mondayOf(d: Date): string {
  const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dow = (x.getUTCDay() + 6) % 7; // 0 = Monday
  x.setUTCDate(x.getUTCDate() - dow);
  return x.toISOString().split("T")[0];
}
const addDays = (iso: string, n: number) => {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().split("T")[0];
};
const fmtDay = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const fmtTime = (ts: string | null) => (ts ? new Date(ts).toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit" }) : "—");

type Attendance = { id: string; client_id: string | null; check_in: string; check_out: string | null; worked_hours: number | null };
type Header = { id: string; status: string; total_hours: number; submitted_at: string | null; reviewed_at: string | null; review_note: string | null;
  counted_from: string | null; counted_to: string | null };

const STATUS: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  draft: { label: "Not submitted", variant: "outline" },
  submitted: { label: "Awaiting approval", variant: "secondary" },
  approved: { label: "Approved", variant: "default" },
  rejected: { label: "Rejected", variant: "destructive" },
};

/** Worker weekly timesheet: the worker's attendance for a week + a submit→approve workflow.
 *  Reads are worker-scoped by RLS; submission goes through the submit_timesheet RPC. */
export default function WorkerTimesheetsTab({ employeeId }: { employeeId?: string }) {
  const qc = useQueryClient();
  const { tenantId } = useAuth();
  const [weekStart, setWeekStart] = useState<string>(() => mondayOf(new Date()));

  // The week runs from local midnight on Monday in the organisation's timezone, as submit_timesheet counts it
  // (a bare date would be read as UTC midnight: Monday 10:00 or 11:00 in eastern Australia).
  const { data: tz, isLoading: tzLoading } = useQuery({
    queryKey: ["tenant_timezone", tenantId],
    enabled: !!tenantId,
    queryFn: async (): Promise<string> => {
      const { data, error } = await dbUntyped.from("tenants").select("timezone").eq("id", tenantId!).maybeSingle();
      if (error) throw error;
      const name = (data as { timezone?: string } | null)?.timezone;
      // An unknown name falls back to Sydney, as tenant_tz() does on the server.
      try { if (name) { new Intl.DateTimeFormat("en-CA", { timeZone: name }); return name; } } catch { /* unknown */ }
      return "Australia/Sydney";
    },
  });

  const { data: header, isLoading: headerLoading } = useQuery({
    queryKey: ["my_timesheet", employeeId, weekStart],
    queryFn: async (): Promise<Header | null> => {
      const { data, error } = await dbUntyped.from("worker_timesheets")
        .select("id, status, total_hours, submitted_at, reviewed_at, review_note, counted_from, counted_to")
        .eq("employee_id", employeeId!).eq("week_start", weekStart).maybeSingle();
      if (error) throw error;
      return (data ?? null) as Header | null;
    },
    enabled: !!employeeId,
  });

  // A submitted week shows the span it was counted over (one submitted before 20261223204100: its UTC week);
  // a week not yet submitted shows local midnight to local midnight.
  const span = useMemo(() => {
    if (!tz || headerLoading) return null;
    if (header) {
      return { from: header.counted_from ?? `${weekStart}T00:00:00Z`, to: header.counted_to ?? `${addDays(weekStart, 7)}T00:00:00Z` };
    }
    return { from: new Date(localMidnightMs(weekStart, tz)).toISOString(), to: new Date(localMidnightMs(addDays(weekStart, 7), tz)).toISOString() };
  }, [tz, headerLoading, header, weekStart]);

  const { data: att = [], isLoading: attLoading } = useQuery({
    queryKey: ["my_week_attendance", employeeId, weekStart, span?.from, span?.to],
    queryFn: async (): Promise<Attendance[]> => {
      const { data, error } = await dbUntyped.from("client_attendance")
        .select("id, client_id, check_in, check_out, worked_hours")
        .eq("employee_id", employeeId!)
        .gte("check_in", span!.from)
        .lt("check_in", span!.to)
        .order("check_in", { ascending: true });
      if (error) throw error;
      return (data ?? []) as Attendance[];
    },
    enabled: !!employeeId && !!span,
  });

  const clientIds = useMemo(() => Array.from(new Set(att.map((a) => a.client_id).filter(Boolean))) as string[], [att]);
  const { data: clientMap = {} } = useQuery({
    queryKey: ["client_names_for_week", clientIds],
    queryFn: async (): Promise<Record<string, string>> => {
      const { data, error } = await dbUntyped.from("clients").select("id, name").in("id", clientIds);
      if (error) throw error;
      return Object.fromEntries((data ?? []).map((c: any) => [c.id, c.name]));
    },
    enabled: clientIds.length > 0,
  });

  const totalHours = useMemo(() => att.reduce((s, a) => s + (Number(a.worked_hours) || 0), 0), [att]);
  const status = header?.status ?? "draft";
  const locked = status === "submitted" || status === "approved";

  const submit = useMutation({
    mutationFn: async () => { const { error } = await dbRpc("submit_timesheet", { _week_start: weekStart }); if (error) throw error; },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["my_timesheet", employeeId, weekStart] });
      reportSaveSuccess("Timesheet", "submitted", { description: "Awaiting your manager's approval." });
    },
    onError: (e) => reportSaveError(e, { entity: "timesheet", verb: "submit" }),
  });

  const st = STATUS[status] ?? STATUS.draft;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <CardTitle className="text-base flex items-center gap-2"><Timer className="h-4 w-4" /> Weekly timesheet</CardTitle>
            <CardDescription>Your recorded hours for the week. Submit when the week is complete; your manager approves.</CardDescription>
          </div>
          <Badge variant={st.variant}>{st.label}</Badge>
        </div>
        <div className="flex items-center gap-2 pt-2">
          <Button variant="outline" size="icon" className="h-7 w-7" onClick={() => setWeekStart((w) => addDays(w, -7))} aria-label="Previous week"><ChevronLeft className="h-4 w-4" /></Button>
          <span className="text-sm font-medium tabular-nums">{fmtDay(weekStart)} – {fmtDay(addDays(weekStart, 6))}</span>
          <Button variant="outline" size="icon" className="h-7 w-7" onClick={() => setWeekStart((w) => addDays(w, 7))} aria-label="Next week"><ChevronRight className="h-4 w-4" /></Button>
          {weekStart !== mondayOf(new Date()) && (
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setWeekStart(mondayOf(new Date()))}>This week</Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {attLoading || tzLoading || headerLoading ? (
          <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : att.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No recorded hours for this week.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Day</TableHead><TableHead>Client</TableHead><TableHead>In</TableHead><TableHead>Out</TableHead><TableHead className="text-right">Hours</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {att.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="whitespace-nowrap">{new Date(a.check_in).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" })}</TableCell>
                    <TableCell className="truncate max-w-[160px]">{a.client_id ? (clientMap[a.client_id] ?? "—") : "—"}</TableCell>
                    <TableCell className="tabular-nums text-muted-foreground">{fmtTime(a.check_in)}</TableCell>
                    <TableCell className="tabular-nums text-muted-foreground">{fmtTime(a.check_out)}</TableCell>
                    <TableCell className="text-right tabular-nums">{a.worked_hours != null ? Number(a.worked_hours).toFixed(2) : "—"}</TableCell>
                  </TableRow>
                ))}
                <TableRow className="font-semibold border-t-2">
                  <TableCell colSpan={4}>Total</TableCell>
                  <TableCell className="text-right tabular-nums">{totalHours.toFixed(2)} h</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        )}

        {status === "rejected" && header?.review_note && (
          <p className="mt-3 text-xs text-destructive">Rejected: {header.review_note}</p>
        )}

        <div className="mt-4 flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            {status === "approved" ? "Approved — locked." : status === "submitted" ? "Submitted — awaiting your manager." : "Review your hours, then submit."}
          </p>
          <Button size="sm" disabled={locked || att.length === 0 || submit.isPending} onClick={() => submit.mutate()}>
            {submit.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Send className="h-4 w-4 mr-1" />}
            {status === "rejected" ? "Resubmit week" : "Submit week"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
