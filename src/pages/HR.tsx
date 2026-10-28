import { useState } from "react";
import { Link } from "react-router-dom";
import { Plus, Loader2, Users, Download, Trash2, CheckCircle, XCircle, Pencil } from "lucide-react";
import { exportToCsv } from "@/lib/export-csv";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { insertMutation, updateMutation as updateMut, softDeleteMutation } from "@/lib/migrate-mutation";
import { useAuth } from "@/contexts/AuthContext";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DataTable, Column } from "@/components/DataTable";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { reportSaveError, reportSaveSuccess, fieldA11y, errorId, isValidAuPhone } from "@/lib/form-feedback";
import { isDemo, DEMO_EMPLOYEES, DEMO_LEAVES } from "@/lib/demo-data";
import { WorkerMobileInviteButton } from "@/components/employees/WorkerMobileInviteButton";
import { ModuleHeader } from "@/components/ModuleHeader";

const employeeSchema = z.object({
  fullName: z.string().trim().min(2, "Full name is required"),
  email: z.string().trim().email("Enter a valid email address").optional().or(z.literal("")),
  phone: z.string().trim().refine((v) => !v || isValidAuPhone(v), "Enter a valid Australian phone number (e.g. 0412 345 678)").optional(),
  department: z.string().optional(),
  position: z.string().optional(),
  salary: z.coerce.number().min(0, "Salary cannot be negative").optional(),
});
type EmployeeFormData = z.infer<typeof employeeSchema>;

const leaveStatusColors: Record<string, string> = {
  pending: "bg-warning/10 text-warning-emphasis",
  approved: "bg-success/10 text-success",
  rejected: "bg-destructive/10 text-destructive",
};

export default function HR() {
  const [isOpen, setIsOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const { register, handleSubmit, reset, setValue, formState: { errors } } = useForm<z.input<typeof employeeSchema>, unknown, EmployeeFormData>({ resolver: zodResolver(employeeSchema) });
  const demo = isDemo();

  const { data: dbEmployees = [], isLoading } = useQuery({
    queryKey: ["employees"],
    queryFn: async () => { const { data, error } = await supabase.from("employees").select("*").is("deleted_at", null).order("full_name").limit(50); if (error) throw error; return data; },
    enabled: !!tenant && !demo,
    staleTime: 30_000,
  });

  const { data: dbLeaves = [] } = useQuery({
    queryKey: ["leave_requests"],
    queryFn: async () => { const { data, error } = await supabase.from("leave_requests").select("*, employees(full_name)").order("created_at", { ascending: false }).limit(50); if (error) throw error; return data; },
    enabled: !!tenant && !demo,
    staleTime: 30_000,
  });

  const employees = demo ? DEMO_EMPLOYEES : dbEmployees;
  const leaves = demo ? DEMO_LEAVES : dbLeaves;

  const createMutation = useMutation({
    mutationFn: async (data: EmployeeFormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      const emp = await insertMutation<{ id: string }>("employees", {
        tenant_id: tenant.id, full_name: data.fullName, email: data.email || null,
        phone: data.phone || null, department: data.department || null,
        position: data.position || null, salary: data.salary || null,
      }, { select: "id", single: true, tenantId: tenant.id, userId: user.id });
      triggerWorkflow("employee_added", tenant.id, { id: emp.id, full_name: data.fullName }, user.id);
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["employees"] }); closeDialog(); reportSaveSuccess("Employee", "added"); },
    onError: (e) => reportSaveError(e, { entity: "employee", verb: "add" }),
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: EmployeeFormData }) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await updateMut("employees", id, {
        full_name: data.fullName, email: data.email || null, phone: data.phone || null,
        department: data.department || null, position: data.position || null, salary: data.salary || null,
      }, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["employees"] }); closeDialog(); reportSaveSuccess("Employee", "updated"); },
    onError: (e) => reportSaveError(e, { entity: "employee", verb: "update" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await softDeleteMutation("employees", id, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["employees"] }); setDeletingId(null); reportSaveSuccess("Employee", "removed"); },
    onError: (e) => reportSaveError(e, { entity: "employee", verb: "remove" }),
  });

  const updateLeaveMutation = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await updateMut("leave_requests", id, { status: status as any, reviewed_by: user.id }, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["leave_requests"] }); reportSaveSuccess("Leave request", "updated"); },
    onError: (e) => reportSaveError(e, { entity: "leave request", verb: "update" }),
  });

  const closeDialog = () => { setIsOpen(false); setEditing(null); reset(); };

  const openEdit = (emp: any) => {
    setEditing(emp);
    setValue("fullName", emp.full_name);
    setValue("email", emp.email || "");
    setValue("phone", emp.phone || "");
    setValue("department", emp.department || "");
    setValue("position", emp.position || "");
    setValue("salary", emp.salary || 0);
    setIsOpen(true);
  };

  const openCreate = () => { setEditing(null); reset(); setIsOpen(true); };

  if (!demo && isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;
  const departments = [...new Set(employees.map((e: any) => e.department).filter(Boolean))];

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="hr"
        title="HR"
        description="Employees, leaves & payroll"
        actions={<>
          <Button variant="outline" size="sm" onClick={() => {
            if (employees.length === 0) return;
            exportToCsv("employees", ["Name", "Department", "Position", "Email", "Status"],
              employees.map((e: any) => [e.full_name, e.department || "", e.position || "", e.email || "", e.is_active ? "Active" : "Inactive"]));
          }}><Download className="h-4 w-4 mr-1" /> Export</Button>
          {!demo && <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> Add Employee</Button>}
        </>}
      />

      <Dialog open={isOpen} onOpenChange={(open) => { if (!open) closeDialog(); else setIsOpen(true); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{editing ? "Edit Employee" : "Add Employee"}</DialogTitle></DialogHeader>
          <form onSubmit={handleSubmit((d) => editing ? updateMutation.mutate({ id: editing.id, data: d }) : createMutation.mutate(d))} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2"><Label htmlFor="emp-fullName">Full Name *</Label><Input {...register("fullName")} {...fieldA11y(errors, "fullName", "emp-fullName")} />{errors.fullName && <p id={errorId("emp-fullName")} className="text-xs text-destructive">{errors.fullName.message}</p>}</div>
              <div className="space-y-2"><Label htmlFor="emp-email">Email</Label><Input type="email" {...register("email")} {...fieldA11y(errors, "email", "emp-email")} />{errors.email && <p id={errorId("emp-email")} className="text-xs text-destructive">{errors.email.message}</p>}</div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Department</Label><Input placeholder="Engineering" {...register("department")} /></div>
              <div className="space-y-2"><Label>Position</Label><Input placeholder="Software Engineer" {...register("position")} /></div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2"><Label htmlFor="emp-phone">Phone</Label><Input placeholder="0412 345 678" {...register("phone")} {...fieldA11y(errors, "phone", "emp-phone")} />{errors.phone && <p id={errorId("emp-phone")} className="text-xs text-destructive">{errors.phone.message}</p>}</div>
              <div className="space-y-2"><Label htmlFor="emp-salary">Salary ($)</Label><Input type="number" min="0" step="100" {...register("salary")} {...fieldA11y(errors, "salary", "emp-salary")} />{errors.salary && <p id={errorId("emp-salary")} className="text-xs text-destructive">{errors.salary.message}</p>}</div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={closeDialog}>Cancel</Button>
              <Button type="submit" disabled={createMutation.isPending || updateMutation.isPending}>
                {(createMutation.isPending || updateMutation.isPending) && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {editing ? "Save" : "Add"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deletingId} onOpenChange={(open) => !open && setDeletingId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Remove employee?</AlertDialogTitle><AlertDialogDescription>This will soft-delete the employee record.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => deletingId && deleteMutation.mutate(deletingId)}>Remove</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {employees.length === 0 ? (
        <EmptyState icon={Users} title="No employees yet" description="Add your team members to manage departments, track leave requests, and handle payroll." actionLabel="Add First Employee" onAction={openCreate} />
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              { label: "Total Employees", value: employees.length },
              { label: "Departments", value: departments.length },
              { label: "Pending Leaves", value: leaves.filter((l: any) => l.status === "pending").length },
              { label: "Active", value: employees.filter((e: any) => e.is_active).length },
            ].map((kpi) => (
              <Card key={kpi.label}><CardContent className="pt-6"><p className="text-sm text-muted-foreground">{kpi.label}</p><p className="text-2xl font-bold mt-1">{kpi.value}</p></CardContent></Card>
            ))}
          </div>

          <Tabs defaultValue="employees">
            <TabsList className="w-full sm:w-auto"><TabsTrigger value="employees">Employees</TabsTrigger><TabsTrigger value="leaves">Leave Requests</TabsTrigger></TabsList>
            <TabsContent value="employees">
              <DataTable
                data={employees}
                searchPlaceholder="Search employees..."
                searchKeys={["full_name", "email", "department"]}
                filterKey="department"
                filterLabel="Department"
                filterOptions={departments.map((d) => ({ label: d as string, value: d as string }))}
                columns={[
                  { key: "full_name", label: "Name", sortable: true, render: (row: any) => demo ? <span className="font-medium">{row.full_name}</span> : <Link to={`/hr/employees/${row.id}`} className="font-medium text-primary hover:underline">{row.full_name}</Link> },
                  { key: "department", label: "Department", sortable: true, className: "hidden sm:table-cell", render: (row: any) => row.department || "—" },
                  { key: "position", label: "Position", sortable: true, className: "hidden md:table-cell", render: (row: any) => row.position || "—" },
                  { key: "email", label: "Email", className: "hidden lg:table-cell text-muted-foreground", render: (row: any) => row.email || "—" },
                  { key: "is_active", label: "Status", sortable: true, render: (row: any) => <Badge variant={row.is_active ? "secondary" : "outline"}>{row.is_active ? "Active" : "Inactive"}</Badge> },
                  {
                    key: "actions", label: "", render: (row: any) => demo ? null : (
                      <div className="flex items-center gap-1 flex-wrap justify-end">
                        <WorkerMobileInviteButton employeeId={row.id} employeeEmail={row.email} />
                        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEdit(row)}><Pencil className="h-3 w-3" /></Button>
                        <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setDeletingId(row.id)}><Trash2 className="h-3 w-3" /></Button>
                      </div>
                    ),
                  },
                ] as Column<any>[]}
              />
            </TabsContent>
            <TabsContent value="leaves">
              <Card className="overflow-x-auto">
                <Table>
                  <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>Type</TableHead><TableHead className="hidden sm:table-cell">From</TableHead><TableHead className="hidden sm:table-cell">To</TableHead><TableHead>Status</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {leaves.length === 0 ? (
                      <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-8">No leave requests</TableCell></TableRow>
                    ) : leaves.map((l: any) => (
                      <TableRow key={l.id} className="data-table-row">
                        <TableCell className="font-medium">{l.employees?.full_name || "—"}</TableCell>
                        <TableCell><Badge variant="outline">{l.type}</Badge></TableCell>
                        <TableCell className="hidden sm:table-cell">{new Date(l.start_date).toLocaleDateString()}</TableCell>
                        <TableCell className="hidden sm:table-cell">{new Date(l.end_date).toLocaleDateString()}</TableCell>
                        <TableCell><Badge className={leaveStatusColors[l.status] || ""}>{l.status}</Badge></TableCell>
                        <TableCell>
                          {!demo && l.status === "pending" && (
                            <div className="flex items-center gap-1">
                              <Button variant="ghost" size="icon" className="h-7 w-7 text-success" onClick={() => updateLeaveMutation.mutate({ id: l.id, status: "approved" })} aria-label="Approve leave request"><CheckCircle className="h-4 w-4" /></Button>
                              <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => updateLeaveMutation.mutate({ id: l.id, status: "rejected" })} aria-label="Reject leave request"><XCircle className="h-4 w-4" /></Button>
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Card>
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}
