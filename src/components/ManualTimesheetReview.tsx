// Manual timesheet entries workers add from the phone (Work › Timesheets › New entry). Approving
// creates the attendance record payroll reads; declining tells the worker why.
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Entry = { id: string; employee_id: string; work_date: string; start_time: string; end_time: string; hours: number; client_id: string | null; created_at: string };
const fmt = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });

export function ManualTimesheetReview({ tenantId }: { tenantId: string }) {
  const qc = useQueryClient();
  const [client, setClient] = useState<Record<string, string>>({});
  const [note, setNote] = useState<Record<string, string>>({});

  const { data: entries = [], isLoading } = useQuery({
    queryKey: ["manual_timesheets", tenantId],
    queryFn: async (): Promise<Entry[]> => {
      const { data, error } = await dbUntyped.from("timesheet_manual_entries")
        .select("id, employee_id, work_date, start_time, end_time, hours, client_id, created_at")
        .eq("status", "pending").order("work_date", { ascending: true });
      if (error) throw error;
      return (data ?? []) as Entry[];
    },
  });
  const empIds = useMemo(() => [...new Set(entries.map((e) => e.employee_id))], [entries]);
  const { data: names = {} } = useQuery({
    queryKey: ["manual_timesheet_names", empIds],
    enabled: empIds.length > 0,
    queryFn: async (): Promise<Record<string, string>> => {
      const { data, error } = await dbUntyped.from("employees").select("id, full_name").in("id", empIds);
      if (error) throw error;
      return Object.fromEntries((data ?? []).map((e: { id: string; full_name: string }) => [e.id, e.full_name]));
    },
  });
  const { data: clients = [] } = useQuery({
    queryKey: ["manual_timesheet_clients", tenantId],
    enabled: entries.some((e) => !e.client_id),
    queryFn: async (): Promise<Array<{ id: string; name: string }>> => {
      const { data, error } = await dbUntyped.from("clients").select("id, name").eq("status", "active").order("name").limit(500);
      if (error) throw error;
      return (data ?? []) as Array<{ id: string; name: string }>;
    },
  });
  const clientName = (id: string | null) => clients.find((c) => c.id === id)?.name;

  const review = useMutation({
    mutationFn: async (v: { id: string; approve: boolean }) => {
      const { error } = await dbRpc("review_manual_timesheet", { _entry_id: v.id, _approve: v.approve, _client_id: client[v.id] ?? null, _note: note[v.id] || null });
      if (error) throw new Error(error.message);
    },
    onSuccess: async (_d, v) => {
      qc.invalidateQueries({ queryKey: ["manual_timesheets"] });
      toast.success(v.approve ? "Entry approved — added to the worker’s hours." : "Entry declined.");
      // Q65: an entry inside a pay run that is no longer a draft is approved only when that run has no entry for the
      // worker (else the server refuses it): the run will not pay it, and nothing later will
      const day = entries.find((x) => x.id === v.id)?.work_date;
      if (v.approve && day) {
        const { data: runs } = await dbUntyped.from("payroll_runs").select("run_number, status")
          .neq("status", "draft").lte("period_start", day).gte("period_end", day).limit(3);
        if (runs && runs.length > 0) {
          toast.warning(`This time is inside pay run ${(runs as Array<{ run_number: string; status: string }>).map((r) => `${r.run_number} (${r.status})`).join(", ")}, which has no entry for this worker: pay it outside the app's pay run (an off-cycle payment).`, { duration: 15000 });
        }
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">Manual entries ({entries.length})</CardTitle>
        <CardDescription>Corrections workers added from the app. Approving adds the hours to payroll.</CardDescription>
      </CardHeader>
      <CardContent className="p-0 divide-y">
        {isLoading ? <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        : entries.length === 0 ? <div className="py-8 text-center text-sm text-muted-foreground">No manual entries waiting.</div>
        : entries.map((e) => (
          <div key={e.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium truncate">{names[e.employee_id] ?? "Worker"}</p>
              <p className="text-[11px] text-muted-foreground">{fmt(e.work_date)} · {e.start_time.slice(0, 5)}–{e.end_time.slice(0, 5)} · {Number(e.hours).toFixed(2)} h{e.client_id ? " · linked to that day’s shift" : ""}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!e.client_id && (
                <Select value={client[e.id]} onValueChange={(v) => setClient({ ...client, [e.id]: v })}>
                  <SelectTrigger className="h-8 w-44"><SelectValue placeholder="Client worked for">{clientName(client[e.id] ?? null)}</SelectValue></SelectTrigger>
                  <SelectContent>{clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                </Select>
              )}
              <Input className="h-8 w-40" placeholder="Note (optional)" value={note[e.id] ?? ""} onChange={(ev) => setNote({ ...note, [e.id]: ev.target.value })} />
              <Button size="sm" variant="outline" className="text-destructive" disabled={review.isPending} onClick={() => review.mutate({ id: e.id, approve: false })}><X className="h-4 w-4 mr-1" /> Decline</Button>
              <Button size="sm" disabled={review.isPending || (!e.client_id && !client[e.id])} onClick={() => review.mutate({ id: e.id, approve: true })}><Check className="h-4 w-4 mr-1" /> Approve</Button>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
