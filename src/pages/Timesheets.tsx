import { useState } from "react";
import { fetchAllById, fetchAllRows, LIST_MAX_ROWS, REPORT_MAX_ROWS } from "@/lib/paged-query";
import { RowCapNotice } from "@/components/RowCapNotice";
import { Plus, Loader2, Clock, Download, Trash2, FileText } from "lucide-react";
import { generateInvoicesFromTimesheets } from "@/lib/automations/timesheets-finance";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { insertMutation } from "@/lib/migrate-mutation";
import { migrateMutation } from "@/lib/migrate-mutation";
import { exportToCsv } from "@/lib/export-csv";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DataTable, Column } from "@/components/DataTable";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { reportSaveError, reportSaveSuccess, fieldA11y, errorId } from "@/lib/form-feedback";
import { format } from "date-fns";
import { ModuleHeader } from "@/components/ModuleHeader";

const schema = z.object({
  description: z.string().min(1, "Description is required"),
  hours: z.coerce.number().min(0.1, "Must be at least 0.1h"),
  date: z.string().min(1, "Date is required"),
  projectId: z.string().optional(),
  taskId: z.string().optional(),
  employeeId: z.string().optional(),
  isBillable: z.boolean().optional(),
});
type FormData = z.infer<typeof schema>;

export default function Timesheets() {
  const [isOpen, setIsOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [invoicing, setInvoicing] = useState(false);
  const [rateOpen, setRateOpen] = useState(false);
  const [billRate, setBillRate] = useState("");
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const { register, handleSubmit, reset, setValue, formState: { errors } } = useForm<z.input<typeof schema>, unknown, FormData>({
    resolver: zodResolver(schema),
    defaultValues: { isBillable: false, date: format(new Date(), "yyyy-MM-dd") },
  });

  const { data: listed, isLoading } = useQuery({
    queryKey: ["timesheets", "list"],
    queryFn: () =>
      // the newest LIST_MAX_ROWS, a page at a time: the data API returns at most 1,000 rows a request (SEC4)
      fetchAllRows<any>((from, to) => supabase
        .from("timesheets")
        .select("*, projects(name), tasks(title), employees(full_name)")
        .eq("tenant_id", tenant!.id)
        .order("date", { ascending: false })
        .order("id")
        .range(from, to), { max: LIST_MAX_ROWS, overMax: "truncate" }),
    enabled: !!tenant,
  });
  const entries = listed?.rows ?? [];

  // Every billable entry not yet invoiced, whatever the list shows: invoicing must not leave older time behind.
  const { data: openBillable = [] } = useQuery({
    queryKey: ["timesheets", "open-billable"],
    queryFn: async () => (await fetchAllById<{ id: string; hours: number }>(() => supabase
      .from("timesheets")
      .select("id, hours")
      .eq("tenant_id", tenant!.id)
      .eq("is_billable", true)
      .eq("invoiced", false), { max: REPORT_MAX_ROWS, hint: "invoice the time in smaller batches" })).rows,
    enabled: !!tenant,
  });

  const { data: projects = [] } = useQuery({
    queryKey: ["projects_list"],
    queryFn: async () => {
      const { data, error } = await supabase.from("projects").select("id, name").is("deleted_at", null).order("name");
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenant,
  });

  const { data: employees = [] } = useQuery({
    queryKey: ["employees_list"],
    queryFn: async () => {
      const { data, error } = await supabase.from("employees").select("id, full_name").is("deleted_at", null).eq("is_active", true).order("full_name");
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenant,
  });

  const createMutation = useMutation({
    mutationFn: async (d: FormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await insertMutation("timesheets", {
        tenant_id: tenant.id,
        description: d.description,
        hours: d.hours,
        date: d.date,
        project_id: d.projectId || null,
        task_id: d.taskId || null,
        employee_id: d.employeeId || null,
        is_billable: d.isBillable ?? false,
        created_by: user.id,
      }, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["timesheets"] });
      setIsOpen(false);
      reset();
      reportSaveSuccess("Timesheet entry", "added");
    },
    onError: (e) => reportSaveError(e, { entity: "timesheet entry", verb: "save" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      // An invoiced entry cannot be deleted (its invoice holds it; row level security leaves it in place, SEC19). Ask
      // for exactly the deleted row back: when nothing was deleted the request itself fails (PGRST116), before the
      // mutation chokepoint records a deletion, and the screen says so rather than report a delete that did not happen.
      try {
        await migrateMutation("timesheets", "delete", {}, { id, tenantId: tenant.id, userId: user.id, select: "id", single: true });
      } catch (e: any) {
        if (e?.code === "PGRST116") {
          throw new Error("This entry was not deleted: it is invoiced, or it is already gone. Refresh the list.");
        }
        throw e;
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["timesheets"] });
      setDeletingId(null);
      reportSaveSuccess("Timesheet entry", "deleted");
    },
    onError: (e) => {
      // the list may be out of date (the entry invoiced or deleted elsewhere): read it again
      queryClient.invalidateQueries({ queryKey: ["timesheets"] });
      reportSaveError(e, { entity: "timesheet entry", verb: "delete" });
    },
  });

  const totalHours = entries.reduce((sum: number, e: any) => sum + Number(e.hours), 0);
  const billableHours = entries.filter((e: any) => e.is_billable).reduce((sum: number, e: any) => sum + Number(e.hours), 0);

  const columns: Column<any>[] = [
    { key: "date", label: "Date", render: (r) => format(new Date(r.date), "MMM dd, yyyy") },
    { key: "description", label: "Description" },
    { key: "hours", label: "Hours", render: (r) => <Badge variant="secondary">{Number(r.hours).toFixed(1)}h</Badge> },
    { key: "project", label: "Project", render: (r) => r.projects?.name || "—" },
    { key: "task", label: "Task", render: (r) => r.tasks?.title || "—" },
    { key: "employee", label: "Employee", render: (r) => r.employees?.full_name || "—" },
    { key: "billable", label: "Billable", render: (r) => r.invoiced ? <Badge variant="secondary">Invoiced</Badge> : r.is_billable ? <Badge className="bg-success/10 text-success">Yes</Badge> : <Badge variant="outline">No</Badge> },
    {
      // an invoiced entry is held by its invoice: it cannot be deleted
      key: "actions", label: "", render: (r) => r.invoiced ? null : (
        <Button variant="ghost" size="icon" aria-label="Delete entry" onClick={() => setDeletingId(r.id)}>
          <Trash2 className="h-4 w-4 text-destructive" />
        </Button>
      ),
    },
  ];

  const openBillableHours = openBillable.reduce((sum: number, e: any) => sum + Number(e.hours || 0), 0);

  const runInvoicing = async () => {
    if (!tenant || !user || invoicing) return;
    const rate = Number(billRate);
    if (!(rate > 0)) { toast.error("Enter the hourly rate to bill"); return; }
    setInvoicing(true);
    try {
      // one server-side transaction (SEC18): either every invoice is created with its entries marked, or it throws
      // with the reason and nothing was invoiced
      const res = await generateInvoicesFromTimesheets(tenant.id, user.id, openBillable.map((e: any) => e.id), rate);
      if (res.created.length > 0) {
        toast.success(`${res.created.length} invoice(s) created from billable time`, {
          description: res.created.map((c) => `${c.invoice_number}: ${c.projectName} (${c.hours}h)`).join(", "),
          action: { label: "View", onClick: () => (window.location.href = "/finance") },
        });
      }
      if (res.remaining > 0) {
        // a run invoices at most ENTRIES_PER_RUN entries (SEC4); the rest wait for the next one
        toast.info(`${res.remaining.toLocaleString("en-AU")} more billable entr${res.remaining === 1 ? "y" : "ies"} to invoice: choose Invoice Billable again`, { duration: 15000 });
      }
      if (res.created.length === 0 && res.remaining === 0) toast.info("No billable time left to invoice");
      if (res.remaining === 0) { setRateOpen(false); setBillRate(""); }
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to generate invoices", { duration: 15000 });
    } finally {
      // read the entries again either way: a refusal may mean another run billed some of them
      queryClient.invalidateQueries({ queryKey: ["timesheets"] });
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      setInvoicing(false);
    }
  };

  const handleExport = () => {
    const headers = ["Date", "Description", "Hours", "Project", "Employee", "Billable", "Invoiced"];
    const rows = entries.map((e: any) => [e.date, e.description, String(e.hours), e.projects?.name || "", e.employees?.full_name || "", e.is_billable ? "Yes" : "No", e.invoiced ? "Yes" : "No"]);
    exportToCsv("timesheets", headers, rows);
  };

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="timesheets"
        title="Timesheets"
        description="Track time spent on projects & tasks"
        actions={<>
          <Button variant="outline" size="sm" disabled={openBillableHours === 0 || invoicing}
            onClick={() => {
              if (openBillable.length === 0) { toast.info("No billable time left to invoice"); return; }
              setRateOpen(true);
            }}>
            <FileText className="mr-2 h-4 w-4" /> {invoicing ? "Invoicing…" : "Invoice Billable"}
          </Button>
          <Button variant="outline" size="sm" onClick={handleExport}>
            <Download className="mr-2 h-4 w-4" /> Export
          </Button>
          <Button onClick={() => { reset(); setIsOpen(true); }}>
            <Plus className="mr-2 h-4 w-4" /> Log Time
          </Button>
        </>}
      />

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-lg border bg-card p-4">
          <p className="text-sm text-muted-foreground">Total Hours</p>
          <p className="text-2xl font-bold">{totalHours.toFixed(1)}h</p>
        </div>
        <div className="rounded-lg border bg-card p-4">
          <p className="text-sm text-muted-foreground">Billable Hours</p>
          <p className="text-2xl font-bold text-success">{billableHours.toFixed(1)}h</p>
        </div>
        <div className="rounded-lg border bg-card p-4">
          <p className="text-sm text-muted-foreground">Entries</p>
          <p className="text-2xl font-bold">{entries.length}</p>
        </div>
      </div>

      {listed?.truncated && (
        <RowCapNotice>
          Showing the newest {LIST_MAX_ROWS.toLocaleString("en-AU")} entries only. The totals and the export cover
          these; invoicing covers every billable entry not yet invoiced.
        </RowCapNotice>
      )}

      {isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
      ) : entries.length === 0 ? (
        <EmptyState icon={Clock} title="No timesheet entries" description="Start logging time on your projects." actionLabel="Log Time" onAction={() => setIsOpen(true)} />
      ) : (
        <DataTable data={entries} columns={columns} searchKeys={["description"]} />
      )}

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Log Time</DialogTitle></DialogHeader>
          <form onSubmit={handleSubmit((d) => createMutation.mutate(d))} className="space-y-4">
            <div>
              <Label htmlFor="ts-description">Description *</Label>
              <Input {...register("description")} {...fieldA11y(errors, "description", "ts-description")} />
              {errors.description && <p id={errorId("ts-description")} className="text-xs text-destructive">{errors.description.message}</p>}
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="ts-hours">Hours *</Label>
                <Input type="number" min="0" step="0.1" {...register("hours")} {...fieldA11y(errors, "hours", "ts-hours")} />
                {errors.hours && <p id={errorId("ts-hours")} className="text-xs text-destructive">{errors.hours.message}</p>}
              </div>
              <div>
                <Label htmlFor="ts-date">Date *</Label>
                <Input type="date" {...register("date")} {...fieldA11y(errors, "date", "ts-date")} />
                {errors.date && <p id={errorId("ts-date")} className="text-xs text-destructive">{errors.date.message}</p>}
              </div>
            </div>
            <div>
              <Label>Project</Label>
              <Select onValueChange={(v) => setValue("projectId", v)}>
                <SelectTrigger><SelectValue placeholder="Select project" /></SelectTrigger>
                <SelectContent emptyText="No projects yet — create one in Projects first">
                  {projects.map((p: any) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Employee</Label>
              <Select onValueChange={(v) => setValue("employeeId", v)}>
                <SelectTrigger><SelectValue placeholder="Select employee" /></SelectTrigger>
                <SelectContent emptyText="No active employees yet — add one in HR first">
                  {employees.map((e: any) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox id="billable" onCheckedChange={(v) => setValue("isBillable", !!v)} />
              <Label htmlFor="billable">Billable</Label>
            </div>
            <Button type="submit" className="w-full" disabled={createMutation.isPending}>
              {createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Save Entry
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={rateOpen} onOpenChange={(o) => { if (!invoicing) setRateOpen(o); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Invoice billable time</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {openBillable.length} billable entr{openBillable.length === 1 ? "y" : "ies"} not yet invoiced ({openBillableHours.toFixed(2)}h). One draft invoice is created per project.
            </p>
            <div className="space-y-1">
              <Label htmlFor="ts-bill-rate">Hourly rate to bill ($, ex GST)</Label>
              <Input id="ts-bill-rate" type="number" min="0.01" step="0.01" value={billRate} onChange={(e) => setBillRate(e.target.value)} placeholder="e.g. 95.00" />
            </div>
            {Number(billRate) > 0 && (
              <p className="text-sm">Total: <span className="font-semibold">${(openBillableHours * Number(billRate)).toFixed(2)}</span></p>
            )}
            <Button className="w-full" onClick={runInvoicing} disabled={invoicing || !(Number(billRate) > 0)}>
              {invoicing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Create invoices
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deletingId} onOpenChange={() => setDeletingId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete entry?</AlertDialogTitle>
            <AlertDialogDescription>This action cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => deletingId && deleteMutation.mutate(deletingId)}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}