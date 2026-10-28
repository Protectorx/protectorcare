import { useState } from "react";
import { Plus, Loader2, Truck, Download, Trash2, ArrowRight, PackageCheck, FileText, ShieldAlert, Settings2 } from "lucide-react";
import { onPurchaseOrderReceived } from "@/lib/automations/purchase-inventory";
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
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DataTable, Column } from "@/components/DataTable";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { Link } from "react-router-dom";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { ModuleHeader } from "@/components/ModuleHeader";

// Schemas
const poSchema = z.object({
  orderNumber: z.string().min(1, "Order number required"),
  vendorName: z.string().min(2, "Vendor name required"),
  expectedDate: z.string().optional(),
  notes: z.string().optional(),
});
type POFormData = z.infer<typeof poSchema>;

const lineSchema = z.object({
  productId: z.string().min(1, "Select a product"),
  quantity: z.coerce.number().int().min(1),
  unitPrice: z.coerce.number().min(0),
});
type LineFormData = z.infer<typeof lineSchema>;

const ruleSchema = z.object({
  productId: z.string().min(1, "Select a product"),
  vendorId: z.string().optional(),
  minQty: z.coerce.number().int().min(0),
  reorderQty: z.coerce.number().int().min(1),
});
type RuleFormData = z.infer<typeof ruleSchema>;

const statusColors: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  sent: "bg-info/10 text-info",
  confirmed: "bg-primary/10 text-primary",
  received: "bg-success/10 text-success",
  billed: "bg-success/10 text-success",
  cancelled: "bg-destructive/10 text-destructive",
};

const STATUS_FLOW: Record<string, string> = {
  draft: "sent",
  sent: "confirmed",
};

export default function Purchase() {
  const [isOpen, setIsOpen] = useState(false);
  const [isLineOpen, setIsLineOpen] = useState(false);
  const [isRuleOpen, setIsRuleOpen] = useState(false);
  const [selectedPO, setSelectedPO] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const { tenant, user } = useAuth();
  const { formatCurrency } = useTenantSettings();
  const queryClient = useQueryClient();
  const poForm = useForm<POFormData>({ resolver: zodResolver(poSchema) });
  const lineForm = useForm<z.input<typeof lineSchema>, unknown, LineFormData>({ resolver: zodResolver(lineSchema), defaultValues: { quantity: 1, unitPrice: 0 } });
  const ruleForm = useForm<z.input<typeof ruleSchema>, unknown, RuleFormData>({ resolver: zodResolver(ruleSchema), defaultValues: { minQty: 5, reorderQty: 20 } });

  // Queries
  const { data: orders = [], isLoading } = useQuery({
    queryKey: ["purchase_orders"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("purchase_orders")
        .select("*, partners(name, company)")
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenant,
    staleTime: 30_000,
  });

  const { data: poItems = [] } = useQuery({
    queryKey: ["purchase_order_items", selectedPO],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("purchase_order_items")
        .select("*, products(name)")
        .eq("order_id", selectedPO!)
        .order("created_at");
      if (error) throw error;
      return data as any[];
    },
    enabled: !!selectedPO,
  });

  const { data: products = [] } = useQuery({
    queryKey: ["products"],
    queryFn: async () => {
      const { data, error } = await supabase.from("products").select("*").is("deleted_at", null).order("name").limit(50);
      if (error) throw error;
      return data;
    },
    enabled: !!tenant,
    staleTime: 30_000,
  });

  const { data: vendors = [] } = useQuery({
    queryKey: ["vendors"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("partners")
        .select("id, name, company")
        .eq("is_vendor", true)
        .is("deleted_at", null)
        .order("name");
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenant,
    staleTime: 30_000,
  });

  const { data: reorderRules = [] } = useQuery({
    queryKey: ["reorder_rules"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("reorder_rules")
        .select("*, products(name, stock_qty), partners(name)")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenant,
    staleTime: 30_000,
  });

  // Mutations
  const createPOMutation = useMutation({
    mutationFn: async (data: POFormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      // Find or create vendor partner
      let partnerId: string | null = null;
      const { data: existing } = await supabase
        .from("partners").select("id")
        .eq("tenant_id", tenant.id).eq("name", data.vendorName)
        .is("deleted_at", null).single();
      if (existing) { partnerId = (existing as any).id; }
      else {
        const np = await insertMutation<{ id: string }>("partners", {
          tenant_id: tenant.id, name: data.vendorName, is_vendor: true, is_customer: false,
          partner_type: "vendor", created_by: user.id,
        }, { select: "id", single: true, tenantId: tenant.id, userId: user.id });
        partnerId = np.id;
      }
      await insertMutation("purchase_orders", {
        tenant_id: tenant.id, partner_id: partnerId, order_number: data.orderNumber,
        expected_date: data.expectedDate || null, notes: data.notes || null, created_by: user.id,
      }, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["purchase_orders"] });
      queryClient.invalidateQueries({ queryKey: ["vendors"] });
      setIsOpen(false); poForm.reset(); toast.success("Purchase order created");
    },
    onError: (e) => toast.error(e.message),
  });

  const addLineMutation = useMutation({
    mutationFn: async (data: LineFormData) => {
      if (!selectedPO) throw new Error("No PO selected");
      const subtotal = data.quantity * data.unitPrice;
      await insertMutation("purchase_order_items", {
        order_id: selectedPO, product_id: data.productId,
        quantity: data.quantity, unit_price: data.unitPrice, subtotal,
      }, { tenantId: tenant?.id });
      // Update PO total
      const { data: items } = await dbUntyped.from("purchase_order_items").select("subtotal").eq("order_id", selectedPO);
      const total = (items as any[] || []).reduce((s: number, i: any) => s + Number(i.subtotal), 0);
      await updateMut("purchase_orders", selectedPO, { total, updated_at: new Date().toISOString() });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["purchase_order_items", selectedPO] });
      queryClient.invalidateQueries({ queryKey: ["purchase_orders"] });
      setIsLineOpen(false); lineForm.reset({ quantity: 1, unitPrice: 0 }); toast.success("Line item added");
    },
    onError: (e) => toast.error(e.message),
  });

  const updateStatusMutation = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await updateMut("purchase_orders", id, { status, updated_at: new Date().toISOString() }, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["purchase_orders"] }); toast.success("Status updated"); },
    onError: (e) => toast.error(e.message),
  });

  const receiveMutation = useMutation({
    mutationFn: async (orderId: string) => {
      if (!user) throw new Error("Not authenticated");
      const { data, error } = await dbRpc<{ invoice_id: string; invoice_number: string; items_received: number }>("receive_purchase_order", {
        _order_id: orderId, _user_id: user.id,
      });
      if (error) throw new Error(error.message);
      if (!data?.invoice_id) throw new Error("Goods were not received: no vendor bill came back.");
      return data;
    },
    onSuccess: (data: any, orderId: string) => {
      queryClient.invalidateQueries({ queryKey: ["purchase_orders"] });
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      queryClient.invalidateQueries({ queryKey: ["stock_movements"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard_stats_agg"] });
      // Purchase → Inventory + Finance: trigger downstream workflows
      if (tenant && user && data) {
        onPurchaseOrderReceived(tenant.id, user.id, data, orderId);
      } else {
        toast.success(`Goods received! Vendor bill ${data?.invoice_number} created.`);
      }
    },
    onError: (e) => toast.error(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await softDeleteMutation("purchase_orders", id, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["purchase_orders"] }); setDeletingId(null); toast.success("Deleted"); },
    onError: (e) => toast.error(e.message),
  });

  const createRuleMutation = useMutation({
    mutationFn: async (data: RuleFormData) => {
      if (!tenant) throw new Error("Not authenticated");
      await insertMutation("reorder_rules", {
        tenant_id: tenant.id, product_id: data.productId,
        vendor_id: data.vendorId || null, min_qty: data.minQty, reorder_qty: data.reorderQty,
      }, { tenantId: tenant.id });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["reorder_rules"] });
      setIsRuleOpen(false); ruleForm.reset({ minQty: 5, reorderQty: 20 }); toast.success("Reorder rule created");
    },
    onError: (e) => toast.error(e.message),
  });

  const toggleRuleMutation = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      await updateMut("reorder_rules", id, { is_active: active });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["reorder_rules"] }),
  });

  const fmt = formatCurrency;
  const poCount = orders.length;
  const totalSpend = orders.filter((o: any) => ["received", "billed"].includes(o.status)).reduce((s: number, o: any) => s + Number(o.total), 0);
  const pendingCount = orders.filter((o: any) => ["draft", "sent", "confirmed"].includes(o.status)).length;
  const lowStockProducts = products.filter((p: any) => {
    const rule = reorderRules.find((r: any) => r.product_id === p.id && r.is_active);
    return rule && p.stock_qty <= rule.min_qty;
  });

  const openCreate = () => {
    poForm.reset();
    const num = `PO-${String(orders.length + 1).padStart(4, "0")}`;
    poForm.setValue("orderNumber", num);
    setIsOpen(true);
  };

  if (isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="purchase"
        title="Purchase"
        description="Procurement, goods receipts & vendor bills"
        actions={<>
          <Button variant="outline" size="sm" onClick={() => {
            if (orders.length === 0) return;
            exportToCsv("purchase_orders", ["PO #", "Vendor", "Status", "Date", "Total"],
              orders.map((o: any) => [o.order_number, o.partners?.name || "", o.status, o.order_date, String(o.total)]));
          }}><Download className="h-4 w-4 mr-1" /> Export</Button>
          <Button variant="outline" size="sm" onClick={() => setIsRuleOpen(true)}><Settings2 className="h-4 w-4 mr-1" /> Reorder Rules</Button>
          <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> New Purchase Order</Button>
        </>}
      />

      {/* Create PO Dialog */}
      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Create Purchase Order</DialogTitle></DialogHeader>
          <form onSubmit={poForm.handleSubmit((d) => createPOMutation.mutate(d))} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2"><Label>PO Number</Label><Input {...poForm.register("orderNumber")} />{poForm.formState.errors.orderNumber && <p className="text-sm text-destructive">{poForm.formState.errors.orderNumber.message}</p>}</div>
              <div className="space-y-2"><Label>Vendor</Label><Input placeholder="Supplier Co." {...poForm.register("vendorName")} />{poForm.formState.errors.vendorName && <p className="text-sm text-destructive">{poForm.formState.errors.vendorName.message}</p>}</div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Expected Date</Label><Input type="date" {...poForm.register("expectedDate")} /></div>
              <div className="space-y-2"><Label>Notes</Label><Input placeholder="Optional" {...poForm.register("notes")} /></div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setIsOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createPOMutation.isPending}>{createPOMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Create</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Add Line Item Dialog */}
      <Dialog open={isLineOpen} onOpenChange={setIsLineOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Add Line Item</DialogTitle></DialogHeader>
          <form onSubmit={lineForm.handleSubmit((d) => addLineMutation.mutate(d))} className="space-y-4">
            <div className="space-y-2">
              <Label>Product</Label>
              <Select onValueChange={(v) => {
                lineForm.setValue("productId", v);
                const p = products.find((pr: any) => pr.id === v);
                if (p) lineForm.setValue("unitPrice", Number(p.cost));
              }}>
                <SelectTrigger><SelectValue placeholder="Select product" /></SelectTrigger>
                <SelectContent>{products.map((p: any) => <SelectItem key={p.id} value={p.id}>{p.name} (Cost: {fmt(Number(p.cost))})</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Quantity</Label><Input type="number" min="1" {...lineForm.register("quantity")} /></div>
              <div className="space-y-2"><Label>Unit Price ($)</Label><Input type="number" min="0" step="0.01" {...lineForm.register("unitPrice")} /></div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setIsLineOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={addLineMutation.isPending}>{addLineMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Add</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Reorder Rule Dialog */}
      <Dialog open={isRuleOpen} onOpenChange={setIsRuleOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Reorder Rules</DialogTitle></DialogHeader>
          {/* Existing rules */}
          {reorderRules.length > 0 && (
            <div className="max-h-48 overflow-y-auto mb-4">
              <Table>
                <TableHeader><TableRow><TableHead>Product</TableHead><TableHead>Min Qty</TableHead><TableHead>Reorder Qty</TableHead><TableHead>Active</TableHead></TableRow></TableHeader>
                <TableBody>
                  {reorderRules.map((r: any) => (
                    <TableRow key={r.id}>
                      <TableCell className="text-sm font-medium">{r.products?.name || "—"}</TableCell>
                      <TableCell>{r.min_qty}</TableCell>
                      <TableCell>{r.reorder_qty}</TableCell>
                      <TableCell>
                        <Switch checked={r.is_active} onCheckedChange={(v) => toggleRuleMutation.mutate({ id: r.id, active: v })} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          <form onSubmit={ruleForm.handleSubmit((d) => createRuleMutation.mutate(d))} className="space-y-4 border-t pt-4">
            <p className="text-sm font-medium">Add New Rule</p>
            <div className="space-y-2">
              <Label>Product</Label>
              <Select onValueChange={(v) => ruleForm.setValue("productId", v)}>
                <SelectTrigger><SelectValue placeholder="Select product" /></SelectTrigger>
                <SelectContent>{products.map((p: any) => <SelectItem key={p.id} value={p.id}>{p.name} (Stock: {p.stock_qty})</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Min Qty (trigger)</Label><Input type="number" min="0" {...ruleForm.register("minQty")} /></div>
              <div className="space-y-2"><Label>Reorder Qty</Label><Input type="number" min="1" {...ruleForm.register("reorderQty")} /></div>
            </div>
            {vendors.length > 0 && (
              <div className="space-y-2">
                <Label>Preferred Vendor (optional)</Label>
                <Select onValueChange={(v) => ruleForm.setValue("vendorId", v)}>
                  <SelectTrigger><SelectValue placeholder="Select vendor" /></SelectTrigger>
                  <SelectContent>{vendors.map((v: any) => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button type="submit" size="sm" disabled={createRuleMutation.isPending}>{createRuleMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Add Rule</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete dialog */}
      <AlertDialog open={!!deletingId} onOpenChange={(open) => !open && setDeletingId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete purchase order?</AlertDialogTitle><AlertDialogDescription>This will soft-delete the PO.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => deletingId && deleteMutation.mutate(deletingId)}>Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Low stock alert */}
      {lowStockProducts.length > 0 && (
        <Card className="border-warning/30 bg-warning/5">
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 mb-2">
              <ShieldAlert className="h-4 w-4 text-warning-emphasis" />
              <span className="text-sm font-semibold text-warning-emphasis">{lowStockProducts.length} product(s) below reorder threshold</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {lowStockProducts.map((p: any) => (
                <Badge key={p.id} variant="outline" className="bg-warning/10 text-warning-emphasis">
                  {p.name} (Stock: {p.stock_qty})
                </Badge>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {orders.length === 0 ? (
        <EmptyState icon={Truck} title="No purchase orders yet" description="Create your first purchase order to start procuring goods from vendors." actionLabel="Create First PO" onAction={openCreate} />
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              { label: "Purchase Orders", value: poCount },
              { label: "Total Spend", value: fmt(totalSpend) },
              { label: "Pending", value: pendingCount },
              { label: "Reorder Rules", value: reorderRules.filter((r: any) => r.is_active).length },
            ].map((kpi) => (
              <Card key={kpi.label}><CardContent className="pt-6"><p className="text-sm text-muted-foreground">{kpi.label}</p><p className="text-2xl font-bold mt-1">{kpi.value}</p></CardContent></Card>
            ))}
          </div>

          <Tabs defaultValue="orders">
            <TabsList className="w-full sm:w-auto">
              <TabsTrigger value="orders">Purchase Orders</TabsTrigger>
              <TabsTrigger value="items">Line Items {selectedPO ? `(${poItems.length})` : ""}</TabsTrigger>
            </TabsList>
            <TabsContent value="orders">
              <DataTable
                data={orders}
                searchPlaceholder="Search POs..."
                searchKeys={["order_number"]}
                filterKey="status"
                filterLabel="Status"
                filterOptions={[
                  { label: "Draft", value: "draft" },
                  { label: "Sent", value: "sent" },
                  { label: "Confirmed", value: "confirmed" },
                  { label: "Received", value: "received" },
                  { label: "Billed", value: "billed" },
                  { label: "Cancelled", value: "cancelled" },
                ]}
                columns={[
                  { key: "order_number", label: "PO #", sortable: true, render: (row: any) => (
                    <button className="font-medium text-primary hover:underline" onClick={() => setSelectedPO(row.id)}>{row.order_number}</button>
                  )},
                  { key: "vendor", label: "Vendor", sortable: true, getValue: (row: any) => row.partners?.name || "", render: (row: any) => row.partners?.name || "—" },
                  { key: "status", label: "Status", sortable: true, render: (row: any) => <Badge className={statusColors[row.status] || ""}>{row.status}</Badge> },
                  { key: "order_date", label: "Date", sortable: true, className: "hidden sm:table-cell", render: (row: any) => new Date(row.order_date).toLocaleDateString() },
                  { key: "total", label: "Total", sortable: true, className: "text-right", getValue: (row: any) => Number(row.total), render: (row: any) => <span className="font-semibold">{fmt(Number(row.total))}</span> },
                  {
                    key: "actions", label: "", render: (row: any) => (
                      <div className="flex items-center gap-1">
                        {row.status === "draft" && (
                          <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => { setSelectedPO(row.id); setIsLineOpen(true); }}>
                            <Plus className="h-3 w-3 mr-1" />Add Items
                          </Button>
                        )}
                        {STATUS_FLOW[row.status] && (
                          <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => updateStatusMutation.mutate({ id: row.id, status: STATUS_FLOW[row.status] })}>
                            <ArrowRight className="h-3 w-3 mr-1" />{STATUS_FLOW[row.status]}
                          </Button>
                        )}
                        {(row.status === "confirmed" || row.status === "sent") && (
                          <Button variant="ghost" size="sm" className="h-7 text-xs text-success" onClick={() => receiveMutation.mutate(row.id)} disabled={receiveMutation.isPending}>
                            <PackageCheck className="h-3 w-3 mr-1" />Receive
                          </Button>
                        )}
                        {row.status === "draft" && (
                          <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setDeletingId(row.id)}><Trash2 className="h-3 w-3" /></Button>
                        )}
                      </div>
                    ),
                  },
                ] as Column<any>[]}
              />
            </TabsContent>
            <TabsContent value="items">
              {!selectedPO ? (
                <Card><CardContent className="py-8 text-center text-muted-foreground text-sm">Click a PO number to view its line items</CardContent></Card>
              ) : (
                <Card className="overflow-x-auto">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm font-medium">
                      Items for {orders.find((o: any) => o.id === selectedPO)?.order_number || "—"}
                    </CardTitle>
                  </CardHeader>
                  <Table>
                    <TableHeader><TableRow><TableHead>Product</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Unit Price</TableHead><TableHead className="text-right">Subtotal</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {poItems.length === 0 ? (
                        <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground py-8">No items yet. Add items from the orders tab.</TableCell></TableRow>
                      ) : poItems.map((item: any) => (
                        <TableRow key={item.id}>
                          <TableCell className="font-medium">{item.products?.name || item.description || "—"}</TableCell>
                          <TableCell className="text-right">{item.quantity}</TableCell>
                          <TableCell className="text-right">{fmt(Number(item.unit_price))}</TableCell>
                          <TableCell className="text-right font-semibold">{fmt(Number(item.subtotal))}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Card>
              )}
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}
