import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CalendarClock, Plus, Trash2, CalendarDays } from "lucide-react";
import { toast } from "sonner";
import { jurisdictionFromTimezone, type Jurisdiction } from "@/lib/holidays";

const JURISDICTIONS: Jurisdiction[] = ["NATIONAL", "NSW", "VIC", "QLD", "SA", "WA", "TAS", "NT", "ACT"];

interface Holiday { id: string; jurisdiction: string; holiday_date: string; name: string; }
interface LeaveEvt { start_date: string; end_date: string; type: string | null; employees?: { full_name: string | null } | null; }

const fmt = (d: string) => new Date(d).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", year: "numeric" });

/**
 * Public holiday calendar + team-leave view (roadmap #3). Admins add/remove holidays per
 * jurisdiction; these feed the SCHADS public-holiday penalty and leave-day counting. The "on
 * leave" list answers "who's away the week of X". Holidays are jurisdiction-wide reference data.
 */
export default function PublicHolidaysPanel() {
  const { tenant, hasRole } = useAuth();
  const qc = useQueryClient();
  // Public holidays are national reference data shared by every tenant (they drive SCHADS penalty
  // rates and billing everywhere), so only platform admins edit them; the load-public-holidays job
  // keeps them current.
  const canEdit = !!hasRole?.("platform_admin");
  const defaultJur = jurisdictionFromTimezone((tenant as { timezone?: string } | null)?.timezone);
  const [jur, setJur] = useState<Jurisdiction>(defaultJur);
  const [newDate, setNewDate] = useState("");
  const [newName, setNewName] = useState("");
  const todayISO = new Date().toISOString().split("T")[0];

  const { data: holidays = [], error: holidaysError } = useQuery({
    queryKey: ["public_holidays", jur],
    queryFn: async (): Promise<Holiday[]> => {
      const codes = jur === "NATIONAL" ? ["NATIONAL"] : ["NATIONAL", jur];
      const { data, error } = await dbUntyped.from("public_holidays").select("id, jurisdiction, holiday_date, name")
        .in("jurisdiction", codes).gte("holiday_date", todayISO).order("holiday_date");
      if (error) throw error;
      return (data ?? []) as Holiday[];
    },
    enabled: !!tenant,
  });

  const { data: leaves = [] } = useQuery({
    queryKey: ["upcoming_leave", tenant?.id],
    queryFn: async (): Promise<LeaveEvt[]> => {
      const { data, error } = await dbUntyped.from("leave_requests")
        .select("start_date, end_date, type, employees(full_name)")
        .eq("tenant_id", tenant!.id).eq("status", "approved").gte("end_date", todayISO)
        .order("start_date").limit(50);
      if (error) throw error;
      return (data ?? []) as LeaveEvt[];
    },
    enabled: !!tenant,
  });

  const addMut = useMutation({
    mutationFn: async () => {
      if (!newDate || newName.trim().length < 2) throw new Error("Enter a date and name");
      const { error } = await dbUntyped.from("public_holidays").insert({ jurisdiction: jur, holiday_date: newDate, name: newName.trim() });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["public_holidays"] }); setNewDate(""); setNewName(""); toast.success("Holiday added"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const delMut = useMutation({
    mutationFn: async (id: string) => { const { error } = await dbUntyped.from("public_holidays").delete().eq("id", id); if (error) throw new Error(error.message); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["public_holidays"] }); toast.success("Holiday removed"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const onLeave = useMemo(() => leaves.filter((l) => l.start_date <= todayISO && l.end_date >= todayISO), [leaves, todayISO]);

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card>
        <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2">
          <CardTitle className="text-base flex items-center gap-2"><CalendarClock className="h-4 w-4" /> Public holidays</CardTitle>
          <Select value={jur} onValueChange={(v) => setJur(v as Jurisdiction)}>
            <SelectTrigger className="w-[110px] h-8"><SelectValue /></SelectTrigger>
            <SelectContent>{JURISDICTIONS.map((j) => <SelectItem key={j} value={j}>{j}</SelectItem>)}</SelectContent>
          </Select>
        </CardHeader>
        <CardContent className="space-y-1">
          {holidaysError ? (
            <p className="text-sm text-destructive py-4 text-center">Couldn't load public holidays: {(holidaysError as Error).message}</p>
          ) : holidays.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">No upcoming holidays for {jur}. {canEdit ? "Add them below." : ""}</p>
          ) : holidays.map((h) => (
            <div key={h.id} className="flex items-center justify-between gap-2 py-1 border-b last:border-0 text-sm">
              <span>{h.name} <Badge variant="outline" className="ml-1 text-[10px]">{h.jurisdiction}</Badge></span>
              <span className="flex items-center gap-2 text-muted-foreground">{fmt(h.holiday_date)}
                {canEdit && h.jurisdiction === jur && jur !== "NATIONAL" && (
                  <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => delMut.mutate(h.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
                )}
              </span>
            </div>
          ))}
          {canEdit && (
            <div className="flex gap-2 pt-2">
              <Input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} className="h-8" />
              <Input placeholder="Holiday name" value={newName} onChange={(e) => setNewName(e.target.value)} className="h-8" />
              <Button size="sm" className="h-8" onClick={() => addMut.mutate()} disabled={addMut.isPending}><Plus className="h-4 w-4" /></Button>
            </div>
          )}
          <p className="text-[11px] text-muted-foreground pt-1">{canEdit
            ? "Shared by every organisation. Add state holidays (King's Birthday, Labour Day, regional days) from the official source."
            : "Maintained centrally for every organisation. If a holiday is missing or wrong, contact support."}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><CalendarDays className="h-4 w-4" /> Team leave</CardTitle></CardHeader>
        <CardContent className="space-y-1">
          {onLeave.length > 0 && (
            <p className="text-xs mb-1"><span className="font-medium">On leave now:</span> {onLeave.map((l) => l.employees?.full_name).filter(Boolean).join(", ")}</p>
          )}
          {leaves.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">No upcoming approved leave.</p>
          ) : leaves.map((l, i) => (
            <div key={i} className="flex items-center justify-between gap-2 py-1 border-b last:border-0 text-sm">
              <span>{l.employees?.full_name || "—"} <Badge variant="outline" className="ml-1 text-[10px] capitalize">{l.type}</Badge></span>
              <span className="text-muted-foreground text-xs">{fmt(l.start_date)} → {fmt(l.end_date)}</span>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
