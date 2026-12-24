import { orgToday } from "@/lib/org-date";
import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AlertTriangle, Clock, WifiOff, Shield, FileWarning, RefreshCw, Eye } from "lucide-react";
import { format } from "date-fns";
import ComplianceOverrideDialog from "@/components/compliance/ComplianceOverrideDialog";
import { dbUntyped } from "@/integrations/supabase/db";
import { MetricValue } from "@/components/dashboard/MetricValue";
import { formatMetric } from "@/lib/metric-format";

const severityColor: Record<string, string> = {
  low: "bg-info/15 text-info",
  medium: "bg-warning/15 text-warning-emphasis",
  high: "bg-warning/15 text-warning-emphasis",
  critical: "bg-destructive/15 text-destructive",
};

export default function ManagerDashboard() {
  const { tenantId } = useAuth();
  const [workerFilter, setWorkerFilter] = useState("");
  const [clientFilter, setClientFilter] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [overrideShiftId, setOverrideShiftId] = useState<string | null>(null);

  // 1. Non-compliant shifts
  const { data: nonCompliantShifts = [], isError: shiftsError, refetch: refetchShifts } = useQuery({
    queryKey: ["manager-noncompliant", tenantId, workerFilter, clientFilter, dateFilter],
    queryFn: async () => {
      let q = dbUntyped.from("client_shifts")
        .select("id, shift_date, start_time, end_time, status, compliance_status, sync_status, employees(full_name), clients(name)")
        .eq("tenant_id", tenantId)
        .not("compliance_status", "eq", "completed")
        .lt("shift_date", orgToday())
        .order("shift_date", { ascending: false })
        .limit(50);
      if (workerFilter) q = q.ilike("employees.full_name", `%${workerFilter}%`);
      if (clientFilter) q = q.ilike("clients.name", `%${clientFilter}%`);
      if (dateFilter) q = q.eq("shift_date", dateFilter);
      const { data, error } = await q;
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  // 2. SLA breaches
  const { data: slaBreaches = [], isError: slaError } = useQuery({
    queryKey: ["manager-sla", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("client_shifts")
        .select("id, shift_date, start_time, end_time, sla_breach, sla_notes_submitted_at, employees(full_name), clients(name)")
        .eq("tenant_id", tenantId)
        .eq("sla_breach", true)
        .order("shift_date", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  // 3. Failed sync records
  const { data: failedSyncs = [], isError: syncsError } = useQuery({
    queryKey: ["manager-sync-failed", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("client_shifts")
        .select("id, shift_date, sync_status, compliance_status, employees(full_name), clients(name)")
        .eq("tenant_id", tenantId)
        .eq("sync_status", "failed")
        .order("shift_date", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  // 4. System escalations
  const { data: escalations = [], isError: escalationsError, refetch: refetchEscalations } = useQuery({
    queryKey: ["manager-escalations", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("system_escalations")
        .select("*")
        .eq("tenant_id", tenantId)
        .eq("status", "open")
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  // Realtime subscription
  useEffect(() => {
    if (!tenantId) return;
    const channel = supabase
      .channel("manager-dashboard")
      .on("postgres_changes", { event: "*", schema: "public", table: "client_shifts" }, () => { refetchShifts(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "system_escalations" }, () => { refetchEscalations(); })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [tenantId, refetchShifts, refetchEscalations]);

  // A count whose query FAILED is unknown, not 0 — null renders as "—" with a tooltip, and the
  // matching table says so instead of "No SLA breaches".
  const stats = {
    nonCompliant: shiftsError ? null : nonCompliantShifts.length,
    slaBreaches: slaError ? null : slaBreaches.length,
    failedSyncs: syncsError ? null : failedSyncs.length,
    escalations: escalationsError ? null : escalations.length,
  };
  const failedReason = "Not computable — this query failed to load";

  const hasLoadError = shiftsError || slaError || syncsError || escalationsError;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Manager Command Dashboard</h1>
        <p className="text-muted-foreground">Real-time compliance visibility and escalation management</p>
      </div>

      {hasLoadError && (
        <Card className="border-destructive bg-destructive/10">
          <CardContent className="pt-4 pb-3 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />
            <p className="text-sm font-medium text-destructive">Some compliance data failed to load. The counts below may be incomplete — do not treat this dashboard as all clear. Refresh to retry.</p>
          </CardContent>
        </Card>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-4 pb-3">
            <div className="flex items-center gap-2 mb-1"><AlertTriangle className="h-4 w-4 text-destructive" /><span className="text-sm text-muted-foreground">Non-Compliant</span></div>
            <MetricValue as="p" value={stats.nonCompliant} format={(n) => String(n)} reason={failedReason} className="text-2xl font-bold" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3">
            <div className="flex items-center gap-2 mb-1"><Clock className="h-4 w-4 text-warning-emphasis" /><span className="text-sm text-muted-foreground">SLA Breaches</span></div>
            <MetricValue as="p" value={stats.slaBreaches} format={(n) => String(n)} reason={failedReason} className="text-2xl font-bold" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3">
            <div className="flex items-center gap-2 mb-1"><WifiOff className="h-4 w-4 text-muted-foreground" /><span className="text-sm text-muted-foreground">Failed Syncs</span></div>
            <MetricValue as="p" value={stats.failedSyncs} format={(n) => String(n)} reason={failedReason} className="text-2xl font-bold" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3">
            <div className="flex items-center gap-2 mb-1"><Shield className="h-4 w-4 text-primary" /><span className="text-sm text-muted-foreground">Open Escalations</span></div>
            <MetricValue as="p" value={stats.escalations} format={(n) => String(n)} reason={failedReason} className="text-2xl font-bold" />
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3">
        <Input placeholder="Filter by worker…" value={workerFilter} onChange={e => setWorkerFilter(e.target.value)} className="w-[200px]" />
        <Input placeholder="Filter by client…" value={clientFilter} onChange={e => setClientFilter(e.target.value)} className="w-[200px]" />
        <Input type="date" value={dateFilter} onChange={e => setDateFilter(e.target.value)} className="w-[180px]" />
        {(workerFilter || clientFilter || dateFilter) && (
          <Button variant="ghost" size="sm" onClick={() => { setWorkerFilter(""); setClientFilter(""); setDateFilter(""); }}>Clear</Button>
        )}
      </div>

      <Tabs defaultValue="noncompliant">
        <TabsList>
          <TabsTrigger value="noncompliant">Non-Compliant ({formatMetric(stats.nonCompliant)})</TabsTrigger>
          <TabsTrigger value="sla">SLA Breaches ({formatMetric(stats.slaBreaches)})</TabsTrigger>
          <TabsTrigger value="sync">Failed Syncs ({formatMetric(stats.failedSyncs)})</TabsTrigger>
          <TabsTrigger value="escalations">Escalations ({formatMetric(stats.escalations)})</TabsTrigger>
        </TabsList>

        <TabsContent value="noncompliant">
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Worker</TableHead>
                    <TableHead>Client</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Compliance</TableHead>
                    <TableHead>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shiftsError ? (
                    <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-8" title={failedReason}>Non-compliant shifts could not be loaded — not an all-clear.</TableCell></TableRow>
                  ) : nonCompliantShifts.length === 0 ? (
                    <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-8">No non-compliant shifts</TableCell></TableRow>
                  ) : nonCompliantShifts.map((s: any) => (
                    <TableRow key={s.id}>
                      <TableCell className="text-sm">{s.shift_date}</TableCell>
                      <TableCell className="text-sm">{s.employees?.full_name || "—"}</TableCell>
                      <TableCell className="text-sm">{s.clients?.name || "—"}</TableCell>
                      <TableCell><Badge variant="outline" className="text-xs">{s.status}</Badge></TableCell>
                      <TableCell><Badge className={`text-xs ${s.compliance_status === "error" ? "bg-destructive/10 text-destructive" : "bg-warning/10 text-warning-emphasis"}`}>{s.compliance_status || "draft"}</Badge></TableCell>
                      <TableCell>
                        <Button size="sm" variant="outline" onClick={() => setOverrideShiftId(s.id)}>
                          <Shield className="h-3 w-3 mr-1" /> Override
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="sla">
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Worker</TableHead>
                    <TableHead>Client</TableHead>
                    <TableHead>Notes Submitted</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {slaError ? (
                    <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground py-8" title={failedReason}>SLA breaches could not be loaded — not an all-clear.</TableCell></TableRow>
                  ) : slaBreaches.length === 0 ? (
                    <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground py-8">No SLA breaches</TableCell></TableRow>
                  ) : slaBreaches.map((s: any) => (
                    <TableRow key={s.id}>
                      <TableCell className="text-sm">{s.shift_date}</TableCell>
                      <TableCell className="text-sm">{s.employees?.full_name || "—"}</TableCell>
                      <TableCell className="text-sm">{s.clients?.name || "—"}</TableCell>
                      <TableCell className="text-sm">{s.sla_notes_submitted_at ? format(new Date(s.sla_notes_submitted_at), "dd MMM HH:mm") : "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="sync">
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Worker</TableHead>
                    <TableHead>Client</TableHead>
                    <TableHead>Sync Status</TableHead>
                    <TableHead>Compliance</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {syncsError ? (
                    <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground py-8" title={failedReason}>Sync records could not be loaded — not an all-clear.</TableCell></TableRow>
                  ) : failedSyncs.length === 0 ? (
                    <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground py-8">No failed syncs</TableCell></TableRow>
                  ) : failedSyncs.map((s: any) => (
                    <TableRow key={s.id}>
                      <TableCell className="text-sm">{s.shift_date}</TableCell>
                      <TableCell className="text-sm">{s.employees?.full_name || "—"}</TableCell>
                      <TableCell className="text-sm">{s.clients?.name || "—"}</TableCell>
                      <TableCell><Badge className="bg-destructive/10 text-destructive text-xs">{s.sync_status}</Badge></TableCell>
                      <TableCell><Badge variant="outline" className="text-xs">{s.compliance_status || "draft"}</Badge></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="escalations">
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Type</TableHead>
                    <TableHead>Entity</TableHead>
                    <TableHead>Severity</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {escalationsError ? (
                    <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground py-8" title={failedReason}>Escalations could not be loaded — not an all-clear.</TableCell></TableRow>
                  ) : escalations.length === 0 ? (
                    <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground py-8">No open escalations</TableCell></TableRow>
                  ) : escalations.map((e: any) => (
                    <TableRow key={e.id}>
                      <TableCell className="text-sm capitalize">{e.escalation_type.replace(/_/g, " ")}</TableCell>
                      <TableCell className="text-sm">{e.entity_type} / {e.entity_id?.slice(0, 8)}</TableCell>
                      <TableCell><Badge className={`text-xs ${severityColor[e.severity] || ""}`}>{e.severity}</Badge></TableCell>
                      <TableCell className="text-sm">{format(new Date(e.created_at), "dd MMM HH:mm")}</TableCell>
                      <TableCell><Badge variant="outline" className="text-xs">{e.status}</Badge></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {overrideShiftId && (
        <ComplianceOverrideDialog
          open={!!overrideShiftId}
          onOpenChange={(open) => { if (!open) setOverrideShiftId(null); }}
          shiftId={overrideShiftId}
        />
      )}
    </div>
  );
}
