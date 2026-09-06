// Live sleepover active-period logging (handoff hard rule 8): the worker taps
// "I'm up" when woken and "Back to sleep" when done. These device-logged
// periods ARE the payable record — pay prices them per loading band on top of
// the sleepover allowance, and an undisturbed night pays the allowance alone.
// Writes go through the offline queue: 3am in a participant's home is exactly
// where signal fails, and a reconstructed time defeats the point.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Moon, Sun } from "lucide-react";
import { toast } from "sonner";
import { dbUntyped } from "@/integrations/supabase/db";
import { enqueueWrite } from "@/lib/offline/sync-queue";
import { processSyncQueue } from "@/lib/offline/sync-engine";

interface Period {
  id: string;
  start_ts: string;
  end_ts: string | null;
}

const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

const durationLabel = (p: Period) => {
  if (!p.end_ts) return "in progress";
  const mins = Math.round((new Date(p.end_ts).getTime() - new Date(p.start_ts).getTime()) / 60000);
  return mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
};

export function SleepoverActiveLog({ tenantId, shiftId, employeeId, userId }: {
  tenantId: string;
  shiftId: string;
  employeeId: string | null;
  userId?: string | null;
}) {
  const qc = useQueryClient();

  const { data: periods = [] } = useQuery({
    queryKey: ["sleepover_periods", shiftId],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("sleepover_periods")
        .select("id, start_ts, end_ts")
        .eq("shift_id", shiftId)
        .order("start_ts", { ascending: true });
      if (error) throw new Error(error.message);
      return (data ?? []) as Period[];
    },
  });

  const open = periods.find((p) => !p.end_ts);

  const start = useMutation({
    mutationFn: async () => {
      const id = crypto.randomUUID();
      await enqueueWrite({
        table: "sleepover_periods",
        action: "insert",
        payload: {
          id, tenant_id: tenantId, shift_id: shiftId, employee_id: employeeId,
          start_ts: new Date().toISOString(), source: "device", created_by: userId ?? null,
        },
        tempId: id, userId: userId ?? undefined, tenantId, shiftId,
      });
      if (navigator.onLine) setTimeout(() => processSyncQueue(), 300);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sleepover_periods", shiftId] });
      toast.success("Active time started — tap again when you're back down");
    },
    onError: (e: Error) => toast.error(`Couldn't start active time: ${e.message}`),
  });

  const stop = useMutation({
    mutationFn: async () => {
      if (!open) return;
      await enqueueWrite({
        table: "sleepover_periods",
        action: "update",
        payload: { id: open.id, end_ts: new Date().toISOString() },
        tempId: crypto.randomUUID(), userId: userId ?? undefined, tenantId, shiftId,
      });
      if (navigator.onLine) setTimeout(() => processSyncQueue(), 300);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sleepover_periods", shiftId] });
      toast.success("Active time ended");
    },
    onError: (e: Error) => toast.error(`Couldn't end active time: ${e.message}`),
  });

  return (
    <Card className="mt-3 border-dashed">
      <CardContent className="py-3 space-y-2">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm">
            <Moon className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium">Sleepover — active time</span>
            {open && <Badge variant="destructive">up since {hhmm(open.start_ts)}</Badge>}
          </div>
          {open ? (
            <Button size="sm" variant="destructive" onClick={() => stop.mutate()} disabled={stop.isPending}>
              <Moon className="h-3.5 w-3.5 mr-1" /> Back to sleep
            </Button>
          ) : (
            <Button size="sm" onClick={() => start.mutate()} disabled={start.isPending}>
              <Sun className="h-3.5 w-3.5 mr-1" /> I'm up
            </Button>
          )}
        </div>
        {periods.length > 0 ? (
          <div className="text-xs text-muted-foreground space-x-3">
            {periods.map((p) => (
              <span key={p.id} className="font-mono">
                {hhmm(p.start_ts)}–{p.end_ts ? hhmm(p.end_ts) : "…"} ({durationLabel(p)})
              </span>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Log every time you're up with the participant — these periods are what gets paid on top
            of the sleepover allowance.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
