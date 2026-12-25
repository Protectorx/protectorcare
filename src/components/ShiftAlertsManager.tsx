import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle, Clock, MapPin, Shield, Bell, FileWarning, Users } from "lucide-react";
import { format } from "date-fns";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { SickCallCoverDialog } from "@/components/schedule/SickCallDialogs";
import { useOpenSickCalls, type OpenSickCall } from "@/hooks/use-sick-calls";

/** Shift alerts across the whole organisation (not just the week on screen). `onShowShift` jumps the
 *  Schedule to an alert's shift. */
export default function ShiftAlertsManager({ onShowShift, readOnly = false }: {
  onShowShift?: (shiftId: string, shiftDate: string) => void;
  /** Read-only viewers (auditors) see the alerts without the Resolve / Approve actions. */
  readOnly?: boolean;
} = {}) {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState("open");
  const [resolveDialog, setResolveDialog] = useState<{ open: boolean; alertId: string | null }>({ open: false, alertId: null });
  const [resolutionNotes, setResolutionNotes] = useState("");
  // Sick calls waiting for cover: their alert carries the Approve cover action.
  const sickCalls = useOpenSickCalls(readOnly ? null : tenant?.id);
  const sickByShift = useMemo(() => new Map((sickCalls.data ?? []).map((c) => [c.shift_id, c])), [sickCalls.data]);
  const [cover, setCover] = useState<OpenSickCall | null>(null);

  const { data: alerts = [], isLoading, error: loadError } = useQuery({
    queryKey: ["shift_alerts", tenant?.id, tab],
    queryFn: async () => {
      let query = dbUntyped
        .from("shift_alerts")
        .select("*, employees(full_name), clients(name), client_shifts:shift_id(shift_date, start_time)")
        .eq("tenant_id", tenant!.id)
        .order("created_at", { ascending: false })
        .limit(200);

      if (tab === "open") query = query.in("status", ["open", "escalated"]);
      else query = query.eq("status", "resolved");

      const { data, error } = await query;
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenant,
  });

  // Hours recorded more than 30 min over the roster are held at the rostered length until approved.
  const approveOverrun = useMutation({
    mutationFn: async (shiftId: string) => {
      const { error } = await dbRpc("approve_hours_overrun", { _shift_id: shiftId, _hours: null, _notes: null });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["shift_alerts"] });
      toast.success("Extra time approved — pay uses the recorded hours. Billing stays at the rostered hours unless you invoice the extra with the participant’s agreement.");
    },
    onError: (e: Error) => toast.error(
      e.message === "nothing_to_approve" ? "Nothing left to approve on this shift."
        : e.message === "clock_times_undecided" ? "Decide the clock times on this shift's clock alert first."
          : e.message === "not_your_own_hours" ? "Another manager needs to approve your own hours."
            : e.message),
  });

  // A check-in or check-out that reached the server more than 10 minutes from the device's time (for example sent late
  // after being offline) is held: no pay or billing until a manager takes the device's times or the server's.
  const acceptDeviceTimes = useMutation({
    mutationFn: async ({ shiftId, useServer }: { shiftId: string; useServer: boolean }) => {
      const { error } = await dbRpc("accept_device_clock_times", { _shift_id: shiftId, _notes: null, _use_server: useServer });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["shift_alerts"] });
      toast.success(`${v.useServer ? "Server" : "Device"} times accepted. Pay uses them, held at the roster as usual.`);
    },
    onError: (e: Error) => toast.error(
      e.message === "nothing_to_accept" ? "Nothing left to accept on this shift."
        : e.message === "not_your_own_shift" ? "Another manager needs to accept the times on your own shift."
          : e.message === "not_your_own_record" ? "Another manager needs to decide the times on your own attendance."
            : e.message === "attendance_locked" ? "This attendance is locked by an approved pay run or timesheet."
              : e.message === "not_authorised" ? "Only a manager or admin can accept clock times."
                : e.message),
  });

  const resolveMut = useMutation({
    mutationFn: async ({ alertId, notes }: { alertId: string; notes: string }) => {
      const { error } = await dbUntyped
        .from("shift_alerts")
        .update({
          status: "resolved",
          resolved_at: new Date().toISOString(),
          resolved_by: user?.id,
          resolution_notes: notes,
          updated_at: new Date().toISOString(),
        })
        .eq("id", alertId);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["shift_alerts"] });
      toast.success("Alert resolved");
      setResolveDialog({ open: false, alertId: null });
      setResolutionNotes("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const severityIcon = (severity: string) => {
    switch (severity) {
      case "critical": return <AlertTriangle className="h-4 w-4 text-destructive" />;
      case "high": return <AlertTriangle className="h-4 w-4 text-warning-emphasis" />;
      default: return <Bell className="h-4 w-4 text-muted-foreground" />;
    }
  };

  const typeIcon = (type: string) => {
    switch (type) {
      case "geofence_violation": return <MapPin className="h-4 w-4 text-destructive" />;
      case "missed_checkin": return <Clock className="h-4 w-4 text-warning-emphasis" />;
      case "clock_time_differs": return <Clock className="h-4 w-4 text-warning-emphasis" />;
      case "sick_leave":
      case "shift_declined": return <Users className="h-4 w-4 text-info" />;
      case "document_expired": return <FileWarning className="h-4 w-4 text-warning-emphasis" />;
      default: return <Shield className="h-4 w-4" />;
    }
  };

  const openCount = alerts.filter((a: any) => a.status === "open" || a.status === "escalated").length;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Shield className="h-5 w-5" /> Shift Alerts
            {openCount > 0 && <Badge variant="destructive">{openCount}</Badge>}
          </h2>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="open">{tab === "open" && !isLoading && !loadError ? `Open (${alerts.length}${alerts.length >= 200 ? "+" : ""})` : "Open"}</TabsTrigger>
          <TabsTrigger value="resolved">Resolved</TabsTrigger>
        </TabsList>

        <TabsContent value={tab}>
          <Card>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Severity</TableHead>
                  <TableHead>Title</TableHead>
                  <TableHead>Worker</TableHead>
                  <TableHead>Client</TableHead>
                  <TableHead>Time</TableHead>
                  <TableHead>Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {alerts.map((a: any) => (
                  <TableRow key={a.id}>
                    <TableCell>{typeIcon(a.alert_type)}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1">
                        {severityIcon(a.severity)}
                        <span className="text-xs capitalize">{a.severity}</span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <p className="text-sm font-medium">{a.title}</p>
                      {a.description && <p className="text-xs text-muted-foreground truncate max-w-[300px]">{a.description}</p>}
                    </TableCell>
                    <TableCell className="text-sm">{a.employees?.full_name || "—"}</TableCell>
                    <TableCell className="text-sm">{a.clients?.name || "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {format(new Date(a.created_at), "MMM d, HH:mm")}
                      {a.client_shifts?.shift_date && (
                        <div>Shift {format(new Date(`${a.client_shifts.shift_date}T00:00:00`), "EEE d MMM")}</div>
                      )}
                    </TableCell>
                    <TableCell>
                      {!readOnly && a.status !== "resolved" && a.alert_type === "hours_over_roster" && a.shift_id && (
                        <Button size="sm" className="mr-1.5" disabled={approveOverrun.isPending} onClick={() => approveOverrun.mutate(a.shift_id)}>
                          Approve extra hours
                        </Button>
                      )}
                      {!readOnly && a.status !== "resolved" && a.alert_type === "clock_time_differs" && a.shift_id && (
                        <>
                          <Button size="sm" className="mr-1.5" disabled={acceptDeviceTimes.isPending}
                            onClick={() => { if (window.confirm("Pay and bill this shift on the times the worker's device sent? Check the worker was there first.")) acceptDeviceTimes.mutate({ shiftId: a.shift_id, useServer: false }); }}>
                            Use the device's times
                          </Button>
                          <Button size="sm" variant="outline" className="mr-1.5" disabled={acceptDeviceTimes.isPending}
                            onClick={() => { if (window.confirm("Pay and bill this shift on the times the server received?")) acceptDeviceTimes.mutate({ shiftId: a.shift_id, useServer: true }); }}>
                            Use the server's times
                          </Button>
                        </>
                      )}
                      {!readOnly && a.status !== "resolved" && a.shift_id && sickByShift.has(a.shift_id)
                        && (a.alert_type === "sick_leave" || a.alert_type === "shift_declined") && (
                        <Button size="sm" className="mr-1.5" onClick={() => setCover(sickByShift.get(a.shift_id) ?? null)}>
                          {sickByShift.get(a.shift_id)?.status === "offered" ? "Offer to more" : "Approve cover"}
                        </Button>
                      )}
                      {/* A clock alert is settled only by deciding the times above: resolving it would leave the pay held unseen. */}
                      {!readOnly && a.status !== "resolved" && a.alert_type !== "clock_time_differs" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setResolveDialog({ open: true, alertId: a.id })}
                        >
                          <CheckCircle className="h-3.5 w-3.5 mr-1" /> Resolve
                        </Button>
                      )}
                      {onShowShift && a.shift_id && a.client_shifts?.shift_date && (
                        <Button size="sm" variant="link" className="h-auto px-1" onClick={() => onShowShift(a.shift_id, a.client_shifts.shift_date)}>
                          Show on schedule
                        </Button>
                      )}
                      {a.status === "resolved" && (
                        <span className="text-xs text-success">✓ {a.resolution_notes?.slice(0, 30)}</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
                {isLoading && (
                  <TableRow><TableCell colSpan={7} className="py-8 text-center text-muted-foreground">Loading alerts…</TableCell></TableRow>
                )}
                {!isLoading && loadError && (
                  <TableRow><TableCell colSpan={7} role="alert" className="py-8 text-center text-destructive">Couldn't load alerts: {(loadError as Error).message}</TableCell></TableRow>
                )}
                {!isLoading && !loadError && alerts.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center text-muted-foreground py-8">
                      {tab === "open" ? "No open alerts — all clear!" : "No resolved alerts"}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </Card>
        </TabsContent>
      </Tabs>

      {cover && tenant && <SickCallCoverDialog sickCall={cover} tenantId={tenant.id} onClose={() => setCover(null)} />}

      {/* Resolve dialog */}
      <Dialog open={resolveDialog.open} onOpenChange={o => { if (!o) setResolveDialog({ open: false, alertId: null }); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Resolve Alert</DialogTitle>
          </DialogHeader>
          <Textarea
            value={resolutionNotes}
            onChange={e => setResolutionNotes(e.target.value)}
            placeholder="Resolution notes (min 10 characters)..."
            rows={4}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setResolveDialog({ open: false, alertId: null })}>Cancel</Button>
            <Button
              onClick={() => resolveDialog.alertId && resolveMut.mutate({ alertId: resolveDialog.alertId, notes: resolutionNotes })}
              disabled={resolutionNotes.length < 10 || resolveMut.isPending}
            >
              {resolveMut.isPending ? "Resolving..." : "Resolve"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
