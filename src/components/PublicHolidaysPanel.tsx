import { orgToday } from "@/lib/org-date";
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CalendarClock, Plus, Trash2, CalendarDays, CalendarOff, Undo2 } from "lucide-react";
import { toast } from "sonner";
import {
  describeHolidayError,
  fetchEffectiveHolidays,
  jurisdictionFromTimezone,
  type EffectiveHoliday,
  type Jurisdiction,
} from "@/lib/holidays";

const JURISDICTIONS: Jurisdiction[] = ["NATIONAL", "NSW", "VIC", "QLD", "SA", "WA", "TAS", "NT", "ACT"];

interface Override { id: string; jurisdiction: string; holiday_date: string; action: "add" | "remove"; name: string; reason: string | null; }
interface LeaveEvt { start_date: string; end_date: string; type: string | null; employees?: { full_name: string | null } | null; }

const fmt = (d: string) => new Date(d).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", year: "numeric" });

/**
 * Public holiday calendar + team-leave view. Holidays feed the SCHADS public-holiday penalty, SIL
 * and billing day types, and leave-day counting.
 *
 * Who edits what:
 *  - platform_admin: the SHARED calendar (public_holidays) — national and every state. Shared by all
 *    organisations; the load-public-holidays job keeps it current.
 *  - company_admin: THEIR OWN STATE only, and only for THEIR organisation — add an extra day, or mark
 *    a state holiday as not observed. These are tenant-scoped override rows (tenant_public_holidays)
 *    applied only to this organisation's calendar, so one organisation can never change another
 *    organisation's pay or billing. National holidays stay platform-controlled.
 */
export default function PublicHolidaysPanel() {
  const { tenant, hasRole } = useAuth();
  const qc = useQueryClient();
  const isPlatformAdmin = !!hasRole?.("platform_admin");
  const isCompanyAdmin = !!hasRole?.("company_admin");
  const ownJur = jurisdictionFromTimezone((tenant as { timezone?: string } | null)?.timezone);
  const [jur, setJur] = useState<Jurisdiction>(ownJur);
  const [newDate, setNewDate] = useState("");
  const [newName, setNewName] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const todayISO = orgToday();

  const viewingOwnState = jur === ownJur && ownJur !== "NATIONAL";
  // Organisation-level editing (own state only). Platform admins may undo their own organisation's
  // changes here too; their add form writes the shared calendar instead.
  const canEditOrg = (isCompanyAdmin || isPlatformAdmin) && viewingOwnState;
  const canEditShared = isPlatformAdmin;

  const { data: holidays = [], error: holidaysError, isLoading: holidaysLoading } = useQuery({
    queryKey: ["public_holidays", jur, tenant?.id],
    queryFn: (): Promise<EffectiveHoliday[]> => fetchEffectiveHolidays(jur, todayISO),
    enabled: !!tenant,
  });

  const { data: removed = [], error: removedError } = useQuery({
    queryKey: ["tenant_public_holidays", tenant?.id, ownJur],
    queryFn: async (): Promise<Override[]> => {
      const { data, error } = await dbUntyped.from("tenant_public_holidays")
        .select("id, jurisdiction, holiday_date, action, name, reason")
        .eq("tenant_id", tenant!.id).eq("jurisdiction", ownJur).eq("action", "remove")
        .gte("holiday_date", todayISO).order("holiday_date");
      if (error) throw new Error(error.message);
      return (data ?? []) as Override[];
    },
    enabled: !!tenant && viewingOwnState,
  });

  const { data: leaves = [], error: leavesError } = useQuery({
    queryKey: ["upcoming_leave", tenant?.id],
    queryFn: async (): Promise<LeaveEvt[]> => {
      const { data, error } = await dbUntyped.from("leave_requests")
        .select("start_date, end_date, type, employees(full_name)")
        .eq("tenant_id", tenant!.id).eq("status", "approved").gte("end_date", todayISO)
        .order("start_date").limit(50);
      if (error) throw new Error(error.message);
      return (data ?? []) as LeaveEvt[];
    },
    enabled: !!tenant,
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["public_holidays"] });
    qc.invalidateQueries({ queryKey: ["tenant_public_holidays"] });
    qc.invalidateQueries({ queryKey: ["leave_holidays"] });
    qc.invalidateQueries({ queryKey: ["public_holidays_week"] });
  };
  const onFail = (e: unknown) => { const m = describeHolidayError(e); setActionError(m); toast.error(m); };
  const onDone = (msg: string) => { setActionError(null); refresh(); toast.success(msg); };

  // Platform admin: shared calendar.
  const addShared = useMutation({
    mutationFn: async () => {
      if (!newDate || newName.trim().length < 2) throw new Error("Enter a date and a name (at least 2 characters).");
      const { error } = await dbUntyped.from("public_holidays").insert({ jurisdiction: jur, holiday_date: newDate, name: newName.trim() });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { setNewDate(""); setNewName(""); onDone("Holiday added for every organisation"); },
    onError: onFail,
  });
  const delShared = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await dbUntyped.from("public_holidays").delete().eq("id", id).select("id");
      if (error) throw new Error(error.message);
      // RLS turns a refused delete into "0 rows" — never report that as removed.
      if (!data || data.length === 0) throw new Error("The holiday was not removed (not permitted, or already gone).");
    },
    onSuccess: () => onDone("Holiday removed for every organisation"),
    onError: onFail,
  });

  // Company admin: own-state overrides for this organisation only.
  const addOrg = useMutation({
    mutationFn: async () => {
      if (!newDate || newName.trim().length < 2) throw new Error("Enter a date and a name (at least 2 characters).");
      const { error } = await dbRpc<string>("set_tenant_holiday_override", {
        _holiday_date: newDate, _action: "add", _name: newName.trim(), _reason: null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { setNewDate(""); setNewName(""); onDone("Holiday added for your organisation"); },
    onError: onFail,
  });
  const notObserved = useMutation({
    mutationFn: async (h: EffectiveHoliday) => {
      const { error } = await dbRpc<string>("set_tenant_holiday_override", {
        _holiday_date: h.holiday_date, _action: "remove", _name: null, _reason: null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => onDone("Marked as not observed by your organisation"),
    onError: onFail,
  });
  const deleteOverride = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbRpc<null>("delete_tenant_holiday_override", { _id: id });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => onDone("Your organisation's holiday change was undone"),
    onError: onFail,
  });

  const busy = addShared.isPending || delShared.isPending || addOrg.isPending || notObserved.isPending || deleteOverride.isPending;
  const onLeave = useMemo(() => leaves.filter((l) => l.start_date <= todayISO && l.end_date >= todayISO), [leaves, todayISO]);
  const showAddForm = canEditShared || canEditOrg;

  const footer = canEditShared
    ? "Shared calendar: changes apply to every organisation. Add state holidays from the official source."
    : canEditOrg
      ? `You can change ${ownJur} holidays for your organisation only: add a local day, or mark a ${ownJur} holiday as not observed. National holidays are maintained centrally.`
      : isCompanyAdmin && ownJur === "NATIONAL"
        ? "Set your organisation's timezone to your state to manage your state's holidays."
        : isCompanyAdmin
          ? `Switch to ${ownJur} to manage your organisation's state holidays.`
          : "Maintained centrally and by your company admin. If a holiday is missing or wrong, contact them.";

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card>
        <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2">
          <CardTitle className="text-base flex items-center gap-2"><CalendarClock className="h-4 w-4" /> Public holidays</CardTitle>
          <Select value={jur} onValueChange={(v) => { setJur(v as Jurisdiction); setActionError(null); }}>
            <SelectTrigger className="w-[110px] h-8" aria-label="Jurisdiction"><SelectValue /></SelectTrigger>
            <SelectContent>{JURISDICTIONS.map((j) => <SelectItem key={j} value={j}>{j}</SelectItem>)}</SelectContent>
          </Select>
        </CardHeader>
        <CardContent className="space-y-1">
          {actionError && <p role="alert" className="text-sm text-destructive pb-1">{actionError}</p>}
          {holidaysError ? (
            <p role="alert" className="text-sm text-destructive py-4 text-center">{(holidaysError as Error).message}</p>
          ) : holidaysLoading ? (
            <p className="text-sm text-muted-foreground py-4 text-center">Loading holidays…</p>
          ) : holidays.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">No upcoming holidays for {jur}.{showAddForm ? " Add them below." : ""}</p>
          ) : holidays.map((h) => (
            <div key={`${h.origin}-${h.holiday_id}`} className="flex items-center justify-between gap-2 py-1 border-b last:border-0 text-sm">
              <span>
                {h.name}
                <Badge variant="outline" className="ml-1 text-[10px]">{h.jurisdiction}</Badge>
                {h.origin === "organisation" && <Badge variant="secondary" className="ml-1 text-[10px]">Your organisation</Badge>}
              </span>
              <span className="flex items-center gap-1 text-muted-foreground">{fmt(h.holiday_date)}
                {h.origin === "organisation" && canEditOrg && (
                  <Button variant="ghost" size="icon" className="h-6 w-6" disabled={busy} aria-label={`Remove ${h.name} from your organisation`}
                    title="Remove this organisation holiday" onClick={() => deleteOverride.mutate(h.holiday_id)}><Trash2 className="h-3.5 w-3.5" /></Button>
                )}
                {h.origin === "shared" && canEditOrg && !canEditShared && h.jurisdiction === ownJur && (
                  <Button variant="ghost" size="icon" className="h-6 w-6" disabled={busy} aria-label={`Mark ${h.name} as not observed by your organisation`}
                    title="Not observed by your organisation" onClick={() => notObserved.mutate(h)}><CalendarOff className="h-3.5 w-3.5" /></Button>
                )}
                {h.origin === "shared" && canEditShared && h.jurisdiction === jur && (
                  <Button variant="ghost" size="icon" className="h-6 w-6" disabled={busy} aria-label={`Delete ${h.name} for every organisation`}
                    title="Delete for every organisation" onClick={() => delShared.mutate(h.holiday_id)}><Trash2 className="h-3.5 w-3.5" /></Button>
                )}
              </span>
            </div>
          ))}

          {viewingOwnState && (removedError ? (
            <p role="alert" className="text-sm text-destructive pt-2">Couldn't load your organisation's holiday changes: {(removedError as Error).message}</p>
          ) : removed.length > 0 && (
            <div className="pt-2">
              <p className="text-xs font-medium text-muted-foreground">Not observed by your organisation</p>
              {removed.map((r) => (
                <div key={r.id} className="flex items-center justify-between gap-2 py-1 text-sm text-muted-foreground">
                  <span className="line-through">{r.name}</span>
                  <span className="flex items-center gap-1">{fmt(r.holiday_date)}
                    {canEditOrg && (
                      <Button variant="ghost" size="icon" className="h-6 w-6" disabled={busy} aria-label={`Observe ${r.name} again`}
                        title="Observe again" onClick={() => deleteOverride.mutate(r.id)}><Undo2 className="h-3.5 w-3.5" /></Button>
                    )}
                  </span>
                </div>
              ))}
            </div>
          ))}

          {showAddForm && (
            <div className="flex gap-2 pt-2">
              <Input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} className="h-8" aria-label="Holiday date" />
              <Input placeholder={canEditShared ? "Holiday name" : "Organisation holiday name"} value={newName} onChange={(e) => setNewName(e.target.value)} className="h-8" aria-label="Holiday name" />
              <Button size="sm" className="h-8" aria-label={canEditShared ? "Add holiday for every organisation" : "Add holiday for your organisation"}
                onClick={() => (canEditShared ? addShared.mutate() : addOrg.mutate())} disabled={busy}><Plus className="h-4 w-4" /></Button>
            </div>
          )}
          <p className="text-[11px] text-muted-foreground pt-1">{footer}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><CalendarDays className="h-4 w-4" /> Team leave</CardTitle></CardHeader>
        <CardContent className="space-y-1">
          {leavesError ? (
            <p role="alert" className="text-sm text-destructive py-4 text-center">Couldn't load team leave: {(leavesError as Error).message}</p>
          ) : (
            <>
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
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
