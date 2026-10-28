import { useState } from "react";
import { Plus, Loader2, ShoppingCart, Download, Trash2, ArrowRight, CheckCircle, FileText, Package } from "lucide-react";
import { onSalesOrderConfirmed } from "@/lib/automations/sales-inventory";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { exportToCsv } from "@/lib/export-csv";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { insertMutation, updateMutation as updateMut, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantSettings } from "@/hooks/use-tenant-settings";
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
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";
import { isDemo, DEMO_ORDERS } from "@/lib/demo-data";
import { Link } from "react-router-dom";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { ModuleHeader } from "@/components/ModuleHeader";

const orderSchema = z.object({
  orderNumber: z.string().min(1, "Order number is required"),
  contactName: z.string().min(2, "Customer name is required"),
  total: z.coerce.number().min(0),
  notes: z.string().optional(),
});
type OrderFormData = z.infer<typeof orderSchema>;

const statusColors: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  confirmed: "bg-info/10 text-info",
  shipped: "bg-primary/10 text-primary",
  invoiced: "bg-success/10 text-success",
  cancelled: "bg-destructive/10 text-destructive",
};

const STATUS_FLOW: Record<string, string> = {
  confirmed: "shipped",
  shipped: "invoiced",
};

export default function Sales() {
  const [isOpen, setIsOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const { tenant, user } = useAuth();
  const { settings, formatCurrency, formatDate, generateNumber } = useTenantSettings();
  const queryClient = useQueryClient();
  const { register, handleSubmit, reset, setValue, formState: { errors } } = useForm<z.input<typeof orderSchema>, unknown, OrderFormData>({ resolver: zodResolver(orderSchema) });
  const demo = isDemo();

  const openCreateOrder = () => {
    reset();
    setValue("orderNumber", generateNumber(settings.order_prefix, orders.length));
    setValue("total", 0 as any);
    setIsOpen(true);
  };

  const { data: dbOrders = [], isLoading } = useQuery({
    queryKey: ["sales_orders"],
    queryFn: async () => {
      const { data, error } = await supabase.from("sales_orders").select("*, partners(name, company)").is("deleted_at", null).order("created_at", { ascending: false }).limit(50);
      if (error) throw error;
      return data;
    },
    enabled: !!tenant && !demo,
    staleTime: 30_000,
  });

  const orders = demo ? DEMO_ORDERS : dbOrders;

  const createMutation = useMutation({
    mutationFn: async (data: OrderFormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      let partnerId: string | null = null;
      const { data: existing } = await dbUntyped.from("partners").select("id").eq("tenant_id", tenant.id).eq("name", data.contactName).is("deleted_at", null).single();
      if (existing) { partnerId = (existing as any).id; }
      else {
        const nc = await insertMutation<{ id: string }>("partners", { tenant_id: tenant.id, name: data.contactName, created_by: user.id }, { select: "id", single: true, tenantId: tenant.id, userId: user.id });
        partnerId = nc.id;
      }
      const order = await insertMutation<{ id: string }>("sales_orders", {
        tenant_id: tenant.id, partner_id: partnerId, order_number: data.orderNumber,
        total: data.total, notes: data.notes || null, created_by: user.id,
      }, { select: "id", single: true, tenantId: tenant.id, userId: user.id });
      triggerWorkflow("order_created", tenant.id, { id: order.id, order_number: data.orderNumber, total: data.total }, user.id);
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["sales_orders"] }); setIsOpen(false); reset(); toast.success("Order created"); },
    onError: (e) => toast.error(e.message),
  });

  // Confirm order: calls atomic DB function that creates invoice + stock movements
  const confirmMutation = useMutation({
    mutationFn: async (orderId: string) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      // The RPC derives the caller from the session (auth.uid()); _user_id is only honoured for
      // service-role callers. Nothing is logged or announced unless the confirmation committed.
      const { data, error } = await dbRpc<{ invoice_id: string; invoice_number: string; stock_movements_created: number }>("confirm_sales_order", {
        _order_id: orderId,
        _user_id: user.id,
      });
      if (error) throw new Error(error.message);
      if (!data?.invoice_id) throw new Error("The order was not confirmed: no invoice came back.");
      logAuditAction(tenant.id, user.id, "confirmed", "sales_order", orderId, null, data as any);
      return data;
    },
    onSuccess: (data: any, orderId: string) => {
      queryClient.invalidateQueries({ queryKey: ["sales_orders"] });
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      queryClient.invalidateQueries({ queryKey: ["stock_movements"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard_stats_agg"] });
      toast.success(`Order confirmed! Invoice ${data?.invoice_number} created, ${data?.stock_movements_created || 0} stock movements generated.`);

      // Sales → Inventory + Finance: trigger downstream workflows
      if (tenant && user && data) {
        onSalesOrderConfirmed(tenant.id, user.id, data, orderId);
      }
    },
    onError: (e) => toast.error(e.message),
  });

  const updateStatusMutation = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await updateMut("sales_orders", id, { status: status as any }, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["sales_orders"] }); toast.success("Status updated"); },
    onError: (e) => toast.error(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await softDeleteMutation("sales_orders", id, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["sales_orders"] }); setDeletingId(null); toast.success("Order deleted"); },
    onError: (e) => toast.error(e.message),
  });

  const fmt = formatCurrency;

  if (!demo && isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="sales"
        title="Sales"
        description="Manage orders and revenue"
        actions={<>
          <Button variant="outline" size="sm" onClick={() => {
            if (orders.length === 0) return;
            exportToCsv("sales_orders", ["Order #", "Customer", "Status", "Date", "Total"],
              orders.map((o: any) => [o.order_number, o.partners?.name || "", o.status, o.order_date, String(o.total)]));
          }}><Download className="h-4 w-4 mr-1" /> Export</Button>
          {!demo && <Button size="sm" onClick={openCreateOrder}><Plus className="h-4 w-4 mr-1" /> New Order</Button>}
        </>}
      />

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Create Sales Order</DialogTitle></DialogHeader>
          <form onSubmit={handleSubmit((d) => createMutation.mutate(d))} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Order Number</Label><Input placeholder="SO-001" {...register("orderNumber")} />{errors.orderNumber && <p className="text-sm text-destructive">{errors.orderNumber.message}</p>}</div>
              <div className="space-y-2"><Label>Customer Name</Label><Input placeholder="Acme Corp" {...register("contactName")} />{errors.contactName && <p className="text-sm text-destructive">{errors.contactName.message}</p>}</div>
            </div>
            <div className="space-y-2"><Label>Total ($)</Label><Input type="number" min="0" step="0.01" {...register("total")} /></div>
            <div className="space-y-2"><Label>Notes</Label><Input placeholder="Optional notes" {...register("notes")} /></div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setIsOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createMutation.isPending}>{createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Create</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deletingId} onOpenChange={(open) => !open && setDeletingId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete order?</AlertDialogTitle><AlertDialogDescription>This will soft-delete the order.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => deletingId && deleteMutation.mutate(deletingId)}>Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {orders.length === 0 ? (
        <EmptyState icon={ShoppingCart} title="No orders yet" description="Create your first sales order to start tracking revenue." actionLabel="Create First Order" onAction={openCreateOrder} />
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              { label: "Total Orders", value: orders.length },
              { label: "Revenue", value: fmt(orders.reduce((s: number, o: any) => s + Number(o.total), 0)) },
              { label: "Confirmed", value: orders.filter((o: any) => o.status === "confirmed").length },
              { label: "Draft", value: orders.filter((o: any) => o.status === "draft").length },
            ].map((kpi) => (
              <Card key={kpi.label}><CardContent className="pt-6"><p className="text-sm text-muted-foreground">{kpi.label}</p><p className="text-2xl font-bold mt-1">{kpi.value}</p></CardContent></Card>
            ))}
          </div>

          <DataTable
            data={orders}
            searchPlaceholder="Search orders..."
            searchKeys={["order_number"]}
            filterKey="status"
            filterLabel="Status"
            filterOptions={[
              { label: "Draft", value: "draft" },
              { label: "Confirmed", value: "confirmed" },
              { label: "Shipped", value: "shipped" },
              { label: "Invoiced", value: "invoiced" },
              { label: "Cancelled", value: "cancelled" },
            ]}
            columns={[
              { key: "order_number", label: "Order #", sortable: true, render: (row: any) => <span className="font-medium">{row.order_number}</span> },
              { key: "customer", label: "Customer", sortable: true, getValue: (row: any) => row.partners?.name || "", render: (row: any) => row.partners?.name || "—" },
              { key: "status", label: "Status", sortable: true, render: (row: any) => <Badge className={statusColors[row.status] || ""}>{row.status}</Badge> },
              { key: "linked", label: "Linked", render: (row: any) => (
                <div className="flex items-center gap-1">
                  {(row as any).invoice_id && (
                    <TooltipProvider><Tooltip><TooltipTrigger asChild>
                      <Link to="/finance" className="inline-flex items-center gap-0.5 text-xs text-info hover:underline">
                        <FileText className="h-3 w-3" /> Invoice
                      </Link>
                    </TooltipTrigger><TooltipContent>View linked invoice</TooltipContent></Tooltip></TooltipProvider>
                  )}
                  {row.status !== "draft" && row.status !== "cancelled" && (
                    <TooltipProvider><Tooltip><TooltipTrigger asChild>
                      <Link to="/inventory" className="inline-flex items-center gap-0.5 text-xs text-primary hover:underline">
                        <Package className="h-3 w-3" /> Delivery
                      </Link>
                    </TooltipTrigger><TooltipContent>View stock movements</TooltipContent></Tooltip></TooltipProvider>
                  )}
                </div>
              )},
              { key: "order_date", label: "Date", sortable: true, className: "hidden sm:table-cell", render: (row: any) => new Date(row.order_date).toLocaleDateString() },
              { key: "total", label: "Total", sortable: true, className: "text-right", getValue: (row: any) => Number(row.total), render: (row: any) => <span className="font-semibold">{fmt(Number(row.total))}</span> },
              {
                key: "actions", label: "", render: (row: any) => demo ? null : (
                  <div className="flex items-center gap-1">
                    {row.status === "draft" && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs text-success" onClick={() => confirmMutation.mutate(row.id)} disabled={confirmMutation.isPending}>
                        <CheckCircle className="h-3 w-3 mr-1" />Confirm
                      </Button>
                    )}
                    {STATUS_FLOW[row.status] && (
                      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => updateStatusMutation.mutate({ id: row.id, status: STATUS_FLOW[row.status] })}>
                        <ArrowRight className="h-3 w-3 mr-1" />{STATUS_FLOW[row.status]}
                      </Button>
                    )}
                    <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setDeletingId(row.id)}><Trash2 className="h-3 w-3" /></Button>
                  </div>
                ),
              },
            ] as Column<any>[]}
          />
        </>
      )}
    </div>
  );
}