import { orgDateOf, orgToday, getOrgTimeZone } from "@/lib/org-date";
import { useState } from "react";
import { Plus, Loader2, Clock, Download, LogIn, LogOut } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { exportToCsv } from "@/lib/export-csv";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { formatDateTime } from "@/lib/display-format";
import { ModuleHeader } from "@/components/ModuleHeader";
import { reportSaveError } from "@/lib/form-feedback";
import { AttendanceFixDialog, type AttendanceFixTarget } from "@/components/payroll/AttendanceFixDialog";

// A record open longer than this is not closed at "now" (Q65): a manager records the real check-out time instead.
const OPEN_CHECKOUT_LIMIT_HOURS = 12;

export default function Attendances() {
  const [selectedEmployee, setSelectedEmployee] = useState<string>("");
  const { tenant } = useAuth();
  const qc = useQueryClient();

  const { data: employees = [] } = useQuery({
    queryKey: ["employees"],
    queryFn: async () => { const { data, error } = await supabase.from("employees").select("id, full_name").is("deleted_at", null).order("full_name"); if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  const { data: attendances = [], isLoading } = useQuery({
    queryKey: ["attendances"],
    queryFn: async () => { const { data, error } = await supabase.from("attendances").select("*, employees(full_name)").order("check_in", { ascending: false }).limit(200); if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  const checkInMut = useMutation({
    mutationFn: async (employeeId: string) => {
      if (!tenant) throw new Error("No tenant");
      await insertMutation("attendances", { tenant_id: tenant.id, employee_id: employeeId, check_in: new Date().toISOString() });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["attendances"] }); toast.success("Checked in"); },
    // A refusal (e.g. a login with no linked staff record checking someone in) reads as a permission message.
    onError: (e) => reportSaveError(e, { entity: "check-in", verb: "record" }),
  });

  const [fixTarget, setFixTarget] = useState<AttendanceFixTarget | null>(null);
  const checkOutMut = useMutation({
    mutationFn: async (id: string) => {
      const now = new Date();
      const att = attendances.find((a: any) => a.id === id);
      const checkIn = att ? new Date((att as any).check_in) : now;
      const hours = Math.round(((now.getTime() - checkIn.getTime()) / 3600000) * 100) / 100;
      await updateMutation("attendances", id, { check_out: now.toISOString(), worked_hours: hours });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["attendances"] }); toast.success("Checked out"); },
    onError: (e) => reportSaveError(e, { entity: "attendance record", verb: "check out" }),
  });

  if (isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  const todayStr = orgToday();
  // check_in is a timestamp (returned in UTC): its date where the organisation is, not its UTC date
  const todayAttendances = attendances.filter((a: any) => !!(a as any).check_in && orgDateOf((a as any).check_in) === todayStr);
  const openCheckins = attendances.filter((a: any) => !(a as any).check_out);
  const totalHours = attendances.reduce((s: number, a: any) => s + ((a as any).worked_hours || 0), 0);

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="attendances"
        title="Attendances"
        description="Track employee check-in & check-out"
        actions={<>
          <Select value={selectedEmployee} onValueChange={setSelectedEmployee}>
            <SelectTrigger className="w-48"><SelectValue placeholder="Select employee" /></SelectTrigger>
            <SelectContent>{employees.map((e: any) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" disabled={!selectedEmployee} onClick={() => selectedEmployee && checkInMut.mutate(selectedEmployee)}>
            <LogIn className="h-4 w-4 mr-1" /> Check In
          </Button>
          <Button variant="outline" size="sm" onClick={() => exportToCsv("attendances", ["Employee","Check In","Check Out","Hours"], attendances.map((a: any) => [(a as any).employees?.full_name || "", (a as any).check_in, (a as any).check_out || "", (a as any).worked_hours || 0]))}>
            <Download className="h-4 w-4 mr-1" /> Export
          </Button>
        </>}
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[{ label: "Today", value: todayAttendances.length }, { label: "Open Check-ins", value: openCheckins.length }, { label: "Total Records", value: attendances.length }, { label: "Total Hours", value: Math.round(totalHours) }].map(k => (
          <Card key={k.label}><CardContent className="pt-6"><p className="text-sm text-muted-foreground">{k.label}</p><p className="text-2xl font-bold mt-1">{k.value}</p></CardContent></Card>
        ))}
      </div>

      {attendances.length === 0 ? (
        <EmptyState icon={Clock} title="No attendance records" description="Select an employee and check them in to start tracking." />
      ) : (
        <Card className="overflow-x-auto">
          <Table>
            <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>Check In</TableHead><TableHead>Check Out</TableHead><TableHead>Hours</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader>
            <TableBody>
              {attendances.map((a: any) => (
                <TableRow key={a.id}>
                  <TableCell className="font-medium">{(a as any).employees?.full_name || "—"}</TableCell>
                  <TableCell>{formatDateTime((a as any).check_in)}</TableCell>
                  <TableCell>{(a as any).check_out ? formatDateTime((a as any).check_out) : <Badge variant="outline">Active</Badge>}</TableCell>
                  <TableCell>{(a as any).worked_hours ? `${(a as any).worked_hours}h` : "—"}</TableCell>
                  <TableCell>
                    {!(a as any).check_out && (
                      <Button variant="outline" size="sm" onClick={() => {
                        const openHours = (Date.now() - new Date((a as any).check_in).getTime()) / 3600000;
                        if (openHours > OPEN_CHECKOUT_LIMIT_HOURS) {
                          setFixTarget({ kind: "attendance", source: "hr", id: a.id,
                            label: `${(a as any).employees?.full_name || "This worker"} checked in ${new Date((a as any).check_in).toLocaleString("en-AU", { timeZone: getOrgTimeZone() })} (${getOrgTimeZone()} time), over ${OPEN_CHECKOUT_LIMIT_HOURS} hours ago: enter the time they really checked out.` });
                        } else {
                          checkOutMut.mutate(a.id);
                        }
                      }}>
                        <LogOut className="h-4 w-4 mr-1" /> Check Out
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <AttendanceFixDialog target={fixTarget} onClose={() => setFixTarget(null)}
            onDone={() => { setFixTarget(null); qc.invalidateQueries({ queryKey: ["attendances"] }); }} />
        </Card>
      )}
    </div>
  );
}
