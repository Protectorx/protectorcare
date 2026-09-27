import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Loader2, Megaphone, Check, X, AlertTriangle, CalendarClock } from "lucide-react";
import { toast } from "sonner";

type Offer = {
  id: string; status: string; note: string | null; expires_at: string | null; offered_at: string;
  client_shifts: { shift_date: string; start_time: string; end_time: string; clients: { name: string } | null } | null;
};
type Unavail = { is_recurring: boolean; day_of_week: number | null; start_date: string | null; end_date: string | null; start_time: string | null; end_time: string | null };

const fmtDate = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const hhmm = (t: string) => t?.slice(0, 5);

/** Worker view of shift offers made to them. Accept/decline runs through respond_shift_offer, which
 *  enforces first-accept-wins and the hard gates (leave / double-booking / compliance) server-side.
 *  A soft warning shows when the shift clashes with the worker's stated unavailability — they may
 *  still pick it up. */
export default function WorkerShiftOffersTab({ employeeId }: { employeeId?: string }) {
  const qc = useQueryClient();

  const { data: offers = [], isLoading } = useQuery({
    queryKey: ["my_shift_offers", employeeId],
    queryFn: async (): Promise<Offer[]> => {
      const { data, error } = await dbUntyped.from("shift_offers")
        .select("id, status, note, expires_at, offered_at, client_shifts(shift_date, start_time, end_time, clients(name))")
        .eq("offered_to_employee_id", employeeId!).eq("status", "pending").order("offered_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as Offer[];
    },
    enabled: !!employeeId,
  });

  const { data: unavail = [] } = useQuery({
    queryKey: ["my_unavailability_for_offers", employeeId],
    queryFn: async (): Promise<Unavail[]> => {
      const { data, error } = await dbUntyped.from("worker_unavailability")
        .select("is_recurring, day_of_week, start_date, end_date, start_time, end_time").eq("employee_id", employeeId!);
      if (error) throw error;
      return (data ?? []) as Unavail[];
    },
    enabled: !!employeeId,
  });

  const clashes = (o: Offer): boolean => {
    const cs = o.client_shifts; if (!cs) return false;
    const dow = new Date(cs.shift_date + "T00:00:00Z").getUTCDay();
    return unavail.some((u) => {
      const dayMatch = u.is_recurring ? u.day_of_week === dow
        : !!u.start_date && cs.shift_date >= u.start_date && cs.shift_date <= (u.end_date || u.start_date);
      if (!dayMatch) return false;
      return !u.start_time || !u.end_time || (cs.start_time < u.end_time && cs.end_time > u.start_time);
    });
  };

  const respond = useMutation({
    mutationFn: async ({ id, accept }: { id: string; accept: boolean }) => {
      const { error } = await dbRpc("respond_shift_offer", { p_offer_id: id, p_accept: accept });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["my_shift_offers", employeeId] });
      qc.invalidateQueries({ queryKey: ["worker_shifts"] });
      toast.success(v.accept ? "Shift accepted — it's now on your roster." : "Offer declined.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2"><Megaphone className="h-4 w-4" /> Shift offers</CardTitle>
          <CardDescription>Open shifts offered to you. The first person to accept gets the shift.</CardDescription>
        </CardHeader>
        <CardContent className="p-0 divide-y">
          {isLoading ? <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : offers.length === 0 ? <div className="py-10 text-center text-sm text-muted-foreground">No shift offers right now.</div>
          : offers.map((o) => {
            const cs = o.client_shifts; const clash = clashes(o);
            return (
              <div key={o.id} className="p-3 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{cs?.clients?.name ?? "Client"}</p>
                    <p className="text-[11px] text-muted-foreground flex items-center gap-1">
                      <CalendarClock className="h-3 w-3" /> {cs ? `${fmtDate(cs.shift_date)} · ${hhmm(cs.start_time)}–${hhmm(cs.end_time)}` : "—"}
                    </p>
                    {o.note && <p className="text-[11px] text-muted-foreground mt-0.5 italic">“{o.note}”</p>}
                    {o.expires_at && <p className="text-[11px] text-muted-foreground">Expires {new Date(o.expires_at).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</p>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button size="sm" variant="ghost" disabled={respond.isPending} onClick={() => respond.mutate({ id: o.id, accept: false })}><X className="h-4 w-4 mr-1" /> Decline</Button>
                    <Button size="sm" disabled={respond.isPending} onClick={() => respond.mutate({ id: o.id, accept: true })}><Check className="h-4 w-4 mr-1" /> Accept</Button>
                  </div>
                </div>
                {clash && (
                  <div className="flex items-center gap-1.5 text-[11px] text-warning-emphasis">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> This clashes with your stated unavailability — you can still accept if you're able to work it.
                  </div>
                )}
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
