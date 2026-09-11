import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { KpiCard } from "@/components/KpiCard";
import { Badge } from "@/components/ui/badge";
import { Activity, Users, Database, Zap, Server, Shield, Loader2 } from "lucide-react";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";
import { isDemo, DEMO_MONITORING } from "@/lib/demo-data";
import { SystemHealthCard } from "@/components/SystemHealthCard";

const COLORS = ["hsl(var(--chart-1))", "hsl(var(--chart-2))", "hsl(var(--chart-3))", "hsl(var(--chart-4))", "hsl(var(--chart-5))"];

export default function Monitoring() {
  const { tenant } = useAuth();
  const demo = isDemo();

  const { data: dbStats, isLoading } = useQuery({
    queryKey: ["monitoring-stats", tenant?.id],
    queryFn: async () => {
      if (!tenant) return null;
      const results = await Promise.all([
        supabase.from("profiles").select("*", { count: "exact", head: true }).eq("tenant_id", tenant.id),
        supabase.from("crm_deals").select("*", { count: "exact", head: true }),
        supabase.from("invoices").select("*", { count: "exact", head: true }),
        supabase.from("tasks").select("*", { count: "exact", head: true }),
        supabase.from("workflows").select("*", { count: "exact", head: true }),
        supabase.from("audit_logs").select("*", { count: "exact", head: true }),
        supabase.from("audit_logs").select("entity_type, action, created_at").order("created_at", { ascending: false }).limit(50),
        supabase.from("workflow_logs").select("status, executed_at").order("executed_at", { ascending: false }).limit(100),
      ]);
      for (const res of results) {
        if (res.error) throw res.error;
      }
      const [
        { count: userCount },
        { count: dealCount },
        { count: invoiceCount },
        { count: taskCount },
        { count: workflowCount },
        { count: auditCount },
        { data: recentLogs },
        { data: workflowLogs },
      ] = results;

      // Aggregate audit by entity type
      const entityCounts: Record<string, number> = {};
      (recentLogs || []).forEach((l: any) => {
        entityCounts[l.entity_type] = (entityCounts[l.entity_type] || 0) + 1;
      });
      const entityData = Object.entries(entityCounts).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);

      // Workflow success/fail
      const wfSuccess = (workflowLogs || []).filter((l: any) => l.status === "success").length;
      const wfFail = (workflowLogs || []).filter((l: any) => l.status !== "success").length;

      // Activity by day (last 7 days)
      const dayMap: Record<string, number> = {};
      const now = new Date();
      for (let i = 6; i >= 0; i--) {
        const d = new Date(now);
        d.setDate(d.getDate() - i);
        dayMap[d.toISOString().slice(0, 10)] = 0;
      }
      (recentLogs || []).forEach((l: any) => {
        const day = l.created_at.slice(0, 10);
        if (dayMap[day] !== undefined) dayMap[day]++;
      });
      const activityData = Object.entries(dayMap).map(([date, count]) => ({
        date: new Date(date).toLocaleDateString("en", { weekday: "short" }),
        count,
      }));

      return {
        userCount: userCount || 0,
        dealCount: dealCount || 0,
        invoiceCount: invoiceCount || 0,
        taskCount: taskCount || 0,
        workflowCount: workflowCount || 0,
        auditCount: auditCount || 0,
        entityData,
        activityData,
        wfSuccess,
        wfFail,
      };
    },
    enabled: !!tenant && !demo,
  });

  const stats = demo ? DEMO_MONITORING : dbStats;

  if (!demo && isLoading) {
    return <div className="flex justify-center py-20"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>;
  }

  return (
    <div className="space-y-6">
      <div className="module-header">
        <div>
          <h1 className="text-2xl font-bold">System Monitoring</h1>
          <p className="text-muted-foreground text-sm mt-1">Platform health, usage metrics & system overview</p>
        </div>
        <Badge variant="outline" className="bg-success/10 text-success border-success/20">
          <Server className="h-3 w-3 mr-1" /> All Systems Operational
        </Badge>
      </div>

      <SystemHealthCard />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard title="Active Users" value={String(stats?.userCount || 0)} icon={Users} />
        <KpiCard title="Total Records" value={String((stats?.dealCount || 0) + (stats?.invoiceCount || 0) + (stats?.taskCount || 0))} icon={Database} />
        <KpiCard title="Workflows" value={String(stats?.workflowCount || 0)} icon={Zap} />
        <KpiCard title="Audit Events" value={String(stats?.auditCount || 0)} icon={Shield} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2"><Activity className="h-4 w-4" /> Activity (Last 7 Days)</CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={stats?.activityData || []}>
                <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="count" fill="hsl(var(--chart-1))" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Activity by Entity</CardTitle>
          </CardHeader>
          <CardContent>
            {(stats?.entityData || []).length > 0 ? (
              <ResponsiveContainer width="100%" height={220}>
                <PieChart>
                  <Pie data={stats?.entityData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={80} label={({ name, value }) => `${name} (${value})`}>
                    {(stats?.entityData || []).map((_: any, i: number) => (
                      <Cell key={i} fill={COLORS[i % COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            ) : (
              <p className="text-center text-sm text-muted-foreground py-16">No activity data yet</p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Workflow Execution Health</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center gap-6">
            <div className="text-center">
              <p className="text-3xl font-bold text-success">{stats?.wfSuccess || 0}</p>
              <p className="text-xs text-muted-foreground mt-1">Successful</p>
            </div>
            <div className="text-center">
              <p className="text-3xl font-bold text-destructive">{stats?.wfFail || 0}</p>
              <p className="text-xs text-muted-foreground mt-1">Failed</p>
            </div>
            <div className="text-center">
              <p className="text-3xl font-bold text-foreground">
                {(stats?.wfSuccess || 0) + (stats?.wfFail || 0) > 0
                  ? Math.round(((stats?.wfSuccess || 0) / ((stats?.wfSuccess || 0) + (stats?.wfFail || 0))) * 100)
                  : 100}%
              </p>
              <p className="text-xs text-muted-foreground mt-1">Success Rate</p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
