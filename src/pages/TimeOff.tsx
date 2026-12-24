import { useState } from "react";
import { RowCapNotice } from "@/components/RowCapNotice";
import { fetchAllRows, LIST_MAX_ROWS } from "@/lib/paged-query";
import { Plus, Loader2, CalendarDays, Download } from "lucide-react";
import { onLeaveApproved } from "@/lib/automations/timeoff-attendance";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { insertMutation, updateMutation } from "@/lib/migrate-mutation";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { reportSaveError, reportSaveSuccess, fieldA11y, errorId } from "@/lib/form-feedback";
import { CheckCircle, XCircle } from "lucide-react";
import { exportToCsv } from "@/lib/export-csv";
import LeaveBalances from "@/components/LeaveBalances";
import PublicHolidaysPanel from "@/components/PublicHolidaysPanel";
import { startApproval } from "@/lib/approval-engine";
import { dbRpc } from "@/integrations/supabase/db";
import { businessDaysBetween } from "@/lib/leave-engine";
import { ModuleHeader } from "@/components/ModuleHeader";

const leaveSchema = z.object({
  employee_id: z.string().min(1, "Select an employee"),
  type: z.string().min(1, "Select a leave type"),
  start_date: z.string().min(1, "Start date is required"),
  end_date: z.string().min(1, "End date is required"),
  reason: z.string().optional(),
}).refine((d) => !d.start_date || !d.end_date || d.end_date >= d.start_date, {
  path: ["end_date"], message: "End date must be on or after start date",
});
type LeaveForm = z.infer<typeof leaveSchema>;

const statusColors: Record<string, string> = {
  pending: "bg-warning/10 text-warning-emphasis",
  approved: "bg-success/10 text-success",
  rejected: "bg-destructive/10 text-destructive",
};

export default function TimeOff() {
  const [isOpen, setIsOpen] = useState(false);
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  // `type` is only written by the Select's onValueChange, so without a default an untouched form
  // failed validation on a field with no visible message.
  const { register, handleSubmit, reset, setValue, formState: { errors } } = useForm<LeaveForm>({ resolver: zodResolver(leaveSchema), defaultValues: { type: "annual" } });

  const { data: employees = [] } = useQuery({
    queryKey: ["employees"],
    queryFn: async () => { const { data, error } = await supabase.from("employees").select("id, full_name").eq("tenant_id", tenant!.id).is("deleted_at", null).order("full_name"); if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  // its own key under "leave_requests" (HR's short list shares the prefix, not the shape); the newest LIST_MAX_ROWS,
  // a page at a time (SEC4)
  const { data: listed, isLoading } = useQuery({
    queryKey: ["leave_requests", "list"],
    queryFn: () => fetchAllRows<any>((from, to) => supabase.from("leave_requests").select("*, employees(full_name)").eq("tenant_id", tenant!.id).order("created_at", { ascending: false }).order("id").range(from, to), { max: LIST_MAX_ROWS, overMax: "truncate" }),
    enabled: !!tenant,
  });
  const leaves = listed?.rows ?? [];

  const createMut = useMutation({
    mutationFn: async (d: LeaveForm) => {
      if (!tenant) throw new Error("No tenant");
      const created = await insertMutation<{ id: string }>("leave_requests", {
        tenant_id: tenant.id,
        employee_id: d.employee_id,
        type: d.type,
        start_date: d.start_date,
        end_date: d.end_date,
        reason: d.reason || null,
      }, { select: "id", single: true, tenantId: tenant.id, userId: user?.id });
      // Route through the generic approval engine (SLA + audit + unified inbox). Duration in
      // business days is passed as the amount so duration-gated steps (e.g. long leave → higher
      // approver) work. No-ops if no 'leave' workflow is configured.
      if (created?.id) {
        const days = businessDaysBetween(d.start_date, d.end_date);
        try { await startApproval("leave", created.id, `${d.type} leave — ${d.start_date} to ${d.end_date} (${days}d)`, days); } catch { /* non-fatal */ }
      }
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["leave_requests"] }); setIsOpen(false); reset(); reportSaveSuccess("Leave request", "created"); },
    onError: (e) => reportSaveError(e, { entity: "leave request", verb: "create" }),
  });

  const reviewMut = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      if (!user || !tenant) throw new Error("No user");
      await updateMutation("leave_requests", id, { status, reviewed_by: user.id }, { tenantId: tenant.id, userId: user.id });
      // Keep the generic approval engine in sync when reviewing from the list.
      if (status === "approved" || status === "rejected") {
        try { await dbRpc("close_approval_for_entity", { _entity_type: "leave", _entity_id: id, _status: status }); } catch { /* non-fatal */ }
      }
      return { id, status };
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["leave_requests"] });
      reportSaveSuccess("Leave request", result.status === "approved" ? "approved" : result.status === "rejected" ? "rejected" : "updated");
      if (result.status === "approved" && tenant && user) {
        const leave = leaves.find((l: any) => l.id === result.id);
        if (leave) {
          onLeaveApproved(tenant.id, user.id, {
            id: result.id,
            employee_id: (leave as any).employee_id,
            employee_name: (leave as any).employees?.full_name || "Unknown",
            type: (leave as any).type,
            start_date: (leave as any).start_date,
            end_date: (leave as any).end_date,
          }).catch((err) => console.warn("leave→attendance automation failed:", err));
        }
      }
    },
    onError: (e) => reportSaveError(e, { entity: "leave request", verb: "update" }),
  });

  if (isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  const pending = leaves.filter((l: any) => l.status === "pending").length;
  const approved = leaves.filter((l: any) => l.status === "approved").length;

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="time-off"
        title="Time Off"
        description="Manage leave requests & allocations"
        actions={<>
          <Button variant="outline" size="sm" onClick={() => exportToCsv("time-off", ["Employee","Type","From","To","Status"], leaves.map((l: any) => [(l as any).employees?.full_name || "", l.type, l.start_date, l.end_date, l.status]))}><Download className="h-4 w-4 mr-1" /> Export</Button>
          <Button size="sm" onClick={() => { reset(); setIsOpen(true); }}><Plus className="h-4 w-4 mr-1" /> New Request</Button>
        </>}
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[{ label: "Total Requests", value: leaves.length }, { label: "Pending", value: pending }, { label: "Approved", value: approved }, { label: "Employees", value: employees.length }].map(k => (
          <Card key={k.label}><CardContent className="pt-6"><p className="text-sm text-muted-foreground">{k.label}</p><p className="text-2xl font-bold mt-1">{k.value}</p></CardContent></Card>
        ))}
      </div>

      <PublicHolidaysPanel />

      <LeaveBalances />

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>New Leave Request</DialogTitle></DialogHeader>
          <form onSubmit={handleSubmit((d) => createMut.mutate(d))} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="leave-employee">Employee *</Label>
              <Select onValueChange={(v) => setValue("employee_id", v, { shouldValidate: true })}>
                <SelectTrigger {...fieldA11y(errors, "employee_id", "leave-employee")}><SelectValue placeholder="Select employee" /></SelectTrigger>
                <SelectContent emptyText="No employees yet — add one in HR first">{employees.map((e: any) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}</SelectContent>
              </Select>
              {errors.employee_id && <p id={errorId("leave-employee")} className="text-xs text-destructive">{errors.employee_id.message}</p>}
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="leave-type">Type</Label>
                <Select onValueChange={(v) => setValue("type", v, { shouldValidate: true })} defaultValue="annual">
                  <SelectTrigger {...fieldA11y(errors, "type", "leave-type")}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="annual">Annual</SelectItem>
                    <SelectItem value="sick">Sick</SelectItem>
                    <SelectItem value="personal">Personal</SelectItem>
                    <SelectItem value="unpaid">Unpaid</SelectItem>
                  </SelectContent>
                </Select>
                {errors.type && <p id={errorId("leave-type")} className="text-xs text-destructive">{errors.type.message}</p>}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label htmlFor="leave-start">Start Date *</Label><Input type="date" {...register("start_date")} {...fieldA11y(errors, "start_date", "leave-start")} />{errors.start_date && <p id={errorId("leave-start")} className="text-xs text-destructive">{errors.start_date.message}</p>}</div>
              <div className="space-y-2"><Label htmlFor="leave-end">End Date *</Label><Input type="date" {...register("end_date")} {...fieldA11y(errors, "end_date", "leave-end")} />{errors.end_date && <p id={errorId("leave-end")} className="text-xs text-destructive">{errors.end_date.message}</p>}</div>
            </div>
            <div className="space-y-2"><Label>Reason</Label><Textarea {...register("reason")} /></div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setIsOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createMut.isPending}>{createMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Submit</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {listed?.truncated && (
        <RowCapNotice>Showing the newest {LIST_MAX_ROWS.toLocaleString("en-AU")} leave requests only; the export covers these.</RowCapNotice>
      )}
      {leaves.length === 0 ? (
        <EmptyState icon={CalendarDays} title="No leave requests" description="Create leave requests for your team." actionLabel="New Request" onAction={() => setIsOpen(true)} />
      ) : (
        <Card className="overflow-x-auto">
          <Table>
            <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>Type</TableHead><TableHead className="hidden sm:table-cell">From</TableHead><TableHead className="hidden sm:table-cell">To</TableHead><TableHead>Status</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader>
            <TableBody>
              {leaves.map((l: any) => (
                <TableRow key={l.id}>
                  <TableCell className="font-medium">{l.employees?.full_name || "—"}</TableCell>
                  <TableCell><Badge variant="outline">{l.type}</Badge></TableCell>
                  <TableCell className="hidden sm:table-cell">{new Date(l.start_date).toLocaleDateString()}</TableCell>
                  <TableCell className="hidden sm:table-cell">{new Date(l.end_date).toLocaleDateString()}</TableCell>
                  <TableCell><Badge className={statusColors[l.status] || ""}>{l.status}</Badge></TableCell>
                  <TableCell>
                    {l.status === "pending" && (
                      <div className="flex gap-1">
                        <Button variant="ghost" size="icon" className="h-7 w-7 text-success" onClick={() => reviewMut.mutate({ id: l.id, status: "approved" })}><CheckCircle className="h-4 w-4" /></Button>
                        <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => reviewMut.mutate({ id: l.id, status: "rejected" })}><XCircle className="h-4 w-4" /></Button>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
