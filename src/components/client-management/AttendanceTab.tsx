import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { MapPin, LogIn, LogOut, WifiOff, RotateCcw } from "lucide-react";
import { logAuditAction } from "@/lib/audit-log";
import { enqueueWrite, retryFailedItem } from "@/lib/offline/sync-queue";
import { offlineDb } from "@/lib/offline/db";
import { processSyncQueue } from "@/lib/offline/sync-engine";
import { SyncStatusBadge } from "@/components/OfflineIndicator";
import type { SyncQueueItem } from "@/lib/offline/db";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

export default function AttendanceTab() {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [clientId, setClientId] = useState("");
  const [queuedItems, setQueuedItems] = useState<SyncQueueItem[]>([]);

  // Load queued attendance items
  useEffect(() => {
    const load = async () => {
      const items = await offlineDb.syncQueue
        .where("table").equals("client_attendance")
        .and(item => item.status !== "synced")
        .toArray();
      setQueuedItems(items);
    };
    load();
    const interval = setInterval(load, 5000);
    return () => clearInterval(interval);
  }, []);

  const getQueueStatus = (recordId: string): SyncQueueItem | undefined => {
    return queuedItems.find(q => q.payload?.id === recordId);
  };

  const { data: clients = [] } = useQuery({
    queryKey: ["clients", tenantId],
    queryFn: async () => {
      if (!navigator.onLine) return offlineDb.clients.toArray();
      const { data, error } = await supabase.from("clients").select("id, name").order("name");
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId,
  });

  const { data: employees = [] } = useQuery({
    queryKey: ["employees_active", tenantId],
    queryFn: async () => {
      if (!navigator.onLine) return offlineDb.employees.where("is_active").equals(1).toArray();
      const { data, error } = await supabase.from("employees").select("id, full_name, user_id").eq("is_active", true);
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId,
  });

  const { data: records = [] } = useQuery({
    queryKey: ["client_attendance", tenantId, clientId],
    queryFn: async () => {
      if (!navigator.onLine) {
        let cached = await offlineDb.attendance.toArray();
        if (clientId && clientId !== "all") cached = cached.filter(r => r.client_id === clientId);
        return cached.sort((a, b) => new Date(b.check_in).getTime() - new Date(a.check_in).getTime()).slice(0, 50);
      }
      let q = supabase.from("client_attendance")
        .select("*, employees(full_name)")
        .order("check_in", { ascending: false }).limit(50);
      if (clientId && clientId !== "all") q = q.eq("client_id", clientId);
      const { data, error } = await q;
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId,
  });

  const currentEmployee = employees.find((e: any) => e.user_id === user?.id);

  const getLocation = (): Promise<{ lat: number; lng: number } | null> =>
    new Promise((resolve) => {
      if (!navigator.geolocation) { resolve(null); return; }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => resolve(null),
        { timeout: 10000 }
      );
    });

  const checkIn = useMutation({
    mutationFn: async () => {
      if (!clientId || clientId === "all") throw new Error("Select a client");
      if (!currentEmployee) {
        // Try to link this login to its staff record by email (staff created in HR / CSV invite
        // are never linked otherwise), then explain exactly what is missing.
        const { data: linkedId } = await dbUntyped.rpc("link_my_employee_record");
        if (linkedId) {
          qc.invalidateQueries({ queryKey: ["employees"] });
          throw new Error("Your login is now linked to your staff record — tap Check In again.");
        }
        throw new Error(
          `No staff record is linked to your login (${user?.email ?? "this account"}). Ask an admin to add you in HR → Employees with this email address, then try again.`,
        );
      }
      const loc = await getLocation();
      const tempId = crypto.randomUUID();
      const payload = {
        id: tempId,
        tenant_id: tenantId!,
        client_id: clientId,
        employee_id: currentEmployee.id,
        check_in: new Date().toISOString(),
        check_in_lat: loc?.lat || null,
        check_in_lng: loc?.lng || null,
      };

      await enqueueWrite({ table: "client_attendance", action: "insert", payload, tempId, userId: user?.id, tenantId: tenantId! });
      await offlineDb.attendance.put({ ...payload, employee_name: currentEmployee.full_name } as any);
      if (navigator.onLine) setTimeout(() => processSyncQueue(), 300);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client_attendance"] });
      logAuditAction(tenantId, user?.id, "check_in", "client_attendance", undefined, null, { client_id: clientId, offline: !navigator.onLine });
      toast.success(navigator.onLine ? "Checked in" : "Check-in queued — will sync when connected");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const checkOut = useMutation({
    mutationFn: async (recordId: string) => {
      const loc = await getLocation();
      const record = records.find((r: any) => r.id === recordId);
      const workedHours = record
        ? Math.round((Date.now() - new Date(record.check_in).getTime()) / 3600000 * 100) / 100
        : null;

      const payload = { id: recordId, check_out: new Date().toISOString(), check_out_lat: loc?.lat || null, check_out_lng: loc?.lng || null, worked_hours: workedHours };
      await enqueueWrite({ table: "client_attendance", action: "update", payload, tempId: crypto.randomUUID(), userId: user?.id, tenantId: tenantId! });
      await offlineDb.attendance.update(recordId, payload);
      if (navigator.onLine) setTimeout(() => processSyncQueue(), 300);

      // Also create/update employee attendance record so hours feed into payroll
      if (navigator.onLine && workedHours && workedHours > 0 && tenantId) {
        const employee = employees.find((e: any) => e.id === record?.employee_id);
        if (employee) {
          try {
            await insertMutation("attendances", {
              tenant_id: tenantId,
              employee_id: record!.employee_id,
              check_in: record!.check_in,
              check_out: new Date().toISOString(),
              worked_hours: workedHours,
              notes: `Client attendance: ${clientName(record!.client_id)}`,
            });
          } catch (err) {
            console.error("Failed to sync client attendance to employee attendance:", err);
          }
        }
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client_attendance"] });
      qc.invalidateQueries({ queryKey: ["attendances"] });
      toast.success(navigator.onLine ? "Checked out" : "Check-out queued — will sync when connected");
    },
    onError: (e: any) => toast.error(e?.message ?? "Something went wrong"),
  });

  const handleRetry = async (tempId: string) => {
    await retryFailedItem(tempId);
    processSyncQueue();
  };

  const clientName = (id: string) => clients.find((c: any) => c.id === id)?.name || "Unknown";

  const openRecord = records.find((r: any) => r.employee_id === currentEmployee?.id && !r.check_out);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Select value={clientId} onValueChange={setClientId}>
          <SelectTrigger className="w-[200px]"><SelectValue placeholder="Select client" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Clients</SelectItem>
            {clients.map((c: any) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
          </SelectContent>
        </Select>

        {openRecord ? (
          <Button variant="destructive" onClick={() => checkOut.mutate(openRecord.id)} disabled={checkOut.isPending}>
            <LogOut className="h-4 w-4 mr-1" />Check Out
          </Button>
        ) : (
          <Button onClick={() => checkIn.mutate()} disabled={!clientId || clientId === "all" || checkIn.isPending}>
            <LogIn className="h-4 w-4 mr-1" />Check In
          </Button>
        )}
      </div>

      {openRecord && (
        <Card className="border-primary">
          <CardHeader className="pb-2"><CardTitle className="text-sm text-primary">Currently Checked In</CardTitle></CardHeader>
          <CardContent className="text-sm">
            <p>Client: <strong>{clientName(openRecord.client_id)}</strong></p>
            <p>Since: {new Date(openRecord.check_in).toLocaleString()}</p>
            {openRecord.check_in_lat && (
              <p className="text-muted-foreground flex items-center gap-1">
                <MapPin className="h-3 w-3" />
                {openRecord.check_in_lat.toFixed(4)}, {openRecord.check_in_lng?.toFixed(4)}
                {!navigator.onLine && <Badge variant="secondary" className="text-[10px] ml-1">Captured offline</Badge>}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      <Card><CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Worker</TableHead>
              <TableHead>Client</TableHead>
              <TableHead>Check In</TableHead>
              <TableHead>Check Out</TableHead>
              <TableHead>Hours</TableHead>
              <TableHead>Location</TableHead>
              <TableHead>Sync</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {records.length === 0 ? (
              <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">No attendance records</TableCell></TableRow>
            ) : records.map((r: any) => {
              const qItem = getQueueStatus(r.id);
              return (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">{r.employees?.full_name || r.employee_name || "—"}</TableCell>
                  <TableCell>{clientName(r.client_id)}</TableCell>
                  <TableCell className="text-sm">{new Date(r.check_in).toLocaleString()}</TableCell>
                  <TableCell className="text-sm">{r.check_out ? new Date(r.check_out).toLocaleString() : <Badge variant="secondary">Active</Badge>}</TableCell>
                  <TableCell>{r.worked_hours ? `${r.worked_hours}h` : "—"}</TableCell>
                  <TableCell>
                    {r.check_in_lat ? (
                      <span className="text-xs text-muted-foreground flex items-center gap-1">
                        <MapPin className="h-3 w-3" />{r.check_in_lat.toFixed(2)}, {r.check_in_lng?.toFixed(2)}
                      </span>
                    ) : "—"}
                  </TableCell>
                  <TableCell>
                    {qItem ? (
                      <div className="flex items-center gap-1">
                        <SyncStatusBadge status={
                          qItem.status === "pending" ? "queued"
                          : qItem.status === "syncing" ? "syncing"
                          : qItem.status === "failed" ? "failed"
                          : qItem.status === "conflict" ? "conflict"
                          : "queued"
                        } />
                        {(qItem.status === "failed") && (
                          <Button variant="ghost" size="icon" className="h-5 w-5" onClick={() => handleRetry(qItem.temp_id)}>
                            <RotateCcw className="h-3 w-3" />
                          </Button>
                        )}
                      </div>
                    ) : (
                      <SyncStatusBadge status="synced" />
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent></Card>
    </div>
  );
}
