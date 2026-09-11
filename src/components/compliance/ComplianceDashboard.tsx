import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Shield, AlertTriangle, CheckCircle2, Clock, XCircle, Pen, FileText } from "lucide-react";

export default function ComplianceDashboard() {
  const { tenantId } = useAuth();

  const { data: stats } = useQuery({
    queryKey: ["compliance_stats", tenantId],
    queryFn: async () => {
      const [shifts, completed, escalations, pending, preShiftVerified, signed] = await Promise.all([
        supabase.from("client_shifts").select("id", { count: "exact", head: true }),
        supabase.from("client_shifts").select("id", { count: "exact", head: true }).eq("compliance_status", "completed"),
        supabase.from("compliance_escalations").select("id", { count: "exact", head: true }).eq("status", "open"),
        supabase.from("client_shifts").select("id", { count: "exact", head: true }).eq("compliance_status", "pending").in("status", ["approved", "scheduled"]),
        supabase.from("client_shifts").select("id", { count: "exact", head: true }).not("pre_shift_completed_at" as any, "is", null),
        supabase.from("shift_compliance_records").select("id", { count: "exact", head: true }).not("worker_signature" as any, "is", null),
      ]);
      for (const res of [shifts, completed, escalations, pending, preShiftVerified, signed]) {
        if (res.error) throw res.error;
      }
      const total = shifts.count || 0;
      const comp = completed.count || 0;
      return {
        total,
        completed: comp,
        complianceRate: total > 0 ? Math.round((comp / total) * 100) : 0,
        openEscalations: escalations.count || 0,
        pendingShifts: pending.count || 0,
        preShiftVerified: preShiftVerified.count || 0,
        signedOff: signed.count || 0,
      };
    },
    enabled: !!tenantId,
  });

  const { data: recentEscalations = [] } = useQuery({
    queryKey: ["recent_escalations", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("compliance_escalations")
        .select("*, employees(full_name), client_shifts(shift_date, clients(name))")
        .order("created_at", { ascending: false })
        .limit(10);
      if (error) throw error; return data ?? [];
    },
    enabled: !!tenantId,
  });

  const { data: overdueShifts = [] } = useQuery({
    queryKey: ["overdue_shifts", tenantId],
    queryFn: async () => {
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      const { data, error } = await supabase
        .from("client_shifts")
        .select("*, employees!inner(full_name, is_active), clients(name)")
        .eq("compliance_status", "pending")
        .eq("employees.is_active", true) // F-021: exclude inactive workers
        .lt("shift_date", yesterday.toISOString().split("T")[0])
        .in("status", ["approved", "scheduled"])
        .order("shift_date", { ascending: false })
        .limit(20);
      if (error) throw error; return data ?? [];
    },
    enabled: !!tenantId,
  });

  // Incident breakdown
  const { data: incidentBreakdown } = useQuery({
    queryKey: ["incident_breakdown", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("shift_compliance_records")
        .select("incident_behavioural, incident_medication, incident_environmental, has_incident")
        .eq("has_incident", true);
      if (error) throw error;
      if (!data) return { behavioural: 0, medication: 0, environmental: 0, other: 0 };
      return {
        behavioural: data.filter((r: any) => r.incident_behavioural).length,
        medication: data.filter((r: any) => r.incident_medication).length,
        environmental: data.filter((r: any) => r.incident_environmental).length,
        other: data.filter((r: any) => !r.incident_behavioural && !r.incident_medication && !r.incident_environmental).length,
      };
    },
    enabled: !!tenantId,
  });

  const cards = [
    {
      label: "Compliance Rate",
      value: `${stats?.complianceRate ?? 0}%`,
      icon: Shield,
      color: (stats?.complianceRate ?? 0) === 100 ? "text-primary" : "text-destructive",
      desc: `${stats?.completed ?? 0} / ${stats?.total ?? 0} shifts compliant`,
    },
    {
      label: "Open Escalations",
      value: stats?.openEscalations ?? 0,
      icon: AlertTriangle,
      color: (stats?.openEscalations ?? 0) > 0 ? "text-destructive" : "text-primary",
      desc: "Require immediate attention",
    },
    {
      label: "Pending Completion",
      value: stats?.pendingShifts ?? 0,
      icon: Clock,
      color: "text-warning-emphasis",
      desc: "Shifts awaiting documentation",
    },
    {
      label: "Pre-Shift Verified",
      value: stats?.preShiftVerified ?? 0,
      icon: CheckCircle2,
      color: "text-primary",
      desc: "Shifts with pre-shift checks completed",
    },
    {
      label: "Digitally Signed",
      value: stats?.signedOff ?? 0,
      icon: Pen,
      color: "text-primary",
      desc: "Compliance records with worker signature",
    },
    {
      label: "Completed Today",
      value: stats?.completed ?? 0,
      icon: FileText,
      color: "text-primary",
      desc: "Fully documented shifts",
    },
  ];

  const severityColor = (s: string) => {
    if (s === "critical") return "destructive";
    if (s === "high") return "destructive";
    if (s === "medium") return "secondary";
    return "outline";
  };

  return (
    <div className="space-y-6">
      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {cards.map(c => (
          <Card key={c.label}>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">{c.label}</CardTitle>
              <c.icon className={`h-5 w-5 ${c.color}`} />
            </CardHeader>
            <CardContent>
              <p className="text-2xl font-bold">{c.value}</p>
              <p className="text-xs text-muted-foreground">{c.desc}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Childcare/Early-Learning compliance cards removed — segment dropped from the product. */}

      {/* Incident Breakdown */}
      {incidentBreakdown && (incidentBreakdown.behavioural + incidentBreakdown.medication + incidentBreakdown.environmental + incidentBreakdown.other) > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-warning-emphasis" />
              Incident Breakdown
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div className="text-center">
                <p className="text-xl font-bold text-destructive">{incidentBreakdown.behavioural}</p>
                <p className="text-xs text-muted-foreground">Behavioural</p>
              </div>
              <div className="text-center">
                <p className="text-xl font-bold text-destructive">{incidentBreakdown.medication}</p>
                <p className="text-xs text-muted-foreground">Medication</p>
              </div>
              <div className="text-center">
                <p className="text-xl font-bold text-destructive">{incidentBreakdown.environmental}</p>
                <p className="text-xs text-muted-foreground">Environmental</p>
              </div>
              <div className="text-center">
                <p className="text-xl font-bold">{incidentBreakdown.other}</p>
                <p className="text-xs text-muted-foreground">Other</p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Overdue Shifts */}
      {overdueShifts.length > 0 && (
        <Card className="border-destructive">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2 text-destructive">
              <XCircle className="h-4 w-4" />
              Overdue — Missing Documentation ({overdueShifts.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Worker</TableHead>
                  <TableHead>Client</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {overdueShifts.map((s: any) => (
                  <TableRow key={s.id}>
                    <TableCell className="font-medium">{s.shift_date}</TableCell>
                    <TableCell>{s.employees?.full_name || "—"}</TableCell>
                    <TableCell>{s.clients?.name || "—"}</TableCell>
                    <TableCell><Badge variant="destructive">Overdue</Badge></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* Recent Escalations */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-warning-emphasis" />
            Recent Escalations
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Worker</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Severity</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Reason</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {recentEscalations.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-6 text-muted-foreground">
                    No escalations — all shifts compliant
                  </TableCell>
                </TableRow>
              ) : recentEscalations.map((e: any) => (
                <TableRow key={e.id}>
                  <TableCell className="text-sm">{new Date(e.created_at).toLocaleDateString()}</TableCell>
                  <TableCell>{e.employees?.full_name || "—"}</TableCell>
                  <TableCell><Badge variant="outline" className="text-[10px]">{e.escalation_type}</Badge></TableCell>
                  <TableCell><Badge variant={severityColor(e.severity)} className="text-[10px]">{e.severity}</Badge></TableCell>
                  <TableCell><Badge variant={e.status === "open" ? "destructive" : "default"} className="text-[10px]">{e.status}</Badge></TableCell>
                  <TableCell className="text-xs text-muted-foreground max-w-[200px] truncate">{e.reason}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
