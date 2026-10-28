import { useState } from "react";
import { Plus, Loader2, CreditCard, Download, Trash2, CheckCircle, XCircle } from "lucide-react";
import { onExpenseApproved } from "@/lib/automations/expenses-finance";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantSettings } from "@/hooks/use-tenant-settings";
import { insertMutation, updateMutation, migrateMutation } from "@/lib/migrate-mutation";
import { exportToCsv } from "@/lib/export-csv";
import { exportRows } from "@/lib/report-export";
import { startApproval } from "@/lib/approval-engine";
import { recordAiFeedback } from "@/lib/ai-learning";
import { dbRpc } from "@/integrations/supabase/db";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DataTable, Column } from "@/components/DataTable";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";
import { reportSaveError, reportSaveSuccess, fieldA11y, errorId } from "@/lib/form-feedback";
import { format } from "date-fns";
import { ModuleHeader } from "@/components/ModuleHeader";

const CATEGORIES = ["km_reimbursement", "participant_activity", "travel", "meals", "supplies", "phone_data", "equipment", "software", "training", "other"] as const;
const catLabel = (c: string) => ({ km_reimbursement: "KM reimbursement", participant_activity: "Participant activity", phone_data: "Phone / data" } as Record<string, string>)[c] || c.replace(/_/g, " ").replace(/^\w/, (m) => m.toUpperCase());

// Tiered approval: under $50 auto-approves; $50–500 needs coordinator; over $500 needs finance.
function approvalTier(amount: number): { tier: "auto" | "coordinator" | "finance"; status: "approved" | "submitted" } {
  if (amount < 50) return { tier: "auto", status: "approved" };
  if (amount <= 500) return { tier: "coordinator", status: "submitted" };
  return { tier: "finance", status: "submitted" };
}

const statusColors: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  submitted: "bg-info/10 text-info",
  approved: "bg-success/10 text-success",
  rejected: "bg-destructive/10 text-destructive",
  posted: "bg-primary/10 text-primary",
};

const schema = z.object({
  description: z.string().min(1, "Description is required"),
  amount: z.coerce.number().min(0.01, "Amount must be positive"),
  category: z.enum(CATEGORIES).default("other"),
  expenseDate: z.string().min(1, "Date is required"),
  employeeId: z.string().optional(),
  notes: z.string().optional(),
});
type FormData = z.infer<typeof schema>;

export default function Expenses() {
  const [isOpen, setIsOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [scanning, setScanning] = useState(false);
  const [ocrNote, setOcrNote] = useState<string | null>(null);
  // What the receipt scan pre-filled (null when the form was filled manually) — for the AI learning loop.
  const [extracted, setExtracted] = useState<{ amount?: number; date?: string; merchant?: string; category?: string; confidence: number | null } | null>(null);
  const { tenant, user } = useAuth();
  const { formatCurrency } = useTenantSettings();
  const queryClient = useQueryClient();
  const { register, handleSubmit, reset, setValue, formState: { errors } } = useForm<z.input<typeof schema>, unknown, FormData>({
    resolver: zodResolver(schema),
    defaultValues: { category: "other", expenseDate: format(new Date(), "yyyy-MM-dd") },
  });

  const { data: expenses = [], isLoading } = useQuery({
    queryKey: ["expenses"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("expenses")
        .select("*, employees(full_name)")
        .order("expense_date", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data;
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

  // Scan a receipt photo: OCR pre-fills the form (falls back to manual entry gracefully).
  const onReceiptSelect = async (file: File | null) => {
    setReceiptFile(file);
    setOcrNote(null);
    setExtracted(null);
    if (!file) return;
    setScanning(true);
    try {
      const b64 = await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(",")[1] || "");
        r.onerror = rej;
        r.readAsDataURL(file);
      });
      const { data } = await supabase.functions.invoke("extract-receipt", { body: { image_base64: b64, mime: file.type || "image/jpeg" } });
      if (data?.available === false) { setOcrNote("AI receipt scan isn't enabled here — fill the fields manually (receipt still attaches)."); return; }
      const ex = (data as any)?.extracted;
      if (!ex) { setOcrNote("Couldn't read the receipt — fill the fields manually."); return; }
      if (ex.amount != null) setValue("amount", Number(ex.amount));
      if (ex.date) setValue("expenseDate", ex.date);
      if (ex.merchant) setValue("description", String(ex.merchant));
      if (ex.category) setValue("category", ex.category);
      setExtracted({
        amount: ex.amount != null ? Number(ex.amount) : undefined,
        date: ex.date || undefined,
        merchant: ex.merchant ? String(ex.merchant) : undefined,
        category: ex.category || undefined,
        confidence: typeof ex.confidence === "number" ? ex.confidence : null,
      });
      setOcrNote(`Pre-filled from receipt${ex.confidence != null ? ` (confidence ${Math.round(ex.confidence * 100)}%)` : ""} — please check the values.`);
    } catch {
      setOcrNote("Receipt scan failed — fill the fields manually.");
    } finally {
      setScanning(false);
    }
  };

  const createMutation = useMutation({
    mutationFn: async (d: FormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      let receipt_path: string | null = null;
      if (receiptFile) {
        const path = `${tenant.id}/receipts/${Date.now()}-${receiptFile.name.replace(/[^\w.-]/g, "_")}`;
        const { error: upErr } = await supabase.storage.from("files").upload(path, receiptFile);
        if (!upErr) receipt_path = path;
      }
      const { tier, status } = approvalTier(Number(d.amount));
      const row: any = {
        tenant_id: tenant.id,
        description: d.description,
        amount: d.amount,
        category: d.category,
        expense_date: d.expenseDate,
        employee_id: d.employeeId || null,
        notes: d.notes || null,
        created_by: user.id,
        status,
        approval_tier: tier,
        receipt_path,
      };
      if (status === "approved") { row.approved_by = user.id; row.approved_at = new Date().toISOString(); }
      const created = await insertMutation<{ id: string }>("expenses", row, { select: "id", single: true, tenantId: tenant.id, userId: user.id });
      // Route items needing approval through the generic engine (SLA + audit + unified inbox).
      // No-ops if no 'expense' workflow is configured; the list approve/reject still works.
      if (status === "submitted" && created?.id) {
        // Pass the amount so conditional amount-gated steps route to the right approver tier.
        try { await startApproval("expense", created.id, `Expense $${Number(d.amount).toFixed(2)} — ${d.description} (${tier} tier)`, Number(d.amount)); } catch { /* non-fatal */ }
      }
      // AI learning loop: record whether the receipt-scan pre-fill was accepted as-is or corrected.
      if (extracted) {
        const changes: string[] = [];
        if (extracted.amount != null && Number(d.amount) !== extracted.amount) changes.push(`amount: ${extracted.amount} -> ${d.amount}`);
        if (extracted.date && d.expenseDate !== extracted.date) changes.push(`date: ${extracted.date} -> ${d.expenseDate}`);
        if (extracted.merchant && d.description !== extracted.merchant) changes.push(`merchant: ${extracted.merchant} -> ${d.description}`);
        if (extracted.category && d.category !== extracted.category) changes.push(`category: ${extracted.category} -> ${d.category}`);
        recordAiFeedback("receipt_extraction", changes.length ? "corrected" : "approved", {
          confidence: extracted.confidence,
          notes: changes.length ? changes.join("; ") : null,
          refId: created?.id ?? null,
        }).catch(() => { /* non-fatal */ });
      }
      return { tier, status };
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["expenses"] });
      setIsOpen(false);
      reset();
      setReceiptFile(null);
      setOcrNote(null);
      setExtracted(null);
      toast.success(res.status === "approved" ? "Expense auto-approved (under $50)" : `Expense submitted for ${res.tier} approval`);
    },
    onError: (e) => reportSaveError(e, { entity: "expense", verb: "submit" }),
  });

  const updateStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      const payload: any = { status, updated_at: new Date().toISOString() };
      if (status === "approved") {
        payload.approved_by = user.id;
        payload.approved_at = new Date().toISOString();
      }
      await updateMutation("expenses", id, payload, { tenantId: tenant.id, userId: user.id });
      // Keep the generic approval engine in sync when approving/rejecting from the list.
      if (status === "approved" || status === "rejected") {
        try { await dbRpc("close_approval_for_entity", { _entity_type: "expense", _entity_id: id, _status: status }); } catch { /* non-fatal */ }
      }
      return { id, status };
    },
    onSuccess: async (result) => {
      queryClient.invalidateQueries({ queryKey: ["expenses"] });
      toast.success("Status updated");

      if (result.status === "approved" && tenant && user) {
        const expense = expenses.find((e: any) => e.id === result.id);
        if (expense) {
          await onExpenseApproved(tenant.id, user.id, {
            id: expense.id,
            description: expense.description,
            amount: Number(expense.amount),
            employee_id: expense.employee_id,
            category: expense.category,
          });
          queryClient.invalidateQueries({ queryKey: ["invoices"] });
        }
      }
    },
    onError: (e) => reportSaveError(e, { entity: "expense", verb: "update" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await migrateMutation("expenses", "delete", {}, { id, tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["expenses"] });
      setDeletingId(null);
      reportSaveSuccess("Expense", "deleted");
    },
    onError: (e) => reportSaveError(e, { entity: "expense", verb: "delete" }),
  });

  const totalAmount = expenses.reduce((s: number, e: any) => s + Number(e.amount), 0);
  const approvedAmount = expenses.filter((e: any) => e.status === "approved" || e.status === "posted").reduce((s: number, e: any) => s + Number(e.amount), 0);
  const pendingCount = expenses.filter((e: any) => e.status === "submitted").length;

  const columns: Column<any>[] = [
    { key: "expense_date", label: "Date", render: (r) => format(new Date(r.expense_date), "MMM dd, yyyy") },
    { key: "description", label: "Description" },
    { key: "amount", label: "Amount", render: (r) => formatCurrency(Number(r.amount)) },
    { key: "category", label: "Category", render: (r) => <Badge variant="outline">{catLabel(r.category)}</Badge> },
    { key: "employee", label: "Employee", render: (r) => r.employees?.full_name || "—" },
    { key: "status", label: "Status", render: (r) => <Badge className={statusColors[r.status]}>{r.status}</Badge> },
    {
      key: "actions", label: "", render: (r) => (
        <TooltipProvider>
          <div className="flex gap-1">
            {r.status === "draft" && (
              <Tooltip><TooltipTrigger asChild>
                <Button variant="ghost" size="icon" onClick={() => updateStatus.mutate({ id: r.id, status: "submitted" })}>
                  <CheckCircle className="h-4 w-4 text-info" />
                </Button>
              </TooltipTrigger><TooltipContent>Submit</TooltipContent></Tooltip>
            )}
            {r.status === "submitted" && (
              <>
                <Tooltip><TooltipTrigger asChild>
                  <Button variant="ghost" size="icon" onClick={() => updateStatus.mutate({ id: r.id, status: "approved" })}>
                    <CheckCircle className="h-4 w-4 text-success" />
                  </Button>
                </TooltipTrigger><TooltipContent>Approve</TooltipContent></Tooltip>
                <Tooltip><TooltipTrigger asChild>
                  <Button variant="ghost" size="icon" onClick={() => updateStatus.mutate({ id: r.id, status: "rejected" })}>
                    <XCircle className="h-4 w-4 text-destructive" />
                  </Button>
                </TooltipTrigger><TooltipContent>Reject</TooltipContent></Tooltip>
              </>
            )}
            {r.status === "approved" && (
              <Tooltip><TooltipTrigger asChild>
                <Button variant="ghost" size="icon" onClick={() => updateStatus.mutate({ id: r.id, status: "posted" })}>
                  <CheckCircle className="h-4 w-4 text-primary" />
                </Button>
              </TooltipTrigger><TooltipContent>Post to Accounting</TooltipContent></Tooltip>
            )}
            <Button variant="ghost" size="icon" onClick={() => setDeletingId(r.id)}>
              <Trash2 className="h-4 w-4 text-destructive" />
            </Button>
          </div>
        </TooltipProvider>
      ),
    },
  ];

  const handleExport = () => {
    const headers = ["Date", "Description", "Amount", "Category", "Status", "Employee"];
    const rows = expenses.map((e: any) => [e.expense_date, e.description, String(e.amount), e.category, e.status, e.employees?.full_name || ""]);
    exportToCsv("expenses", headers, rows);
  };

  // Payroll-ready bulk export (approved + posted) as XLSX.
  const handlePayrollExport = () => {
    const rows = expenses
      .filter((e: any) => e.status === "approved" || e.status === "posted")
      .map((e: any) => ({
        date: e.expense_date, employee: e.employees?.full_name || "", description: e.description,
        category: catLabel(e.category), amount: Number(e.amount), status: e.status, tier: e.approval_tier || "",
      }));
    if (!rows.length) { toast.info("No approved expenses to export"); return; }
    exportRows(rows as Record<string, unknown>[], "expenses-payroll", "xlsx");
  };

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="expenses"
        title="Expenses"
        description="Submit, validate & track employee expenses"
        actions={<>
          <Button variant="outline" size="sm" onClick={handleExport}>
            <Download className="mr-2 h-4 w-4" /> Export
          </Button>
          <Button variant="outline" size="sm" onClick={handlePayrollExport}>
            <Download className="mr-2 h-4 w-4" /> Payroll (XLSX)
          </Button>
          <Button onClick={() => { reset(); setIsOpen(true); }}>
            <Plus className="mr-2 h-4 w-4" /> New Expense
          </Button>
        </>}
      />

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-lg border bg-card p-4">
          <p className="text-sm text-muted-foreground">Total Expenses</p>
          <p className="text-2xl font-bold">{formatCurrency(totalAmount)}</p>
        </div>
        <div className="rounded-lg border bg-card p-4">
          <p className="text-sm text-muted-foreground">Approved</p>
          <p className="text-2xl font-bold text-success">{formatCurrency(approvedAmount)}</p>
        </div>
        <div className="rounded-lg border bg-card p-4">
          <p className="text-sm text-muted-foreground">Pending Review</p>
          <p className="text-2xl font-bold">{pendingCount}</p>
        </div>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
      ) : expenses.length === 0 ? (
        <EmptyState icon={CreditCard} title="No expenses" description="Start tracking employee expenses." actionLabel="New Expense" onAction={() => setIsOpen(true)} />
      ) : (
        <DataTable data={expenses} columns={columns} searchKeys={["description"]} />
      )}

      <Dialog open={isOpen} onOpenChange={(o) => { setIsOpen(o); if (!o) { setReceiptFile(null); setOcrNote(null); setExtracted(null); } }}>
        <DialogContent>
          <DialogHeader><DialogTitle>New Expense</DialogTitle></DialogHeader>
          <form onSubmit={handleSubmit((d) => createMutation.mutate(d))} className="space-y-4">
            <div className="rounded-md border border-dashed border-border p-3 space-y-2">
              <Label className="text-xs flex items-center gap-1">Scan receipt (AI pre-fill)</Label>
              <Input type="file" accept="image/*" capture="environment" disabled={scanning}
                onChange={(e) => onReceiptSelect(e.target.files?.[0] ?? null)} />
              {scanning && <p className="text-xs text-muted-foreground flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" /> Reading receipt…</p>}
              {ocrNote && <p className="text-xs text-muted-foreground">{ocrNote}</p>}
              {receiptFile && !scanning && <p className="text-[11px] text-muted-foreground">Attached: {receiptFile.name}</p>}
            </div>
            <div>
              <Label htmlFor="expense-description">Description *</Label>
              <Input {...register("description")} {...fieldA11y(errors, "description", "expense-description")} />
              {errors.description && <p id={errorId("expense-description")} className="text-xs text-destructive">{errors.description.message}</p>}
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="expense-amount">Amount *</Label>
                <Input type="number" min="0" step="0.01" {...register("amount")} {...fieldA11y(errors, "amount", "expense-amount")} />
                {errors.amount && <p id={errorId("expense-amount")} className="text-xs text-destructive">{errors.amount.message}</p>}
              </div>
              <div>
                <Label htmlFor="expense-date">Date *</Label>
                <Input type="date" {...register("expenseDate")} {...fieldA11y(errors, "expenseDate", "expense-date")} />
                {errors.expenseDate && <p id={errorId("expense-date")} className="text-xs text-destructive">{errors.expenseDate.message}</p>}
              </div>
            </div>
            <div>
              <Label>Category</Label>
              <Select defaultValue="other" onValueChange={(v: any) => setValue("category", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CATEGORIES.map((c) => <SelectItem key={c} value={c}>{catLabel(c)}</SelectItem>)}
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
            <div>
              <Label>Notes</Label>
              <Textarea {...register("notes")} rows={2} />
            </div>
            <p className="text-[11px] text-muted-foreground">Under $50 auto-approves · $50–500 needs coordinator approval · over $500 needs finance.</p>
            <Button type="submit" className="w-full" disabled={createMutation.isPending || scanning}>
              {createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Submit Expense
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deletingId} onOpenChange={() => setDeletingId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete expense?</AlertDialogTitle>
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