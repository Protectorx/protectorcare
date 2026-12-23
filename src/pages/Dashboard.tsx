import { Shield, Users, Clock, AlertTriangle, CalendarDays, TrendingUp, Loader2, BarChart3, FileText, ArrowUpRight, DollarSign, ShieldAlert, Zap, Bot, Receipt, ShieldCheck } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { KpiCard } from "@/components/KpiCard";
import { MetricKpiCard, MetricValue } from "@/components/dashboard/MetricValue";
import { safePercent, formatPercent, isComputable, NOT_COMPUTABLE_CLASS, NOT_COMPUTABLE_TITLE } from "@/lib/metric-format";
import { EmptyState } from "@/components/EmptyState";
import { TimeSavedCard } from "@/components/TimeSavedCard";
import { RiskPreventedCard } from "@/components/RiskPreventedCard";
import { ExpiringQualificationsCard } from "@/components/dashboard/ExpiringQualificationsCard";
import { ClaimDeadlinesCard } from "@/components/dashboard/ClaimDeadlinesCard";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Link, useNavigate } from "react-router-dom";
import { DEMO_SHOWCASE, DEMO_AUTOMATION_LOG, DEMO_AGENTS, isDemo as isDemoMode } from "@/lib/demo-data";
import { formatSegment } from "@/lib/display-format";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell,
} from "recharts";
import { dbUntyped } from "@/integrations/supabase/db";

const fmt = (v: number) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 }).format(v);

function BudgetComplianceWidgets({ tenantId, isDemo }: { tenantId?: string; isDemo: boolean }) {
  // Budget utilization — care plans with spent vs total
  const { data: budgetData = [] } = useQuery({
    queryKey: ["dashboard_budget_util", tenantId],
    queryFn: async () => {
      const { data: plans, error } = await supabase
        .from("care_plans")
        .select("id, total_budget, client_id, plan_type, status, segment")
        .eq("tenant_id", tenantId!)
        .eq("status", "active");
      if (error) throw error;
      const planList = plans || [];
      if (planList.length === 0) return [];
      // Real utilisation: sum spent_amount from the plan's funding buckets (the budget-consumption
      // ledger), not a hardcoded 0.
      const { data: buckets, error: bErr } = await supabase
        .from("funding_buckets")
        .select("care_plan_id, spent_amount")
        .eq("tenant_id", tenantId!)
        .eq("is_active", true)
        .in("care_plan_id", planList.map((p: any) => p.id));
      if (bErr) throw bErr;
      const spentByPlan = new Map<string, number>();
      for (const b of (buckets || []) as any[]) {
        spentByPlan.set(b.care_plan_id, (spentByPlan.get(b.care_plan_id) || 0) + Number(b.spent_amount || 0));
      }
      return planList.map((cp: any) => ({
        id: cp.id,
        segment: cp.segment || cp.plan_type,
        totalBudget: cp.total_budget || 0,
        spent: spentByPlan.get(cp.id) || 0,
      }));
    },
    enabled: !!tenantId && !isDemo,
    staleTime: 60_000,
  });

  // Compliance risk — expired certs + unreviewed incidents
  // No `= 0` default: an unloaded / failed count is unknown, not zero (renders "—").
  const { data: expiredCerts } = useQuery({
    queryKey: ["dashboard_expired_certs", tenantId],
    queryFn: async () => {
      const today = new Date().toISOString().split("T")[0];
      const { count, error } = await supabase
        .from("carer_skills")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId!)
        .lt("expiry_date", today);
      if (error) throw error;
      return count || 0;
    },
    enabled: !!tenantId && !isDemo,
    staleTime: 60_000,
  });

  const { data: unreviewedIncidents } = useQuery({
    queryKey: ["dashboard_unreviewed_incidents", tenantId],
    queryFn: async () => {
      const { count, error } = await dbUntyped
        .from("incidents")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId!)
        .eq("requires_review", true)
        .is("reviewed_at", null);
      if (error) throw error;
      return count || 0;
    },
    enabled: !!tenantId && !isDemo,
    staleTime: 60_000,
  });

  const demoExpiredCerts = 3;
  const demoUnreviewed = 2;
  const demoBudgets = [
    { id: "1", segment: "NDIS", totalBudget: 45000, spent: 38200 },
    { id: "2", segment: "HCP", totalBudget: 22000, spent: 12500 },
    { id: "3", segment: "NDIS", totalBudget: 60000, spent: 58500 },
  ];

  const displayBudgets = isDemo ? demoBudgets : budgetData;
  const displayExpiredCerts: number | undefined = isDemo ? demoExpiredCerts : expiredCerts;
  const displayUnreviewed: number | undefined = isDemo ? demoUnreviewed : unreviewedIncidents;

  // The risk score is a SUM of two counts — only computable once BOTH have loaded. A "Low (0)"
  // over a query that has not returned (or failed) is a fake all-clear.
  const riskScore = isComputable(displayExpiredCerts) && isComputable(displayUnreviewed)
    ? displayExpiredCerts + displayUnreviewed
    : null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* Budget Utilization */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <DollarSign className="h-4 w-4" /> Budget Utilization
          </CardTitle>
        </CardHeader>
        <CardContent>
          {displayBudgets.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No active care plans</p>
          ) : (
            <div className="space-y-3">
              {displayBudgets.slice(0, 5).map((b: any) => {
                // null when the plan has no total budget — spend over $0 is not "0% used".
                const pct = safePercent(b.spent, b.totalBudget);
                const color = pct == null ? NOT_COMPUTABLE_CLASS : pct >= 95 ? "text-destructive" : pct >= 80 ? "text-warning-emphasis" : "text-success";
                return (
                  <div key={b.id} className="space-y-1">
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-medium">{formatSegment(b.segment)} Plan</span>
                      <span className={`font-mono text-xs ${color}`} title={pct == null ? "Not computable — this plan has no total budget" : undefined}>
                        {fmt(b.spent)} / {fmt(b.totalBudget)} ({formatPercent(pct)})
                      </span>
                    </div>
                    {pct != null && <Progress value={Math.min(100, pct)} className="h-2" />}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Compliance Risk */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <ShieldAlert className="h-4 w-4" /> Compliance Risk
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Risk Score</span>
              {riskScore == null ? (
                <Badge variant="outline" className={NOT_COMPUTABLE_CLASS} title={NOT_COMPUTABLE_TITLE}>—</Badge>
              ) : (
                <Badge variant={riskScore === 0 ? "outline" : "destructive"} className={riskScore === 0 ? "bg-success/10 text-success border-success/20" : ""}>
                  {riskScore === 0 ? "Low" : riskScore <= 3 ? "Medium" : "High"} ({riskScore})
                </Badge>
              )}
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span>Expired worker certifications</span>
                <Badge variant={isComputable(displayExpiredCerts) && displayExpiredCerts > 0 ? "destructive" : "outline"} className="text-xs">
                  <MetricValue value={displayExpiredCerts} format={(n) => String(n)} />
                </Badge>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span>Unreviewed critical incidents</span>
                <Badge variant={isComputable(displayUnreviewed) && displayUnreviewed > 0 ? "destructive" : "outline"} className="text-xs">
                  <MetricValue value={displayUnreviewed} format={(n) => String(n)} />
                </Badge>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export default function Dashboard() {
  const { tenant } = useAuth();
  const navigate = useNavigate();
  // Local dev_bypass preview only — never in a production build, and ?demo=true is ignored.
  const isDemo = isDemoMode();
  const tenantId = tenant?.id;

  // Shifts today
  const today = new Date().toISOString().split("T")[0];
  const { data: shiftsToday = [], isLoading: shiftsLoading } = useQuery({
    queryKey: ["dashboard_shifts_today", tenantId, today],
    queryFn: async () => {
      // client_shifts.start_time is a time-of-day column; filter the day on
      // shift_date (a date). Filtering start_time with a full timestamp 400s.
      const { data, error } = await supabase
        .from("client_shifts")
        .select("id, status, compliance_status, client_id, employee_id")
        .eq("tenant_id", tenantId!)
        .eq("shift_date", today);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId && !isDemo,
    staleTime: 30_000,
  });

  // Open incidents
  const { data: openIncidents = [], isLoading: incidentsLoading } = useQuery({
    queryKey: ["dashboard_open_incidents", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("incidents")
        .select("id, severity, status")
        .eq("tenant_id", tenantId!)
        .neq("status", "resolved");
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId && !isDemo,
    staleTime: 30_000,
  });

  // SLA breaches (shifts completed but notes submitted > 2hrs after)
  const { data: slaBreaches = 0, isLoading: slaLoading } = useQuery({
    queryKey: ["dashboard_sla_breaches", tenantId],
    queryFn: async () => {
      const { count, error } = await supabase
        .from("client_shifts")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId!)
        .eq("sla_breach", true);
      if (error) throw error;
      return count || 0;
    },
    enabled: !!tenantId && !isDemo,
    staleTime: 30_000,
  });

  // Employees count
  // No `= 0` defaults on the counts below: unloaded / failed → undefined → "—", never a fake 0.
  const { data: employeeCount } = useQuery({
    queryKey: ["dashboard_employees", tenantId],
    queryFn: async () => {
      const { count, error } = await supabase
        .from("employees")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId!)
        .eq("is_active", true);
      if (error) throw error;
      return count || 0;
    },
    enabled: !!tenantId && !isDemo,
    staleTime: 60_000,
  });

  // Clients count
  const { data: clientCount } = useQuery({
    queryKey: ["dashboard_clients", tenantId],
    queryFn: async () => {
      const { count, error } = await supabase
        .from("clients")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId!)
        .eq("status", "active");
      if (error) throw error;
      return count || 0;
    },
    enabled: !!tenantId && !isDemo,
    staleTime: 60_000,
  });

  // Overdue invoices
  const { data: overdueInvoices } = useQuery({
    queryKey: ["dashboard_overdue_invoices", tenantId],
    queryFn: async () => {
      const { count, error } = await supabase
        .from("invoices")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId!)
        .eq("status", "overdue");
      if (error) throw error;
      return count || 0;
    },
    enabled: !!tenantId && !isDemo,
    staleTime: 60_000,
  });

  // Recent activity
  const { data: activities = [] } = useQuery({
    queryKey: ["dashboard_activities", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("activities")
        .select("*")
        .eq("tenant_id", tenantId!)
        .order("created_at", { ascending: false })
        .limit(8);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId && !isDemo,
    staleTime: 30_000,
  });

  // Tenant-wide compliance rate — canonical source matches Compliance subtab + Auditor Portal
  // (compliance_status='completed' / total shifts, all-time, tenant-scoped)
  const { data: complianceStats, isLoading: complianceLoading } = useQuery({
    queryKey: ["dashboard_compliance_rate", tenantId],
    queryFn: async () => {
      const [totalRes, completedRes] = await Promise.all([
        supabase.from("client_shifts").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId!),
        supabase.from("client_shifts").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId!).eq("compliance_status", "completed"),
      ]);
      if (totalRes.error) throw totalRes.error;
      if (completedRes.error) throw completedRes.error;
      const total = totalRes.count || 0;
      const completed = completedRes.count || 0;
      return {
        total,
        completed,
        // null until the tenant has at least one shift — never a fake 0% (or 100%).
        rate: safePercent(completed, total),
      };
    },
    enabled: !!tenantId && !isDemo,
    staleTime: 30_000,
  });

  // Recent escalations
  const { data: escalations = [] } = useQuery({
    queryKey: ["dashboard_escalations", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("system_escalations")
        .select("*")
        .eq("tenant_id", tenantId!)
        .order("created_at", { ascending: false })
        .limit(5);
      if (error) throw error;
      return (data || []) as any[];
    },
    enabled: !!tenantId && !isDemo,
    staleTime: 30_000,
  });

  const isLoading = !isDemo && (shiftsLoading || incidentsLoading || slaLoading);

  // Demo data
  const demoShifts = [
    { status: "completed", compliance_status: "compliant" },
    { status: "completed", compliance_status: "compliant" },
    { status: "in_progress", compliance_status: "pending" },
    { status: "completed", compliance_status: "non_compliant" },
    { status: "scheduled", compliance_status: "pending" },
    { status: "completed", compliance_status: "compliant" },
    { status: "completed", compliance_status: "compliant" },
    { status: "in_progress", compliance_status: "pending" },
  ];
  const demoIncidents = [
    { severity: "high", status: "open" },
    { severity: "medium", status: "investigating" },
    { severity: "low", status: "open" },
  ];

  const displayShifts = isDemo ? demoShifts : shiftsToday;
  const displayIncidents = isDemo ? demoIncidents : openIncidents;
  const displaySlaBreaches = isDemo ? 2 : slaBreaches;
  const displayEmployees = isDemo ? 24 : employeeCount;
  const displayClients = isDemo ? 38 : clientCount;
  const displayOverdue = isDemo ? 3 : overdueInvoices;

  // Computed KPIs
  const totalShifts = displayShifts.length;
  const completedShifts = displayShifts.filter((s: any) => s.status === "completed").length;
  // Demo fallback for compliance rate; real data uses tenant-wide canonical query above
  const demoComplianceRate = (() => {
    const compliant = demoShifts.filter((s) => s.compliance_status === "compliant").length;
    const completedDemo = demoShifts.filter((s) => s.status === "completed").length;
    return safePercent(compliant, completedDemo);
  })();
  const complianceRate: number | null = isDemo ? demoComplianceRate : (complianceStats?.rate ?? null);

  // Chart data
  const shiftStatusData = [
    { name: "Completed", value: completedShifts, color: "hsl(152, 60%, 40%)" },
    { name: "In Progress", value: displayShifts.filter((s: any) => s.status === "in_progress").length, color: "hsl(210, 80%, 52%)" },
    { name: "Scheduled", value: displayShifts.filter((s: any) => s.status === "scheduled").length, color: "hsl(220, 14%, 70%)" },
  ].filter(d => d.value > 0);

  const incidentSeverityData = [
    { name: "High", value: displayIncidents.filter((i: any) => i.severity === "high").length, color: "hsl(0, 72%, 51%)" },
    { name: "Medium", value: displayIncidents.filter((i: any) => i.severity === "medium").length, color: "hsl(38, 92%, 50%)" },
    { name: "Low", value: displayIncidents.filter((i: any) => i.severity === "low").length, color: "hsl(152, 60%, 40%)" },
  ].filter(d => d.value > 0);

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;
  }

  const hasAnyData = isDemo || totalShifts > 0 || displayIncidents.length > 0 || (displayEmployees ?? 0) > 0;

  if (!hasAnyData) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold">Dashboard</h1>
          <p className="text-muted-foreground text-sm mt-1">Care operations overview</p>
        </div>
        <EmptyState
          icon={BarChart3}
          title="Welcome to ProtectorCare"
          description="Start by adding clients and scheduling shifts. Your compliance metrics and KPIs will appear here automatically."
          actionLabel="Go to Client Management"
          onAction={() => navigate("/client-management")}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Dashboard</h1>
          <p className="text-muted-foreground text-sm mt-1">Care operations overview</p>
        </div>
        {isDemo && (
          <Badge variant="outline" className="bg-warning/10 text-warning-emphasis border-warning/30">Demo Mode</Badge>
        )}
      </div>

      {/* Demo Showcase Section */}
      {isDemo && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Link to="/workflows">
            <Card className="hover:border-primary/40 transition-colors cursor-pointer">
              <CardContent className="pt-4 pb-4">
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center">
                    <Zap className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Automations Fired</p>
                    <p className="text-lg font-bold">{DEMO_SHOWCASE.automations_fired}</p>
                    <p className="text-xs text-muted-foreground">{DEMO_SHOWCASE.automations_success_rate}% success</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </Link>
          <Link to="/agents">
            <Card className="hover:border-primary/40 transition-colors cursor-pointer">
              <CardContent className="pt-4 pb-4">
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center">
                    <Bot className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">AI Agents Active</p>
                    <p className="text-lg font-bold">{DEMO_SHOWCASE.active_agents}</p>
                    <p className="text-xs text-muted-foreground">{DEMO_SHOWCASE.agent_decisions} decisions</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </Link>
          <Link to="/finance">
            <Card className="hover:border-primary/40 transition-colors cursor-pointer">
              <CardContent className="pt-4 pb-4">
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center">
                    <Receipt className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Invoices Generated</p>
                    <p className="text-lg font-bold">{DEMO_SHOWCASE.invoices_total}</p>
                    <p className="text-xs text-muted-foreground">{DEMO_SHOWCASE.invoices_count} invoices</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </Link>
          <Link to="/settings">
            <Card className="hover:border-primary/40 transition-colors cursor-pointer">
              <CardContent className="pt-4 pb-4">
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center">
                    <ShieldCheck className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Governance</p>
                    <p className="text-lg font-bold">{DEMO_SHOWCASE.audit_log_entries}</p>
                    <p className="text-xs text-muted-foreground">Audit entries · Safeguards {DEMO_SHOWCASE.deletion_safeguards}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </Link>
        </div>
      )}

      {/* KPI Cards Row 1 — Care-specific */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="cursor-pointer" onClick={() => navigate("/client-management")}>
          <MetricKpiCard
            title="Compliance Rate"
            value={!isDemo && complianceLoading ? null : complianceRate}
            format={(n) => formatPercent(n)}
            reason={!isDemo && complianceLoading ? "Loading…" : "Not computable — no shifts recorded yet"}
            icon={Shield}
            trend={complianceRate == null ? undefined : complianceRate >= 95 ? "up" : complianceRate >= 80 ? undefined : "down"}
          />
        </div>
        <div className="cursor-pointer" onClick={() => navigate("/client-management")}>
          <KpiCard title="Shifts Today" value={String(totalShifts)} icon={CalendarDays} />
        </div>
        <div className="cursor-pointer" onClick={() => navigate("/manager-dashboard")}>
          <KpiCard title="SLA Breaches" value={String(displaySlaBreaches)} icon={Clock} trend={displaySlaBreaches === 0 ? "up" : "down"} />
        </div>
        <div className="cursor-pointer" onClick={() => navigate("/client-management")}>
          <KpiCard title="Open Incidents" value={String(displayIncidents.length)} icon={AlertTriangle} trend={displayIncidents.length === 0 ? "up" : undefined} />
        </div>
      </div>

      {/* KPI Cards Row 2 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="cursor-pointer" onClick={() => navigate("/hr")}>
          <MetricKpiCard title="Active Workers" value={displayEmployees} format={(n) => String(n)} icon={Users} />
        </div>
        <div className="cursor-pointer" onClick={() => navigate("/client-management")}>
          <MetricKpiCard title="Active Clients" value={displayClients} format={(n) => String(n)} icon={Users} />
        </div>
        <div className="cursor-pointer" onClick={() => navigate("/finance")}>
          <MetricKpiCard title="Overdue Invoices" value={displayOverdue} format={(n) => String(n)} icon={FileText} />
        </div>
        <KpiCard title="Completed Today" value={`${completedShifts} / ${totalShifts}`} icon={TrendingUp} />
      </div>

      {/* Value Proposition Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <TimeSavedCard tenantId={tenantId} isDemo={isDemo} />
        <RiskPreventedCard tenantId={tenantId} isDemo={isDemo} />
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base font-semibold">Today's Shift Status</CardTitle>
          </CardHeader>
          <CardContent>
            {shiftStatusData.length === 0 ? (
              <div className="flex items-center justify-center h-[220px] text-muted-foreground text-sm">No shifts today</div>
            ) : (
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={shiftStatusData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                  <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                  <Tooltip />
                  <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                    {shiftStatusData.map((entry, i) => <Cell key={i} fill={entry.color} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base font-semibold">Open Incidents by Severity</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col items-center">
            {incidentSeverityData.length === 0 ? (
              <div className="flex items-center justify-center h-[180px] text-muted-foreground text-sm">No open incidents</div>
            ) : (
              <>
                <ResponsiveContainer width="100%" height={180}>
                  <PieChart>
                    <Pie data={incidentSeverityData} cx="50%" cy="50%" innerRadius={50} outerRadius={75} dataKey="value" stroke="none">
                      {incidentSeverityData.map((entry, i) => <Cell key={i} fill={entry.color} />)}
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
                <div className="flex gap-6 mt-2">
                  {incidentSeverityData.map((item) => (
                    <div key={item.name} className="flex items-center gap-2 text-xs">
                      <div className="h-2 w-2 rounded-full" style={{ backgroundColor: item.color }} />
                      <span className="text-muted-foreground">{item.name} ({item.value})</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Budget Utilization & Compliance Risk */}
      <BudgetComplianceWidgets tenantId={tenantId} isDemo={isDemo} />

      {/* Qualifications expiring this month, and NDIS supports close to the 90-day claiming deadline */}
      {tenantId && !isDemo && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <ExpiringQualificationsCard />
          <ClaimDeadlinesCard />
        </div>
      )}

      {/* Activity + Escalations */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-semibold">Recent Activity</CardTitle>
          </CardHeader>
          <CardContent>
            {isDemo ? (
              <div className="space-y-3">
                {[
                  { summary: "Shift for Sarah M. completed — notes submitted within SLA", entity_type: "shift", created_at: new Date().toISOString() },
                  { summary: "Incident #42 reported — medium severity", entity_type: "incident", created_at: new Date(Date.now() - 3600000).toISOString() },
                  { summary: "Care plan updated for James P.", entity_type: "care_plan", created_at: new Date(Date.now() - 7200000).toISOString() },
                  { summary: "Worker John D. checked in at Client Site A", entity_type: "attendance", created_at: new Date(Date.now() - 10800000).toISOString() },
                ].map((a, i) => (
                  <div key={i} className="flex items-start gap-3 py-2 border-b last:border-0 border-border">
                    <Clock className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm">{a.summary}</p>
                      <p className="text-xs text-muted-foreground">{new Date(a.created_at).toLocaleString()} · {a.entity_type.replace("_", " ")}</p>
                    </div>
                  </div>
                ))}
              </div>
            ) : activities.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">No activity yet. Complete a shift to see events here.</p>
            ) : (
              <div className="space-y-1">
                {activities.map((a: any) => (
                  <div key={a.id} className="flex items-start gap-3 py-2 border-b last:border-0 border-border">
                    <Clock className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm">{a.summary}</p>
                      <p className="text-xs text-muted-foreground">{new Date(a.created_at).toLocaleString()} · {a.entity_type.replace("_", " ")}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base font-semibold">Recent Escalations</CardTitle>
              <Link to="/manager-dashboard" className="text-xs text-primary font-medium hover:underline flex items-center gap-1">
                View all <ArrowUpRight className="h-3 w-3" />
              </Link>
            </div>
          </CardHeader>
          <CardContent>
            {isDemo ? (
              <div className="space-y-3">
                {[
                  { reason: "SLA breach — notes not submitted within 2 hours", severity: "high", created_at: new Date(Date.now() - 1800000).toISOString() },
                  { reason: "Non-compliant shift — missing arrival confirmation", severity: "medium", created_at: new Date(Date.now() - 5400000).toISOString() },
                ].map((e, i) => (
                  <div key={i} className="flex items-start gap-3 py-2 border-b last:border-0 border-border">
                    <AlertTriangle className={`h-4 w-4 mt-0.5 shrink-0 ${e.severity === "high" ? "text-destructive" : "text-warning-emphasis"}`} />
                    <div className="min-w-0">
                      <p className="text-sm">{e.reason}</p>
                      <p className="text-xs text-muted-foreground">{new Date(e.created_at).toLocaleString()}</p>
                    </div>
                  </div>
                ))}
              </div>
            ) : escalations.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">No escalations. All operations running smoothly.</p>
            ) : (
              <div className="space-y-1">
                {(escalations as any[]).map((e: any) => (
                  <div key={e.id} className="flex items-start gap-3 py-2 border-b last:border-0 border-border">
                    <AlertTriangle className={`h-4 w-4 mt-0.5 shrink-0 ${e.severity === "high" ? "text-destructive" : "text-warning-emphasis"}`} />
                    <div className="min-w-0">
                      <p className="text-sm">{e.reason || e.description || "Escalation"}</p>
                      <p className="text-xs text-muted-foreground">{new Date(e.created_at).toLocaleString()}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
