// The Schedule's side drawer: every open shift alert in the organisation (Resolve, Approve extra
// hours — from the Shift Alerts tab) and the recent offers sent to workers (from the Vacant Shifts tab).
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { humanise } from "@/lib/display-format";
import ShiftAlertsManager from "@/components/ShiftAlertsManager";

type Offer = {
  id: string; status: string; offered_at: string; shift_id: string;
  client_shifts: { shift_date: string; start_time: string; end_time: string; clients: { name: string } | null } | null;
  employees: { full_name: string } | null;
};
const fmtDate = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const hhmm = (t: string) => t?.slice(0, 5);
const statusVariant: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  pending: "secondary", accepted: "default", declined: "destructive", expired: "outline",
};

function OffersMonitor({ onShowShift }: { onShowShift: (shiftId: string, date: string) => void }) {
  const { tenant } = useAuth();
  const { data: offers = [], isLoading, error } = useQuery({
    queryKey: ["shift-offers-monitor", tenant?.id],
    queryFn: async (): Promise<Offer[]> => {
      const { data, error } = await dbUntyped.from("shift_offers")
        .select("id, status, offered_at, shift_id, client_shifts(shift_date, start_time, end_time, clients(name)), employees(full_name)")
        .order("offered_at", { ascending: false }).limit(60);
      if (error) throw error;
      return (data ?? []) as Offer[];
    },
    enabled: !!tenant,
  });
  if (isLoading) return <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  if (error) return <p role="alert" className="py-6 text-center text-sm text-destructive">Couldn't load offers: {(error as Error).message}</p>;
  if (offers.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">No offers sent yet. Open a shift in the Vacant Shift row and click Broadcast.</p>;
  return (
    <ul className="divide-y">
      {offers.map((o) => (
        <li key={o.id} className="flex items-center justify-between gap-3 py-2.5">
          <button type="button" className="min-w-0 text-left" onClick={() => o.client_shifts && onShowShift(o.shift_id, o.client_shifts.shift_date)}>
            <p className="truncate text-sm font-medium">{o.client_shifts?.clients?.name ?? "Client"} <span className="font-normal text-muted-foreground">→ {o.employees?.full_name ?? "Worker"}</span></p>
            <p className="text-[11px] text-muted-foreground">{o.client_shifts ? `${fmtDate(o.client_shifts.shift_date)} · ${hhmm(o.client_shifts.start_time)}–${hhmm(o.client_shifts.end_time)}` : "—"}</p>
          </button>
          <Badge variant={statusVariant[o.status] ?? "secondary"}>{humanise(o.status)}</Badge>
        </li>
      ))}
    </ul>
  );
}

export function AlertsSheet({ open, tab, onTab, onOpenChange, onShowShift, readOnly }: {
  open: boolean; tab: "alerts" | "offers"; onTab: (t: "alerts" | "offers") => void;
  onOpenChange: (o: boolean) => void; onShowShift: (shiftId: string, date: string) => void; readOnly: boolean;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle>Alerts and offers</SheetTitle>
          <SheetDescription>Every open shift alert in the organisation, and the offers sent to workers for vacant shifts.</SheetDescription>
        </SheetHeader>
        <Tabs value={tab} onValueChange={(v) => onTab(v as "alerts" | "offers")} className="mt-4">
          <TabsList><TabsTrigger value="alerts">Shift alerts</TabsTrigger><TabsTrigger value="offers">Offers</TabsTrigger></TabsList>
          <TabsContent value="alerts"><ShiftAlertsManager onShowShift={onShowShift} readOnly={readOnly} /></TabsContent>
          <TabsContent value="offers"><OffersMonitor onShowShift={onShowShift} /></TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}
