import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { Card, CardContent } from "@/components/ui/card";
import { Loader2, Calendar, MapPin } from "lucide-react";
import { format } from "date-fns";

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

export default function Today() {
  const { session } = useWorkerSession();

  const { data: shifts, isLoading } = useQuery({
    queryKey: ["worker-mobile-shifts-today", session?.employee_id],
    queryFn: async (): Promise<ShiftRow[]> => {
      if (!session) return [];
      const { data, error } = await supabase.rpc("worker_mobile_get_today_shifts", {
        _session_token: session.token,
      });
      if (error) throw error;
      return (data ?? []) as ShiftRow[];
    },
    enabled: !!session,
  });

  return (
    <div className="p-4 max-w-md mx-auto w-full">
      <header className="py-4 mb-2">
        <h1 className="text-2xl font-semibold">Today</h1>
        <p className="text-sm text-muted-foreground">{format(new Date(), "EEEE, d MMMM")}</p>
      </header>

      {isLoading && (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      )}

      {!isLoading && shifts && shifts.length === 0 && (
        <Card>
          <CardContent className="py-12 flex flex-col items-center text-center">
            <Calendar className="h-10 w-10 text-muted-foreground mb-3" />
            <p className="font-medium">No shifts today.</p>
            <p className="text-sm text-muted-foreground">Take it easy.</p>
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
                <p className="text-sm border-t border-border pt-2 mt-2">{shift.notes}</p>
              )}

              <div className="pt-2">
                <button
                  disabled
                  className="w-full text-xs text-muted-foreground border border-dashed border-border rounded-lg py-2"
                >
                  Tap to open (Week 2)
                </button>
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
    scheduled: "bg-blue-100 text-blue-700",
    in_progress: "bg-amber-100 text-amber-700",
    completed: "bg-emerald-100 text-emerald-700",
    cancelled: "bg-slate-100 text-slate-600",
  };
  const cls = colors[status] ?? "bg-muted text-muted-foreground";
  return (
    <span className={`text-[10px] uppercase tracking-wide px-2 py-1 rounded-full ${cls}`}>
      {status.replace("_", " ")}
    </span>
  );
}
