import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";
import { DollarSign, TrendingUp, AlertTriangle } from "lucide-react";
import { dbUntyped } from "@/integrations/supabase/db";

const COLORS = ["hsl(var(--chart-1))", "hsl(var(--chart-2))", "hsl(var(--chart-3))", "hsl(var(--chart-4))", "hsl(var(--chart-5))"];

export default function BudgetReports() {
  const { tenant } = useAuth();
  const [dateFrom, setDateFrom] = useState(() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 3);
    return d.toISOString().split("T")[0];
  });
  const [dateTo, setDateTo] = useState(() => new Date().toISOString().split("T")[0]);
  const [selectedClient, setSelectedClient] = useState<string>("all");

  const { data: clients = [] } = useQuery({
    queryKey: ["budget_report_clients"],
    queryFn: async () => {
      const { data } = await supabase.from("clients").select("id, name, segment")
        .eq("tenant_id", tenant!.id).is("deleted_at", null).order("name");
      return data || [];
    },
    enabled: !!tenant,
  });

  const { data: buckets = [] } = useQuery({
    queryKey: ["funding_buckets", tenant?.id, selectedClient],
    queryFn: async () => {
      let query = dbUntyped.from("funding_buckets").select("*, clients(name, segment)")
        .eq("tenant_id", tenant!.id).eq("is_active", true);
      if (selectedClient !== "all") query = query.eq("client_id", selectedClient);
      const { data } = await query;
      return data || [];
    },
    enabled: !!tenant,
  });

  const { data: invoices = [] } = useQuery({
    queryKey: ["budget_invoices", tenant?.id, dateFrom, dateTo, selectedClient],
    queryFn: async () => {
      const query = supabase.from("invoices").select("total, status, source_type, created_at")
        .eq("tenant_id", tenant!.id).is("deleted_at", null)
        .gte("created_at", dateFrom).lte("created_at", dateTo);
      const { data } = await query;
      return data || [];
    },
    enabled: !!tenant,
  });

  // Compute aggregates
  const totalAllocated = buckets.reduce((s: number, b: any) => s + (b.allocated_amount || 0), 0);
  const totalSpent = buckets.reduce((s: number, b: any) => s + (b.spent_amount || 0), 0);
  const totalCommitted = buckets.reduce((s: number, b: any) => s + (b.committed_amount || 0), 0);
  const totalRemaining = totalAllocated - totalSpent - totalCommitted;
  const utilizationPct = totalAllocated > 0 ? Math.round((totalSpent / totalAllocated) * 100) : 0;

  // Burn rate (spend per day in the period)
  const daysDiff = Math.max(1, Math.ceil((new Date(dateTo).getTime() - new Date(dateFrom).getTime()) / 86400000));
  const dailyBurn = totalSpent / daysDiff;
  const daysRemaining = dailyBurn > 0 ? Math.round(totalRemaining / dailyBurn) : Infinity;

  // Chart data
  const categoryData = buckets.map((b: any) => ({
    name: b.category_name,
    allocated: b.allocated_amount,
    spent: b.spent_amount,
    committed: b.committed_amount,
    remaining: b.allocated_amount - b.spent_amount - b.committed_amount,
  }));

  const pieData = [
    { name: "Spent", value: totalSpent },
    { name: "Committed", value: totalCommitted },
    { name: "Remaining", value: Math.max(0, totalRemaining) },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Budget Reports</h1>
          <p className="text-muted-foreground text-sm">Funding allocation, spend, and forecast analysis</p>
        </div>
        <div className="flex gap-2 items-end">
          <div>
            <Label className="text-xs">From</Label>
            <Input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="w-36" />
          </div>
          <div>
            <Label className="text-xs">To</Label>
            <Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className="w-36" />
          </div>
          <div>
            <Label className="text-xs">Client</Label>
            <Select value={selectedClient} onValueChange={setSelectedClient}>
              <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Clients</SelectItem>
                {clients.map((c: any) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <Card><CardContent className="pt-4">
          <div className="flex items-center gap-2 text-sm text-muted-foreground"><DollarSign className="h-4 w-4" />Allocated</div>
          <p className="text-xl font-bold mt-1">${totalAllocated.toLocaleString()}</p>
        </CardContent></Card>
        <Card><CardContent className="pt-4">
          <div className="flex items-center gap-2 text-sm text-muted-foreground"><TrendingUp className="h-4 w-4" />Spent</div>
          <p className="text-xl font-bold mt-1">${totalSpent.toLocaleString()}</p>
        </CardContent></Card>
        <Card><CardContent className="pt-4">
          <div className="text-sm text-muted-foreground">Committed</div>
          <p className="text-xl font-bold mt-1">${totalCommitted.toLocaleString()}</p>
        </CardContent></Card>
        <Card><CardContent className="pt-4">
          <div className="text-sm text-muted-foreground">Remaining</div>
          <p className={`text-xl font-bold mt-1 ${totalRemaining < 0 ? "text-destructive" : ""}`}>
            ${totalRemaining.toLocaleString()}
          </p>
        </CardContent></Card>
        <Card><CardContent className="pt-4">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            {daysRemaining < 30 && <AlertTriangle className="h-4 w-4 text-destructive" />}
            Forecast
          </div>
          <p className="text-xl font-bold mt-1">
            {daysRemaining === Infinity ? "∞" : `${daysRemaining}d`}
          </p>
          <p className="text-xs text-muted-foreground">${dailyBurn.toFixed(0)}/day burn</p>
        </CardContent></Card>
      </div>

      {/* Utilization bar */}
      <Card>
        <CardContent className="pt-4">
          <div className="flex justify-between mb-2">
            <span className="text-sm font-medium">Budget Utilization</span>
            <Badge variant={utilizationPct > 90 ? "destructive" : utilizationPct > 70 ? "secondary" : "default"}>
              {utilizationPct}%
            </Badge>
          </div>
          <Progress value={utilizationPct} className="h-3" />
        </CardContent>
      </Card>

      {/* Charts */}
      <div className="grid md:grid-cols-2 gap-6">
        <Card>
          <CardHeader><CardTitle className="text-base">Spend vs Allocation by Category</CardTitle></CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={categoryData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="name" fontSize={12} />
                <YAxis fontSize={12} />
                <Tooltip />
                <Bar dataKey="allocated" fill="hsl(var(--muted-foreground))" name="Allocated" />
                <Bar dataKey="spent" fill="hsl(var(--primary))" name="Spent" />
                <Bar dataKey="committed" fill="hsl(var(--chart-3))" name="Committed" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Budget Breakdown</CardTitle></CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={300}>
              <PieChart>
                <Pie data={pieData} cx="50%" cy="50%" outerRadius={100} dataKey="value" label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`}>
                  {pieData.map((_, i) => <Cell key={i} fill={COLORS[i]} />)}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      {/* Per-bucket detail */}
      {buckets.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">Funding Buckets Detail</CardTitle></CardHeader>
          <CardContent>
            <div className="space-y-3">
              {buckets.map((b: any) => {
                const rem = b.allocated_amount - b.spent_amount - b.committed_amount;
                const pct = b.allocated_amount > 0 ? Math.round((b.spent_amount / b.allocated_amount) * 100) : 0;
                return (
                  <div key={b.id} className="flex items-center gap-4">
                    <div className="min-w-[200px]">
                      <p className="text-sm font-medium">{b.clients?.name || "—"}</p>
                      <p className="text-xs text-muted-foreground">{b.category_name}</p>
                    </div>
                    <Progress value={pct} className="flex-1 h-2" />
                    <div className="text-right min-w-[100px]">
                      <p className="text-sm font-medium">${b.spent_amount.toLocaleString()}</p>
                      <p className="text-xs text-muted-foreground">of ${b.allocated_amount.toLocaleString()}</p>
                    </div>
                    <Badge variant={rem < 0 ? "destructive" : pct > 80 ? "secondary" : "outline"} className="min-w-[60px] justify-center">
                      {pct}%
                    </Badge>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
