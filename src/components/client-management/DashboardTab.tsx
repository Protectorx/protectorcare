import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Users, FileText, Clock, CalendarDays, ClipboardList, CheckCircle2 } from "lucide-react";

export default function DashboardTab() {
  const { tenantId } = useAuth();

  const { data: stats } = useQuery({
    queryKey: ["client_mgmt_stats", tenantId],
    queryFn: async () => {
      const [clients, notes, docs, attendance, shifts] = await Promise.all([
        supabase.from("clients").select("id", { count: "exact", head: true }),
        supabase.from("client_notes").select("id", { count: "exact", head: true }),
        supabase.from("client_documents").select("id", { count: "exact", head: true }),
        supabase.from("client_attendance").select("id", { count: "exact", head: true }),
        supabase.from("client_shifts").select("id", { count: "exact", head: true }),
      ]);
      const tasksCompleted = await supabase
        .from("client_notes")
        .select("id", { count: "exact", head: true })
        .eq("is_task", true)
        .eq("task_completed", true);
      return {
        clients: clients.count || 0,
        notes: notes.count || 0,
        documents: docs.count || 0,
        attendance: attendance.count || 0,
        shifts: shifts.count || 0,
        tasksCompleted: tasksCompleted.count || 0,
      };
    },
    enabled: !!tenantId,
  });

  const cards = [
    { label: "Total Clients", value: stats?.clients ?? 0, icon: Users, color: "text-primary" },
    { label: "Notes & Tasks", value: stats?.notes ?? 0, icon: ClipboardList, color: "text-amber-600" },
    { label: "Tasks Completed", value: stats?.tasksCompleted ?? 0, icon: CheckCircle2, color: "text-emerald-600" },
    { label: "Documents", value: stats?.documents ?? 0, icon: FileText, color: "text-blue-600" },
    { label: "Attendance Records", value: stats?.attendance ?? 0, icon: Clock, color: "text-violet-600" },
    { label: "Shifts Scheduled", value: stats?.shifts ?? 0, icon: CalendarDays, color: "text-rose-600" },
  ];

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map((c) => (
          <Card key={c.label}>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">{c.label}</CardTitle>
              <c.icon className={`h-5 w-5 ${c.color}`} />
            </CardHeader>
            <CardContent>
              <p className="text-2xl font-bold">{c.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
