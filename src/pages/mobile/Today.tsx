import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, Calendar, MapPin, CheckCircle2 } from "lucide-react";
import { format } from "date-fns";
import { toast } from "sonner";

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

// Best-effort geolocation — never blocks clocking if permission is denied/unavailable.
function getPosition(): Promise<{ lat: number | null; lng: number | null }> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) return resolve({ lat: null, lng: null });
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve({ lat: null, lng: null }),
      { timeout: 8000, enableHighAccuracy: true },
    );
  });
}

export default function Today() {
  const { session } = useWorkerSession();
  const qc = useQueryClient();
  const [completing, setCompleting] = useState<string | null>(null);
  const [note, setNote] = useState("");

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

  const clockIn = useMutation({
    mutationFn: async (shiftId: string) => {
      const pos = await getPosition();
      // Cast: worker_mobile_clock_in post-dates the generated Supabase types.
      const { error } = await (supabase.rpc as unknown as (
        fn: string, args: Record<string, unknown>,
      ) => Promise<{ error: unknown }>)("worker_mobile_clock_in", {
        _session_token: session!.token, _shift_id: shiftId, _lat: pos.lat, _lng: pos.lng,
      });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Clocked in"); qc.invalidateQueries({ queryKey: ["worker-mobile-shifts-today"] }); },
    onError: () => toast.error("Couldn't clock in — try again."),
  });

  const clockOut = useMutation({
    mutationFn: async ({ shiftId, notes }: { shiftId: string; notes: string }) => {
      const pos = await getPosition();
      // Cast: worker_mobile_clock_out post-dates the generated Supabase types.
      const { error } = await (supabase.rpc as unknown as (
        fn: string, args: Record<string, unknown>,
      ) => Promise<{ error: unknown }>)("worker_mobile_clock_out", {
        _session_token: session!.token, _shift_id: shiftId, _lat: pos.lat, _lng: pos.lng, _notes: notes,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Shift completed");
      setCompleting(null); setNote("");
      qc.invalidateQueries({ queryKey: ["worker-mobile-shifts-today"] });
    },
    onError: () => toast.error("Couldn't complete the shift — try again."),
  });

  return (
    <div className="p-4 max-w-md mx-auto w-full">
      <header className="py-4 mb-2">
        <h1 className="text-2xl font-semibold">Today</h1>
        <p className="text-sm text-muted-foreground">{format(new Date(), "EEEE, d MMMM")}</p>
      </header>

      {isLoading && (
        <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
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
                {shift.status === "completed" ? (
                  <div className="flex items-center justify-center gap-1.5 text-sm font-medium text-emerald-700 py-2">
                    <CheckCircle2 className="h-4 w-4" /> Completed
                  </div>
                ) : shift.status === "in_progress" ? (
                  completing === shift.id ? (
                    <div className="space-y-2">
                      <Textarea
                        placeholder="Service note — what support did you provide?"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        rows={3}
                      />
                      <div className="flex gap-2">
                        <Button variant="outline" className="flex-1" onClick={() => { setCompleting(null); setNote(""); }}>
                          Cancel
                        </Button>
                        <Button
                          className="flex-1"
                          disabled={clockOut.isPending || note.trim().length < 5}
                          onClick={() => clockOut.mutate({ shiftId: shift.id, notes: note })}
                        >
                          {clockOut.isPending ? "Saving…" : "Complete shift"}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button className="w-full" onClick={() => { setCompleting(shift.id); setNote(""); }}>
                      Clock out &amp; complete
                    </Button>
                  )
                ) : (
                  <Button
                    className="w-full"
                    disabled={clockIn.isPending}
                    onClick={() => clockIn.mutate(shift.id)}
                  >
                    {clockIn.isPending ? "Clocking in…" : "Clock in"}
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
