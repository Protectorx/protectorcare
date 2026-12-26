import { orgToday } from "@/lib/org-date";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Plus, Loader2, DollarSign, FileText, AlertTriangle, CheckCircle, Receipt, Download, ArrowRight, Trash2, CreditCard, Send, Settings2, Package, Landmark, Ban, ShieldAlert, SplitSquareHorizontal, ClipboardList, Link2 } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { InvoicePrintView } from "@/components/InvoicePrintView";
import { usePrintDocument } from "@/hooks/use-print-document";
import { Printer } from "lucide-react";
import ShiftInvoiceGenerator from "@/components/finance/ShiftInvoiceGenerator";
import BillingOps from "@/components/finance/BillingOps";
import CreateInvoiceDialog from "@/components/finance/CreateInvoiceDialog";
import InvoiceSettingsDialog, { useInvoiceSettings } from "@/components/finance/InvoiceSettingsDialog";
import CatalogItemsManager from "@/components/finance/CatalogItemsManager";
import BankAccountsManager from "@/components/finance/BankAccountsManager";
import BankStatementImport from "@/components/finance/BankStatementImport";
import BankReconciliation from "@/components/finance/BankReconciliation";
import BankFeedManager from "@/components/finance/BankFeedManager";
import SuperBatchManager from "@/components/finance/SuperBatchManager";
import { startApproval } from "@/lib/approval-engine";
import { PartialPaymentDialog } from "@/components/finance/PartialPaymentDialog";
import { InvoiceAdjustmentLog } from "@/components/finance/InvoiceAdjustmentLog";
import { sendInvoiceToClient } from "@/lib/cross-module-automation";
import { exportToCsv } from "@/lib/export-csv";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantSettings } from "@/hooks/use-tenant-settings";
import { insertMutation, updateMutation, softDeleteMutation } from "@/lib/migrate-mutation";
import { EmptyState } from "@/components/EmptyState";
import { QueryError } from "@/components/QueryError";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DataTable, Column } from "@/components/DataTable";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { buildXeroInvoiceCsv, buildXeroBillCsv, isVendorBill, type XeroExportInvoice } from "@/lib/xero-export";
import { AccountingIntegrationDialog } from "@/components/finance/AccountingIntegrationDialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { isDemo, DEMO_INVOICES, DEMO_PAYMENTS } from "@/lib/demo-data";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { billingWeekLabel, invoiceDisplayNumber, isOpenWeeklyDraft, isReopenedWeeklyDraft, revisionNumber, WEEKLY_SOURCE } from "@/lib/billing-week";
import { WeeklyInvoiceRevisionDialog, type WeeklyRevisionAction } from "@/components/finance/WeeklyInvoiceRevisionDialogs";
import { ModuleHeader } from "@/components/ModuleHeader";
import { financeTab } from "@/lib/finance-tabs";

const paymentSchema = z.object({
  invoiceId: z.string().min(1, "Select an invoice"),
  amount: z.coerce.number().min(0.01),
  method: z.enum(["bank_transfer", "credit_card", "cash", "check", "other"]),
  reference: z.string().optional(),
});
type PaymentFormData = z.infer<typeof paymentSchema>;

const statusColors: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  sent: "bg-info/10 text-info",
  paid: "bg-success/10 text-success",
  overdue: "bg-destructive/10 text-destructive",
  cancelled: "bg-muted text-muted-foreground",
  rejected: "bg-destructive/10 text-destructive",
  disputed: "bg-warning/10 text-warning-emphasis",
  approved: "bg-info/10 text-info",
};

const STATUS_FLOW: Record<string, string> = {
  draft: "sent",
  // Shift invoices are issued as "approved" (weekly finalisation / approve_shift_invoices).
  approved: "sent",
  sent: "paid",
};

export default function Finance() {
  // Server-rendered print path — writes a print_jobs audit row for
  // every render, so signed copies always have a trail.
  const { print, isPrinting } = usePrintDocument();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = financeTab(searchParams.get("tab"));
  const setTab = (value: string) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value === "invoices") next.delete("tab"); else next.set("tab", value);
      return next;
    }, { replace: true });
  };
  const [isOpen, setIsOpen] = useState(false);
  const [isPayOpen, setIsPayOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isCatalogOpen, setIsCatalogOpen] = useState(false);
  const [isXeroOpen, setIsXeroOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [partialPayInvoice, setPartialPayInvoice] = useState<any>(null);
  const [adjustmentInvoiceId, setAdjustmentInvoiceId] = useState<string | null>(null);
  // Weekly invoice dispute flow: Dispute -> Revert to draft -> Correct -> Re-issue (<number>-NN).
  const [weeklyRevision, setWeeklyRevision] = useState<{ invoice: any; action: WeeklyRevisionAction } | null>(null);
  const { tenant, user } = useAuth();
  const { settings, formatCurrency, formatDate, generateNumber, isFieldHidden } = useTenantSettings();
  const queryClient = useQueryClient();
  const payForm = useForm<z.input<typeof paymentSchema>, unknown, PaymentFormData>({ resolver: zodResolver(paymentSchema), defaultValues: { method: "bank_transfer" } });
  const demo = isDemo();
  const { data: invoiceSettings } = useInvoiceSettings();

  const { data: dbInvoices = [], isLoading, error: invoicesError, refetch: refetchInvoices, isFetching: fetchingInvoices } = useQuery({
    queryKey: ["invoices"],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await supabase
        .from("invoices")
        .select("*, partners(name, email, phone, street, city, state, zip, vat)")
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      if (!data || data.length === 0) return [];

      const ids = data.map((inv: any) => inv.id);
      const [detailedItemsResult, simpleItemsResult, claimLinksResult] = await Promise.all([
        dbUntyped.from("invoice_line_items").select("*").in("invoice_id", ids).order("sort_order"),
        dbUntyped.from("invoice_items").select("invoice_id, description, quantity, unit_price, total, created_at").in("invoice_id", ids).order("created_at"),
        dbUntyped.from("ndis_claims").select("invoice_id, clients(name)").in("invoice_id", ids),
      ]);

      if (detailedItemsResult.error) throw detailedItemsResult.error;
      if (simpleItemsResult.error) throw simpleItemsResult.error;
      if (claimLinksResult.error) throw claimLinksResult.error;

      const itemsByInvoice: Record<string, any[]> = {};
      (detailedItemsResult.data || []).forEach((li: any) => {
        if (!itemsByInvoice[li.invoice_id]) itemsByInvoice[li.invoice_id] = [];
        itemsByInvoice[li.invoice_id].push(li);
      });

      // Only use legacy invoice_items as fallback when no detailed line items exist
      (simpleItemsResult.data || []).forEach((li: any) => {
        if (!itemsByInvoice[li.invoice_id]) {
          // Try to extract date from description like "... — 2026-05-04 (8h)"
          const dateMatch = li.description?.match(/(\d{4}-\d{2}-\d{2})/);
          itemsByInvoice[li.invoice_id] = [];
          itemsByInvoice[li.invoice_id].push({
            invoice_id: li.invoice_id,
            service_date: dateMatch ? dateMatch[1] : null,
            description: li.description,
            quantity: Number(li.quantity || 0),
            unit_price: Number(li.unit_price || 0),
            tax_rate: 0,
            total: Number(li.total || 0),
            subtotal: Number(li.total || 0),
          });
        }
      });

      const claimClientByInvoice = (claimLinksResult.data || []).reduce((acc: Record<string, string>, claim: any) => {
        if (claim.invoice_id && !acc[claim.invoice_id]) {
          acc[claim.invoice_id] = claim.clients?.name || "NDIS client";
        }
        return acc;
      }, {});

      return data.map((inv: any) => ({
        ...inv,
        line_items: itemsByInvoice[inv.id] || [],
        display_customer: inv.partners?.name || claimClientByInvoice[inv.id] || "—",
      }));
    },
    enabled: !!tenant && !demo,
    staleTime: 30_000,
  });

  const { data: dbPayments = [], error: paymentsError, refetch: refetchPayments, isFetching: fetchingPayments } = useQuery({
    queryKey: ["payments"],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await supabase.from("payments").select("*, invoices(invoice_number)").order("paid_at", { ascending: false }).limit(50);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenant && !demo,
    staleTime: 30_000,
  });

  const invoices = demo ? DEMO_INVOICES : dbInvoices;
  const payments = demo ? DEMO_PAYMENTS : dbPayments;
  const invoicesFailed = !demo && !!invoicesError;
  const paymentsFailed = !demo && !!paymentsError;

  const createPaymentMutation = useMutation({
    mutationFn: async (data: PaymentFormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      // The server checks it (issued, positive, no more than is owed) and marks the invoice paid when
      // nothing is owed (record_payment, 20261224220400_invoices_payments_server.sql).
      const { error } = await dbRpc("record_payment", {
        _invoice_id: data.invoiceId, _amount: data.amount, _method: data.method, _reference: data.reference || null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["payments"] });
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      setIsPayOpen(false); payForm.reset(); toast.success("Payment recorded");
    },
    onError: (e) => toast.error(e.message),
  });

  const updateStatusMutation = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await updateMutation("invoices", id, { status: status as any }, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["invoices"] }); toast.success("Status updated"); },
    onError: (e) => toast.error(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await softDeleteMutation("invoices", id, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["invoices"] }); setDeletingId(null); toast.success("Invoice deleted"); },
    onError: (e) => toast.error(e.message),
  });

  const fmt = formatCurrency;
  const totalRevenue = invoices.filter((i: any) => i.status === "paid").reduce((s: number, i: any) => s + Number(i.total), 0);
  const totalOutstanding = invoices.filter((i: any) => ["sent", "overdue"].includes(i.status)).reduce((s: number, i: any) => s + Number(i.total), 0);
  // A payment is recorded only on an issued, open invoice (record_payment refuses drafts, paid,
  // cancelled and rejected ones).
  const unpaidInvoices = invoices.filter((i: any) => ["sent", "approved", "overdue", "disputed", "hold"].includes(i.status) && !isOpenWeeklyDraft(i) && !isReopenedWeeklyDraft(i));

  if (!demo && isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="finance"
        title="Finance"
        description="Invoicing, payments & accounting"
        actions={<>
          <Button variant="outline" size="sm" onClick={() => {
            if (invoices.length === 0) return;
            exportToCsv("invoices", ["Invoice #", "Customer", "Status", "Due Date", "Total"],
              invoices.map((i: any) => [i.invoice_number, i.partners?.name || "", i.status, i.due_date || "", String(i.total)]));
          }}><Download className="h-4 w-4 mr-1" /> Export</Button>
          <Button variant="outline" size="sm" onClick={() => {
            if (invoices.length === 0) return;
            const toXero = (inv: any): XeroExportInvoice => ({
              invoiceNumber: inv.invoice_number ?? null,
              contactName: inv.display_customer && inv.display_customer !== "—" ? inv.display_customer : (inv.partners?.name ?? null),
              invoiceDate: inv.issued_date ?? null,
              dueDate: inv.due_date ?? null,
              reference: inv.reference ?? null,
              sourceType: inv.source_type ?? null,
              lines: (inv.line_items ?? []).map((li: any) => ({
                description: li.description ?? null,
                quantity: Number(li.quantity) || 0,
                unitAmount: Number(li.unit_price) || 0,
                gstTreatment: li.gst_treatment ?? null,
                sortOrder: li.sort_order ?? null,
              })),
            });
            const download = (csv: string, name: string) => {
              const blob = new Blob([csv], { type: "text/csv" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a"); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
            };
            // a vendor bill is not a sale: bills go in a file of their own, imported into Xero as bills (the pay run's
            // wage, PAYG and super bills would otherwise be booked as income)
            const sales = invoices.filter((inv: any) => !isVendorBill(inv.invoice_type));
            const bills = invoices.filter((inv: any) => isVendorBill(inv.invoice_type));
            if (sales.length > 0) {
              const result = buildXeroInvoiceCsv(sales.map(toXero), { defaultAccountCode: "200", defaultTaxType: "GST Free Income" });
              download(result.csv, `xero-invoices-${orgToday()}.csv`);
              toast.success(`Xero CSV: ${result.invoicesExported} invoice(s), ${result.lineCount} line(s)${result.invoicesSkipped ? `, ${result.invoicesSkipped} skipped` : ""}`);
              if (result.invoicesSkipped > 0 || result.warnings.length > 1) toast.warning(result.warnings[0], { duration: 8000 });
            }
            if (bills.length > 0) {
              const result = buildXeroBillCsv(bills.map(toXero));
              download(result.csv, `xero-bills-${orgToday()}.csv`);
              toast.success(`Xero bills CSV (import as bills): ${result.invoicesExported} bill(s), ${result.lineCount} line(s)${result.invoicesSkipped ? `, ${result.invoicesSkipped} skipped` : ""}`);
              if (result.invoicesSkipped > 0 || result.warnings.length > 1) toast.warning(result.warnings[0], { duration: 8000 });
            }
          }}><Download className="h-4 w-4 mr-1" /> Export to Xero</Button>
          {!demo && <Button variant="outline" size="sm" onClick={() => setIsXeroOpen(true)}><Link2 className="h-4 w-4 mr-1" /> Accounting sync</Button>}
          {!demo && <Button variant="outline" size="sm" onClick={() => setIsPayOpen(true)}><CreditCard className="h-4 w-4 mr-1" /> Record Payment</Button>}
          {!demo && <Button variant="outline" size="sm" onClick={() => setIsCatalogOpen(true)}><Package className="h-4 w-4 mr-1" /> Catalog</Button>}
          {!demo && <Button variant="outline" size="sm" onClick={() => setIsSettingsOpen(true)}><Settings2 className="h-4 w-4 mr-1" /> Invoice Settings</Button>}
          {!demo && <Button size="sm" onClick={() => setIsOpen(true)}><Plus className="h-4 w-4 mr-1" /> New Invoice</Button>}
        </>}
      />

      <WeeklyInvoiceRevisionDialog
        invoice={weeklyRevision ? (invoices.find((i: any) => i.id === weeklyRevision.invoice.id) ?? weeklyRevision.invoice) : null}
        action={weeklyRevision?.action ?? null}
        onClose={() => setWeeklyRevision(null)}
        fmt={fmt}
      />
      <CreateInvoiceDialog open={isOpen} onOpenChange={setIsOpen} invoiceCount={invoices.length} />
      <AccountingIntegrationDialog open={isXeroOpen} onOpenChange={setIsXeroOpen} />
      <InvoiceSettingsDialog open={isSettingsOpen} onOpenChange={setIsSettingsOpen} />
      <CatalogItemsManager open={isCatalogOpen} onOpenChange={setIsCatalogOpen} />

      <Dialog open={isPayOpen} onOpenChange={setIsPayOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Record Payment</DialogTitle></DialogHeader>
          <form onSubmit={payForm.handleSubmit((d) => createPaymentMutation.mutate(d))} className="space-y-4">
            <div className="space-y-2">
              <Label>Invoice</Label>
              <Select onValueChange={(v) => payForm.setValue("invoiceId", v)}>
                <SelectTrigger><SelectValue placeholder="Select invoice" /></SelectTrigger>
                <SelectContent>
                  {unpaidInvoices.map((i: any) => (
                    <SelectItem key={i.id} value={i.id}>{i.invoice_number} — {fmt(Number(i.total))} ({i.status})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Amount ($)</Label><Input type="number" min="0.01" step="0.01" {...payForm.register("amount")} /></div>
              <div className="space-y-2">
                <Label>Method</Label>
                <Select defaultValue="bank_transfer" onValueChange={(v) => payForm.setValue("method", v as any)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="bank_transfer">Bank Transfer</SelectItem>
                    <SelectItem value="credit_card">Credit Card</SelectItem>
                    <SelectItem value="cash">Cash</SelectItem>
                    <SelectItem value="check">Check</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2"><Label>Reference</Label><Input placeholder="Transaction ID, check #, etc." {...payForm.register("reference")} /></div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setIsPayOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createPaymentMutation.isPending}>{createPaymentMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Record</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deletingId} onOpenChange={(open) => !open && setDeletingId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete invoice?</AlertDialogTitle><AlertDialogDescription>This will soft-delete the invoice.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => deletingId && deleteMutation.mutate(deletingId)}>Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* The tabs are always there: a new tenant has no invoices yet, but Billing runs, From Shifts
          (where completed shifts become invoices), Banking and Super are exactly where it starts. A
          failed load is shown as an error where that data would be — never as "no invoices". */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: "Total Revenue", value: invoicesFailed ? "—" : fmt(totalRevenue), icon: DollarSign, color: "text-success", failed: invoicesFailed },
          { label: "Outstanding", value: invoicesFailed ? "—" : fmt(totalOutstanding), icon: AlertTriangle, color: "text-warning-emphasis", failed: invoicesFailed },
          { label: "Invoices", value: invoicesFailed ? "—" : invoices.length, icon: FileText, color: "text-primary", failed: invoicesFailed },
          { label: "Payments", value: paymentsFailed ? "—" : payments.length, icon: CheckCircle, color: "text-info", failed: paymentsFailed },
        ].map((kpi) => (
          <Card key={kpi.label}><CardContent className="pt-6 flex items-start gap-3"><kpi.icon className={`h-5 w-5 mt-0.5 ${kpi.color}`} /><div><p className="text-sm text-muted-foreground">{kpi.label}</p><p className="text-2xl font-bold mt-1" title={kpi.failed ? "Couldn't load — see the error below" : undefined}>{kpi.value}</p></div></CardContent></Card>
        ))}
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full sm:w-auto"><TabsTrigger value="invoices">Invoices</TabsTrigger><TabsTrigger value="billing">Billing runs</TabsTrigger><TabsTrigger value="shifts">From Shifts</TabsTrigger><TabsTrigger value="payments">Payments</TabsTrigger><TabsTrigger value="banking"><Landmark className="h-4 w-4 mr-1 inline" />Banking</TabsTrigger><TabsTrigger value="super"><Package className="h-4 w-4 mr-1 inline" />Super</TabsTrigger></TabsList>
        <TabsContent value="invoices">
          {invoicesFailed ? (
            <QueryError
              what="invoices"
              error={invoicesError}
              retrying={fetchingInvoices}
              onRetry={() => { void refetchInvoices(); }}
            />
          ) : invoices.length === 0 ? (
            <EmptyState
              icon={Receipt}
              title="No invoices yet"
              description="Create an invoice by hand, or raise invoices from completed shifts on the From Shifts tab."
              actionLabel="Create First Invoice"
              onAction={() => setIsOpen(true)}
              secondaryAction={{ label: "Bill completed shifts", icon: ArrowRight, onClick: () => setTab("shifts") }}
            />
          ) : (
          <DataTable
            data={invoices}
            searchPlaceholder="Search invoices..."
            searchKeys={["invoice_number", "display_customer"]}
            filterKey="status"
            filterLabel="Status"
            filterOptions={[
              { label: "Draft", value: "draft" },
              { label: "Approved", value: "approved" },
              { label: "Sent", value: "sent" },
              { label: "Paid", value: "paid" },
              { label: "Overdue", value: "overdue" },
              { label: "Rejected", value: "rejected" },
              { label: "Disputed", value: "disputed" },
              { label: "Cancelled", value: "cancelled" },
            ]}
            columns={[
              { key: "invoice_number", label: "Invoice #", sortable: true, render: (row: any) => <span className="font-medium">{invoiceDisplayNumber(row)}</span> },
              { key: "customer", label: "Customer", sortable: true, getValue: (row: any) => row.display_customer || "", render: (row: any) => row.display_customer || "—" },
              { key: "source", label: "Source", render: (row: any) => {
                if ((row as any).source_type === "sales_order") {
                  return <Badge variant="outline">Sales Order</Badge>;
                }
                if ((row as any).source_type === "ndis_claim") {
                  return <Badge variant="outline">NDIS Claim</Badge>;
                }
                if ((row as any).source_type === "client_shift") {
                  return <Badge variant="outline">Shift</Badge>;
                }
                if ((row as any).source_type === WEEKLY_SOURCE) {
                  return <Badge variant="outline">Weekly · {row.billing_week_start ? billingWeekLabel(row.billing_week_start) : "shifts"}</Badge>;
                }
                return <span className="text-muted-foreground text-xs">Manual</span>;
              }},
              { key: "status", label: "Status", sortable: true, render: (row: any) => <Badge className={statusColors[row.status] || ""}>{row.status}</Badge> },
              { key: "due_date", label: "Due Date", sortable: true, className: "hidden sm:table-cell", render: (row: any) => row.due_date ? new Date(row.due_date).toLocaleDateString() : "—" },
              { key: "total", label: "Total", sortable: true, className: "text-right", getValue: (row: any) => Number(row.total), render: (row: any) => <span className="font-semibold">{fmt(Number(row.total))}</span> },
              {
                key: "actions", label: "", render: (row: any) => {
                  if (demo) return null;
                  const weekly = row.source_type === WEEKLY_SOURCE;
                  const reopened = isReopenedWeeklyDraft(row);
                  // Open (collecting) and reopened (in correction) weekly drafts are changed only through billing
                  // or the dispute flow: no manual status moves, payments, adjustments or sending.
                  const weeklyDraft = isOpenWeeklyDraft(row) || reopened;
                  const openRevision = (action: WeeklyRevisionAction) => setWeeklyRevision({ invoice: row, action });
                  return (
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={isPrinting}
                      title="Print signed copy (logs a print_jobs audit row)"
                      onClick={() => print("invoice", row.id)}
                    >
                      <Printer className="h-3 w-3 mr-1" />
                      Print
                    </Button>
                    <InvoicePrintView invoice={{
                      invoice_number: invoiceDisplayNumber(row),
                      issued_date: row.issued_date,
                      due_date: row.due_date,
                      status: row.status,
                      subtotal: Number(row.subtotal),
                      tax_amount: Number(row.tax_amount),
                      total: Number(row.total),
                      notes: row.notes,
                      reference: (row as any).reference,
                      contact_name: row.display_customer || row.partners?.name || "—",
                      contact_address: [row.partners?.street, row.partners?.city, row.partners?.state, row.partners?.zip].filter(Boolean).join(", ") || null,
                      contact_abn: row.partners?.vat || null,
                      tenant_name: tenant?.name || "Company",
                      line_items: (row.line_items || []).map((li: any) => ({
                        service_date: li.service_date,
                        description: li.description,
                        quantity: li.quantity,
                        unit_price: li.unit_price,
                        tax_rate: li.tax_rate,
                        subtotal: li.quantity * li.unit_price,
                      })),
                      settings: invoiceSettings,
                    }} />
                    {isOpenWeeklyDraft(row) && (
                      <Badge variant="outline" className="h-7 text-[11px]" title="Shifts for this participant and week are still being added. It is numbered and issued after the week closes, or with Issue now under Shift invoices.">
                        Collecting shifts
                      </Badge>
                    )}
                    {reopened && (
                      <>
                        <Badge variant="outline" className="h-7 text-[11px]" title={row.reopen_reason ? `Reverted to draft: ${row.reopen_reason}` : "Reverted to draft after a dispute"}>
                          In correction
                        </Badge>
                        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => openRevision("correct")}>
                          <ClipboardList className="h-3 w-3 mr-1" />Correct lines
                        </Button>
                        <Button variant="ghost" size="sm" className="h-7 text-xs text-primary" onClick={() => openRevision("reissue")}>
                          <ArrowRight className="h-3 w-3 mr-1" />Re-issue as {revisionNumber(row.base_invoice_number ?? row.invoice_number, (row.revision ?? 0) + 1)}
                        </Button>
                      </>
                    )}
                    {weekly && (reopened || row.status === "disputed" || (row.revision ?? 0) > 0) && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => openRevision("history")}>
                        <FileText className="h-3 w-3 mr-1" />History
                      </Button>
                    )}
                    {weekly && ["approved", "sent", "overdue", "rejected"].includes(row.status) && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs text-warning-emphasis" onClick={() => openRevision("dispute")}>
                        <ShieldAlert className="h-3 w-3 mr-1" />Dispute
                      </Button>
                    )}
                    {row.status === "draft" && !weeklyDraft && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs" title="Route this invoice through the approval workflow" onClick={async () => {
                        const id = await startApproval("invoice", row.id, `Invoice ${row.invoice_number} — ${fmt(Number(row.total))}`, Number(row.total));
                        if (id) toast.success("Sent for approval — track in Approvals → My approvals");
                        else toast.info("No invoice approval workflow configured — set one in Approvals → Workflows");
                      }}>
                        <ShieldAlert className="h-3 w-3 mr-1" />For approval
                      </Button>
                    )}
                    {STATUS_FLOW[row.status] && !weeklyDraft && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => {
                        // "Mark paid" records a real payment for the outstanding balance; the
                        // invoice flips to paid only when that payment exists.
                        if (STATUS_FLOW[row.status] === "paid") {
                          setPartialPayInvoice({ ...row, existingPayments: 0, settleInFull: true });
                          return;
                        }
                        updateStatusMutation.mutate({ id: row.id, status: STATUS_FLOW[row.status] });
                      }}>
                        <ArrowRight className="h-3 w-3 mr-1" />Mark {STATUS_FLOW[row.status]}
                      </Button>
                    )}
                    {(row.status === "sent" || row.status === "overdue") && (
                      <>
                        <Button variant="ghost" size="sm" className="h-7 text-xs text-destructive" onClick={() => updateStatusMutation.mutate({ id: row.id, status: "rejected" })}>
                          <Ban className="h-3 w-3 mr-1" />Reject
                        </Button>
                        {!weekly && (
                          <Button variant="ghost" size="sm" className="h-7 text-xs text-warning-emphasis" onClick={() => updateStatusMutation.mutate({ id: row.id, status: "disputed" })}>
                            <ShieldAlert className="h-3 w-3 mr-1" />Dispute
                          </Button>
                        )}
                      </>
                    )}
                    {weekly && row.status === "disputed" && (
                      // A disputed weekly invoice goes back to draft under its own number, without collecting new
                      // shifts, and is re-issued as <number>-NN once corrected (reopen_weekly_invoice).
                      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => openRevision("reopen")}>
                        <ArrowRight className="h-3 w-3 mr-1" />Revert to draft
                      </Button>
                    )}
                    {!weekly && row.status === "rejected" && (
                      // A rejected invoice nothing has been paid or credited on goes back to draft to be corrected
                      // (the server refuses it otherwise).
                      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => updateStatusMutation.mutate({ id: row.id, status: "draft" })}>
                        <ArrowRight className="h-3 w-3 mr-1" />Back to draft
                      </Button>
                    )}
                    {!weekly && row.status === "disputed" && (
                      // A disputed invoice doesn't go back to draft: settle the dispute and send it again, and
                      // correct its amount with a credit or debit note.
                      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => updateStatusMutation.mutate({ id: row.id, status: "sent" })}>
                        <ArrowRight className="h-3 w-3 mr-1" />Back to sent
                      </Button>
                    )}
                    {row.status !== "draft" && row.status !== "paid" && row.status !== "cancelled" && row.status !== "rejected" && !weeklyDraft && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs text-primary" onClick={() => {
                        const invoicePayments = payments.filter((p: any) => p.invoice_id === row.id);
                        const totalPaid = invoicePayments.reduce((sum: number, p: any) => sum + Number(p.amount), 0);
                        setPartialPayInvoice({ ...row, existingPayments: totalPaid });
                      }}>
                        <SplitSquareHorizontal className="h-3 w-3 mr-1" />Partial Pay
                      </Button>
                    )}
                    {!weeklyDraft && row.status !== "draft" && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setAdjustmentInvoiceId(row.id)}>
                        <ClipboardList className="h-3 w-3 mr-1" />Adjustments
                      </Button>
                    )}
                    {row.status !== "paid" && row.status !== "cancelled" && row.status !== "rejected" && row.status !== "disputed" && !weeklyDraft && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs text-primary" onClick={async () => {
                        if (!tenant || !user) return;
                        try {
                          const channels = await sendInvoiceToClient(tenant.id, user.id, row.id);
                          if (channels.length > 0) {
                            queryClient.invalidateQueries({ queryKey: ["invoices"] });
                            toast.success(`Invoice sent via ${channels.join(" & ")}`);
                          } else {
                            toast.warning("No email or phone on client record — add contact details first");
                          }
                        } catch (err: any) {
                          toast.error(err.message || "Failed to send invoice");
                        }
                      }}>
                        <Send className="h-3 w-3 mr-1" />Send
                      </Button>
                    )}
                    {/* Only a draft can be deleted: an issued invoice is cancelled or credited instead. */}
                    {row.status === "draft" && <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setDeletingId(row.id)}><Trash2 className="h-3 w-3" /></Button>}
                  </div>
                  );
                },
              },
            ] as Column<any>[]}
          />
          )}
        </TabsContent>
        <TabsContent value="billing">
          <BillingOps />
        </TabsContent>
        <TabsContent value="shifts">
          <ShiftInvoiceGenerator />
        </TabsContent>
        <TabsContent value="payments">
          {paymentsFailed ? (
            <QueryError
              what="payments"
              error={paymentsError}
              retrying={fetchingPayments}
              onRetry={() => { void refetchPayments(); }}
            />
          ) : (
          <Card className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow><TableHead>Invoice</TableHead><TableHead>Amount</TableHead><TableHead className="hidden sm:table-cell">Method</TableHead><TableHead className="hidden sm:table-cell">Reference</TableHead><TableHead>Date</TableHead></TableRow></TableHeader>
              <TableBody>
                {payments.length === 0 ? (
                  <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground py-8">No payments recorded</TableCell></TableRow>
                ) : payments.map((p: any) => (
                  <TableRow key={p.id}>
                    <TableCell className="font-medium">{p.invoices?.invoice_number || "—"}</TableCell>
                    <TableCell className="font-semibold">{fmt(Number(p.amount))}</TableCell>
                    <TableCell className="hidden sm:table-cell"><Badge variant="outline">{p.method?.replace("_", " ")}</Badge></TableCell>
                    <TableCell className="hidden sm:table-cell text-muted-foreground">{p.reference || "—"}</TableCell>
                    <TableCell className="text-muted-foreground">{new Date(p.paid_at).toLocaleDateString()}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
          )}
        </TabsContent>
        <TabsContent value="banking">
          <div className="space-y-6">
            <BankFeedManager />
            <BankAccountsManager />
            <BankStatementImport />
            <BankReconciliation />
          </div>
        </TabsContent>
        <TabsContent value="super">
          <SuperBatchManager />
        </TabsContent>
      </Tabs>

      <PartialPaymentDialog
        invoice={partialPayInvoice ? { id: partialPayInvoice.id, invoice_number: partialPayInvoice.invoice_number, total: partialPayInvoice.total } : null}
        existingPayments={partialPayInvoice?.existingPayments || 0}
        open={!!partialPayInvoice}
        settleInFull={!!partialPayInvoice?.settleInFull}
        onOpenChange={(open) => !open && setPartialPayInvoice(null)}
      />

      <InvoiceAdjustmentLog
        invoiceId={adjustmentInvoiceId || ""}
        open={!!adjustmentInvoiceId}
        onOpenChange={(open) => !open && setAdjustmentInvoiceId(null)}
      />
    </div>
  );
}
