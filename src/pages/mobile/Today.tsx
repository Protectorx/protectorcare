// Worker design → Today: alerts (screening, expiring documents, cancellation pay), today's shifts,
// geofenced check-in and the completion wizard.
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Loader2, Calendar, MapPin, CheckCircle2, AlertTriangle } from "lucide-react";
import { format } from "date-fns";
import { CompletionWizard } from "@/components/mobile/CompletionWizard";
import { useCheckIn, useMobileAlerts } from "@/hooks/use-worker-mobile";

interface ShiftRow {
  id: string;
  shift_date: string;
  start_time: string | null;
  end_time: string | null;
  notes: string | null;
  status: string | null;
  client_id: string | null;
  client_name: string | null;
  client_address: string | null;
}

const money = (n: number | null) => (n == null ? null : n.toLocaleString("en-AU", { style: "currency", currency: "AUD" }));

export default function Today() {
  const { session } = useWorkerSession();
  const [completing, setCompleting] = useState<string | null>(null);
  const checkIn = useCheckIn();
  const alerts = useMobileAlerts();

  const { data: shifts, isLoading } = useQuery({
    queryKey: ["worker-mobile-shifts-today", session?.employee_id],
    queryFn: async (): Promise<ShiftRow[]> => {
      if (!session) return [];
      const { data, error } = await supabase.rpc("worker_mobile_get_today_shifts", { _session_token: session.token });
      if (error) throw error;
      return (data ?? []) as ShiftRow[];
    },
    enabled: !!session,
  });

  const a = alerts.data;
  const expiring = a?.documents ?? [];
  const cancelPay = (a?.cancellations ?? []).filter((c) => c.status === "pending");

  return (
    <div className="p-4 max-w-md mx-auto w-full">
      <header className="py-4 mb-2">
        <h1 className="text-2xl font-semibold">Today</h1>
        <p className="text-sm text-muted-foreground">{format(new Date(), "EEEE, d MMMM")}</p>
      </header>

      {a?.compliance_gap && (
        <div role="alert" className="mb-3 border-2 border-destructive p-3 text-sm">
          <div className="flex items-center gap-1.5 font-bold text-destructive"><AlertTriangle className="h-4 w-4" /> You can’t start shifts</div>
          <p className="mt-1">{a.compliance_gap.replace(/^the worker's /, "your ")}. Contact your coordinator.</p>
        </div>
      )}
      {expiring.length > 0 && (
        <Link to="/m/qualifications" className="mb-3 block border-2 border-border p-3 text-sm">
          <div className="font-bold">{expiring.some((d) => d.days < 0) ? "Documents expired" : "Documents expiring soon"}</div>
          <p className="mt-0.5 text-muted-foreground">
            {expiring.slice(0, 3).map((d) => `${d.name} ${d.days < 0 ? "expired" : `in ${d.days} day${d.days === 1 ? "" : "s"}`}`).join(" · ")} — tap to upload a renewal.
          </p>
        </Link>
      )}
      {cancelPay.length > 0 && (
        <div className="mb-3 border-2 border-border p-3 text-sm">
          <div className="font-bold">Cancellation pay</div>
          {cancelPay.slice(0, 3).map((c) => (
            <p key={`${c.shift_date}-${c.client}`} className="mt-0.5 text-muted-foreground">
              {format(new Date(`${c.shift_date}T00:00:00`), "EEE d MMM")}{c.client ? ` · ${c.client}` : ""}: {c.hours ?? "—"} h
              {c.amount_estimate != null ? ` (about ${money(c.amount_estimate)})` : ""} — you’ll be paid for this short-notice cancellation.
            </p>
          ))}
        </div>
      )}

      {isLoading && (
        <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      )}

      {!isLoading && shifts && shifts.length === 0 && (
        <Card>
          <CardContent className="py-12 flex flex-col items-center text-center">
            <Calendar className="h-10 w-10 text-muted-foreground mb-3" />
            <p className="font-medium">No shifts today.</p>
            <p className="text-sm text-muted-foreground">Check Work for your roster and new offers.</p>
          </CardContent>
        </Card>
      )}

      <div className="space-y-3">
        {shifts?.map((shift) => (
          <Card key={shift.id}>
            <CardContent className="pt-4 space-y-2">
              <div className="flex justify-between items-start gap-3">
                <div>
                  <h2 className="font-semibold">{shift.client_name ?? "Client"}</h2>
                  <p className="text-sm text-muted-foreground">
                    {shift.start_time?.slice(0, 5)} – {shift.end_time?.slice(0, 5)}
                  </p>
                </div>
                <ShiftStatusBadge status={shift.status} />
              </div>

              {shift.client_address && (
                <p className="text-xs text-muted-foreground flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5" />
                  {shift.client_address}
                </p>
              )}

              {shift.notes && (
                <p className="text-sm border-t border-border pt-2 mt-2 whitespace-pre-line">{shift.notes}</p>
              )}

              <div className="pt-2">
                {shift.status === "completed" ? (
                  <div className="flex items-center justify-center gap-1.5 text-sm font-medium text-success py-2">
                    <CheckCircle2 className="h-4 w-4" /> Completed
                  </div>
                ) : shift.status === "in_progress" ? (
                  completing === shift.id ? (
                    <CompletionWizard shiftId={shift.id} clientName={shift.client_name ?? "the client"}
                      onDone={() => setCompleting(null)} onCancel={() => setCompleting(null)} />
                  ) : (
                    <Button className="w-full" onClick={() => setCompleting(shift.id)}>
                      Finish shift
                    </Button>
                  )
                ) : (
                  <Button
                    className="w-full"
                    disabled={checkIn.isPending || !!a?.compliance_gap}
                    onClick={() => checkIn.mutate(shift.id)}
                  >
                    {checkIn.isPending ? "Checking location…" : "Check in"}
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

function ShiftStatusBadge({ status }: { status: string | null }) {
  if (!status) return null;
  const colors: Record<string, string> = {
    scheduled: "bg-info/15 text-info",
    in_progress: "bg-warning/15 text-warning-emphasis",
    completed: "bg-success/15 text-success",
    cancelled: "bg-muted text-muted-foreground",
  };
  const cls = colors[status] ?? "bg-muted text-muted-foreground";
  return (
    <span className={`text-[10px] uppercase tracking-wide px-2 py-1 rounded-full ${cls}`}>
      {status.replace("_", " ")}
    </span>
  );
}
