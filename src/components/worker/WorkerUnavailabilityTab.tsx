import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, CalendarOff, Plus, Trash2, RefreshCw } from "lucide-react";
import { validateRequired, hasErrors, reportFieldErrors, reportSaveError, reportSaveSuccess, fieldA11y, errorId, type FieldErrors } from "@/lib/form-feedback";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type Row = {
  id: string; is_recurring: boolean; day_of_week: number | null;
  start_date: string | null; end_date: string | null; start_time: string | null; end_time: string | null; reason: string | null;
};

const fmtRow = (r: Row) => {
  const when = r.is_recurring
    ? `Every ${DAYS[r.day_of_week ?? 0]}`
    : r.start_date === (r.end_date ?? r.start_date)
      ? new Date((r.start_date ?? "") + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
      : `${new Date((r.start_date ?? "") + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" })} – ${new Date((r.end_date ?? "") + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" })}`;
  const time = r.start_time && r.end_time ? `${r.start_time.slice(0, 5)}–${r.end_time.slice(0, 5)}` : "All day";
  return `${when} · ${time}`;
};

/** Worker-managed unavailability (recurring day-of-week or one-off date range). Visible to rostering,
 *  which excludes an unavailable worker from shift suggestions for that slot. */
export default function WorkerUnavailabilityTab({ employeeId, tenantId }: { employeeId?: string; tenantId?: string | null }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<"recurring" | "oneoff">("recurring");
  const [dayOfWeek, setDayOfWeek] = useState("1");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [allDay, setAllDay] = useState(true);
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["my_unavailability", employeeId],
    queryFn: async (): Promise<Row[]> => {
      const { data, error } = await dbUntyped.from("worker_unavailability")
        .select("id, is_recurring, day_of_week, start_date, end_date, start_time, end_time, reason")
        .eq("employee_id", employeeId!).order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as Row[];
    },
    enabled: !!employeeId,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: ["my_unavailability", employeeId] });

  const add = useMutation({
    mutationFn: async () => {
      const { error } = await dbUntyped.from("worker_unavailability").insert({
        tenant_id: tenantId, employee_id: employeeId,
        is_recurring: kind === "recurring",
        day_of_week: kind === "recurring" ? Number(dayOfWeek) : null,
        start_date: kind === "oneoff" ? startDate : null,
        end_date: kind === "oneoff" ? (endDate || startDate) : null,
        start_time: allDay ? null : (startTime || null),
        end_time: allDay ? null : (endTime || null),
        reason: reason.trim() || null,
      });
      if (error) throw error;
    },
    onSuccess: () => { invalidate(); reportSaveSuccess("Unavailability", "added"); setReason(""); setStartDate(""); setEndDate(""); setErrors({}); },
    onError: (e) => reportSaveError(e, { entity: "unavailability", verb: "add" }),
  });

  const remove = useMutation({
    mutationFn: async (id: string) => { const { error } = await dbUntyped.from("worker_unavailability").delete().eq("id", id); if (error) throw error; },
    onSuccess: () => { invalidate(); reportSaveSuccess("Unavailability", "removed"); },
    onError: (e) => reportSaveError(e, { entity: "unavailability", verb: "remove" }),
  });

  const submitAdd = () => {
    const errs = validateRequired({ startDate, endDate, startTime, endTime }, {
      startDate: kind === "oneoff" ? { required: true, kind: "date", label: "From" } : undefined,
      endDate: kind === "oneoff" ? { kind: "date", label: "To", notBefore: "startDate" } : undefined,
      startTime: allDay ? undefined : { required: true, kind: "time", label: "From time" },
      endTime: allDay ? undefined : {
        required: true, kind: "time", label: "To time",
        validate: (v, all) => (all.startTime && String(v) <= String(all.startTime) ? "To time must be after from time" : null),
      },
    });
    setErrors(errs);
    if (hasErrors(errs)) { reportFieldErrors(errs); return; }
    add.mutate();
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2"><CalendarOff className="h-4 w-4" /> My unavailability</CardTitle>
        <CardDescription>Tell your coordinator when you can't work. They won't be offered shifts that clash.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="rounded-md border p-3 space-y-3 bg-muted/30">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label className="text-xs">Type</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as any)}>
                <SelectTrigger className="h-8 w-[130px] text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="recurring"><span className="flex items-center gap-1.5"><RefreshCw className="h-3 w-3" /> Recurring</span></SelectItem>
                  <SelectItem value="oneoff">One-off</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {kind === "recurring" ? (
              <div className="space-y-1">
                <Label className="text-xs">Day</Label>
                <Select value={dayOfWeek} onValueChange={setDayOfWeek}>
                  <SelectTrigger className="h-8 w-[140px] text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>{DAYS.map((d, i) => <SelectItem key={i} value={String(i)}>{d}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            ) : (
              <>
                <div className="space-y-1"><Label htmlFor="unavail-from" className="text-xs">From *</Label><Input type="date" className="h-8 w-[150px] text-sm" value={startDate} onChange={(e) => { setStartDate(e.target.value); setErrors({}); }} {...fieldA11y(errors, "startDate", "unavail-from")} />{errors.startDate && <p id={errorId("unavail-from")} className="text-xs text-destructive">{errors.startDate}</p>}</div>
                <div className="space-y-1"><Label htmlFor="unavail-to" className="text-xs">To (optional)</Label><Input type="date" className="h-8 w-[150px] text-sm" value={endDate} min={startDate} onChange={(e) => { setEndDate(e.target.value); setErrors({}); }} {...fieldA11y(errors, "endDate", "unavail-to")} />{errors.endDate && <p id={errorId("unavail-to")} className="text-xs text-destructive">{errors.endDate}</p>}</div>
              </>
            )}
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex items-center gap-2 text-sm cursor-pointer"><input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} /> All day</label>
            {!allDay && (
              <>
                <div className="space-y-1"><Label htmlFor="unavail-from-time" className="text-xs">From *</Label><Input type="time" className="h-8 w-[120px] text-sm" value={startTime} onChange={(e) => { setStartTime(e.target.value); setErrors({}); }} {...fieldA11y(errors, "startTime", "unavail-from-time")} />{errors.startTime && <p id={errorId("unavail-from-time")} className="text-xs text-destructive">{errors.startTime}</p>}</div>
                <div className="space-y-1"><Label htmlFor="unavail-to-time" className="text-xs">To *</Label><Input type="time" className="h-8 w-[120px] text-sm" value={endTime} onChange={(e) => { setEndTime(e.target.value); setErrors({}); }} {...fieldA11y(errors, "endTime", "unavail-to-time")} />{errors.endTime && <p id={errorId("unavail-to-time")} className="text-xs text-destructive">{errors.endTime}</p>}</div>
              </>
            )}
            <div className="space-y-1 flex-1 min-w-[160px]"><Label className="text-xs">Reason (optional)</Label><Input className="h-8 text-sm" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. study, second job" /></div>
            <Button size="sm" className="h-8" disabled={add.isPending} onClick={submitAdd}>
              {add.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Plus className="h-4 w-4 mr-1" />} Add
            </Button>
          </div>
        </div>

        {isLoading ? (
          <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No unavailability set — you're available for rostering.</p>
        ) : (
          <div className="divide-y">
            {rows.map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium flex items-center gap-2">
                    {r.is_recurring && <Badge variant="secondary" className="text-[10px]">recurring</Badge>}
                    {fmtRow(r)}
                  </p>
                  {r.reason && <p className="text-[11px] text-muted-foreground truncate">{r.reason}</p>}
                </div>
                <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-destructive shrink-0" disabled={remove.isPending} onClick={() => remove.mutate(r.id)} aria-label="Remove">
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
