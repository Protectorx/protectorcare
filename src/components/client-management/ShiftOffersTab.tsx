import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { Megaphone, Check, X } from "lucide-react";
import { format } from "date-fns";
import { dbUntyped } from "@/integrations/supabase/db";

export default function ShiftOffersTab() {
  const qc = useQueryClient();

  const { data: offers, isLoading } = useQuery({
    queryKey: ["shift-offers"],
    queryFn: async () => {
      const { data } = await dbUntyped.from("shift_offers")
        .select("*, client_shifts(shift_date, start_time, end_time, clients(name)), employees(full_name)")
        .order("offered_at", { ascending: false })
        .limit(50);
      return data || [];
    },
  });

  const respond = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      const { error } = await dbUntyped.from("shift_offers")
        .update({ status, responded_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
      if (status === "accepted") {
        const offer = offers?.find((o: any) => o.id === id);
        if (offer) {
          const { error: shiftError } = await dbUntyped.from("client_shifts")
            .update({ employee_id: offer.offered_to_employee_id, status: "scheduled" })
            .eq("id", offer.shift_id);
          if (shiftError) throw shiftError;
        }
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["shift-offers"] });
      toast.success("Response recorded");
    },
    onError: (e: any) => toast.error(e?.message ?? "Something went wrong"),
  });

  const statusColor: Record<string, string> = {
    pending: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200",
    accepted: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
    declined: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200",
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Megaphone className="h-5 w-5 text-muted-foreground" />
        <h3 className="font-semibold">Vacant Shift Board</h3>
      </div>

      {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : !offers?.length ? (
        <Card><CardContent className="py-6 text-center text-muted-foreground">No shift offers</CardContent></Card>
      ) : (
        <div className="space-y-2">
          {offers.map((o: any) => (
            <Card key={o.id}>
              <CardContent className="py-3 flex items-center justify-between flex-wrap gap-2">
                <div>
                  <p className="text-sm font-medium">
                    {o.client_shifts?.clients?.name || "Unassigned"} — {o.client_shifts?.shift_date}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {o.client_shifts?.start_time?.slice(0, 5)}–{o.client_shifts?.end_time?.slice(0, 5)} · Offered to: {o.employees?.full_name}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge className={statusColor[o.status]}>{o.status}</Badge>
                  {o.status === "pending" && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => respond.mutate({ id: o.id, status: "accepted" })}><Check className="h-3 w-3 mr-1" />Accept</Button>
                      <Button size="sm" variant="ghost" onClick={() => respond.mutate({ id: o.id, status: "declined" })}><X className="h-3 w-3 mr-1" />Decline</Button>
                    </>
                  )}
                  {o.responded_at && <span className="text-xs text-muted-foreground">{format(new Date(o.responded_at), "dd MMM HH:mm")}</span>}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
