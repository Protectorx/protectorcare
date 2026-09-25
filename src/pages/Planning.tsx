import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Loader2, CalendarDays, Users, UserX, ArrowRight, AlertCircle } from "lucide-react";
import { ModuleHeader } from "@/components/ModuleHeader";
import { RosterWeek } from "@/components/planning/RosterWeek";
import { CapacityWeek } from "@/components/planning/CapacityWeek";

// Org-wide roster OVERVIEW. Shift creation/editing lives in Client Management → Rostering
// (per-client tools); this module is the read-first schedule across every client + worker so a
// manager can see the whole roster, spot unassigned shifts, and jump in to fix them.

const STATUS_STYLE: Record<string, string> = {
  scheduled: "bg-info/15 text-info",
  confirmed: "bg-success/15 text-success",
  in_progress: "bg-warning/15 text-warning-emphasis",
  completed: "bg-success/15 text-success",
  cancelled: "bg-muted text-muted-foreground",
  missed: "bg-destructive/15 text-destructive",
};

const RANGE_LABELS: Record<string, string> = { today: "Today", week: "Next 7 days", all: "All upcoming" };

interface ShiftRow {
  id: string;
  shift_date: string;
  start_time: string | null;
  end_time: string | null;
  status: string;
  title: string | null;
  employee_id: string | null;
  clients?: { name: string | null } | null;
  employees?: { full_name: string | null } | null;
}

function fmtDate(iso: string): string {
  const d = new Date(iso + "T00:00:00");
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });
}
function fmtTime(t: string | null): string {
  if (!t) return "—";
  return t.slice(0, 5);
}

export default function Planning() {
  const { tenantId } = useAuth();
  const [range, setRange] = useState<"today" | "week" | "all">("week");
  const [view, setView] = useState<"grid" | "capacity" | "list">("grid");

  const today = new Date().toISOString().split("T")[0];
  const weekEnd = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d.toISOString().split("T")[0];
  }, []);

  const { data: shifts = [], isLoading, isError } = useQuery({
    queryKey: ["roster_shifts", tenantId, range, today],
    queryFn: async (): Promise<ShiftRow[]> => {
      let q = supabase
        .from("client_shifts")
        .select("id, shift_date, start_time, end_time, status, title, employee_id, clients:client_id(name), employees:employee_id(full_name)")
        .eq("tenant_id", tenantId!)
        .gte("shift_date", today)
        .order("shift_date", { ascending: true })
        .order("start_time", { ascending: true });
      if (range === "today") q = q.eq("shift_date", today);
      else if (range === "week") q = q.lte("shift_date", weekEnd);
      const { data, error } = await q.limit(500);
      if (error) throw error;
      return (data ?? []) as unknown as ShiftRow[];
    },
    enabled: !!tenantId,
  });

  const stats = useMemo(() => {
    const todays = shifts.filter((s) => s.shift_date === today).length;
    const unassigned = shifts.filter((s) => !s.employee_id).length;
    return { total: shifts.length, todays, unassigned };
  }, [shifts, today]);

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="planning"
        title="Rostering"
        description="The whole team's roster with award checks on every shift. Publish a week once nothing blocks it. Create and edit shifts in Client Management."
        actions={<Button asChild><Link to="/client-management">Roster a shift <ArrowRight className="h-4 w-4 ml-1.5" /></Link></Button>}
      />

      <div role="tablist" className="flex gap-2">
        {([["grid", "Week"], ["capacity", "Capacity"], ["list", "List"]] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)}
            className={`rounded-md border px-3 py-1.5 text-sm font-medium ${view === k ? "bg-primary text-primary-foreground" : "bg-background"}`}>{l}</button>
        ))}
      </div>

      {view === "grid" ? <RosterWeek /> : view === "capacity" ? <CapacityWeek /> : (<>
      {/* Summary strip */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card><CardContent className="flex items-center gap-3 p-4">
          <CalendarDays className="h-5 w-5 text-primary" />
          <div><div className="text-2xl font-bold">{stats.todays}</div><div className="text-xs text-muted-foreground">Shifts today</div></div>
        </CardContent></Card>
        <Card><CardContent className="flex items-center gap-3 p-4">
          <Users className="h-5 w-5 text-primary" />
          <div><div className="text-2xl font-bold">{stats.total}</div><div className="text-xs text-muted-foreground">{RANGE_LABELS[range]}</div></div>
        </CardContent></Card>
        <Card><CardContent className="flex items-center gap-3 p-4">
          <UserX className={`h-5 w-5 ${stats.unassigned > 0 ? "text-warning-emphasis" : "text-muted-foreground"}`} />
          <div><div className="text-2xl font-bold">{stats.unassigned}</div><div className="text-xs text-muted-foreground">Unassigned</div></div>
        </CardContent></Card>
      </div>

      <div className="flex gap-2">
        {(["today", "week", "all"] as const).map((r) => (
          <button
            key={r}
            onClick={() => setRange(r)}
            className={`rounded-full px-3 py-1 text-xs font-medium transition ${range === r ? "bg-primary text-primary-foreground" : "bg-secondary text-secondary-foreground hover:bg-secondary/70"}`}
          >
            {RANGE_LABELS[r]}
          </button>
        ))}
      </div>

      <Card><CardContent className="p-0">
        {isLoading ? (
          <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
        ) : isError ? (
          <div className="flex items-center gap-2 p-6 text-sm text-destructive"><AlertCircle className="h-4 w-4" /> Couldn't load the roster. Please refresh.</div>
        ) : shifts.length === 0 ? (
          <div className="flex flex-col items-center py-16 text-center">
            <CalendarDays className="h-8 w-8 text-muted-foreground" />
            <p className="mt-3 text-sm text-muted-foreground">No shifts scheduled for {RANGE_LABELS[range].toLowerCase()}.</p>
            <Button asChild variant="outline" size="sm" className="mt-4"><Link to="/client-management">Open Client Management to roster shifts</Link></Button>
          </div>
        ) : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>Date</TableHead><TableHead>Time</TableHead><TableHead>Client</TableHead>
              <TableHead>Worker</TableHead><TableHead>Shift</TableHead><TableHead>Status</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {shifts.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="font-medium whitespace-nowrap">{fmtDate(s.shift_date)}</TableCell>
                  <TableCell className="whitespace-nowrap">{fmtTime(s.start_time)}–{fmtTime(s.end_time)}</TableCell>
                  <TableCell>{s.clients?.name || "—"}</TableCell>
                  <TableCell>
                    {s.employees?.full_name || <span className="inline-flex items-center gap-1 text-warning-emphasis"><UserX className="h-3.5 w-3.5" /> Unassigned</span>}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{s.title || "—"}</TableCell>
                  <TableCell><Badge className={STATUS_STYLE[s.status] ?? "bg-muted text-muted-foreground"} variant="secondary">{(s.status || "scheduled").replace(/_/g, " ")}</Badge></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent></Card>
      </>)}
    </div>
  );
}
