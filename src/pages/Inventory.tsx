import { useState } from "react";
import { Plus, Loader2, Package, Download, Trash2, Pencil, ArrowDownUp } from "lucide-react";
import { exportToCsv } from "@/lib/export-csv";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { insertMutation, updateMutation as updateMut, softDeleteMutation } from "@/lib/migrate-mutation";
import { useAuth } from "@/contexts/AuthContext";
import { logAuditAction } from "@/lib/audit-log";
import { EmptyState } from "@/components/EmptyState";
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
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { dbRpc } from "@/integrations/supabase/db";
import { ModuleHeader } from "@/components/ModuleHeader";

const productSchema = z.object({
  name: z.string().min(2),
  sku: z.string().optional(),
  price: z.coerce.number().min(0),
  cost: z.coerce.number().min(0),
  category: z.string().optional(),
  stockQty: z.coerce.number().int().min(0),
});
type ProductFormData = z.infer<typeof productSchema>;

const warehouseSchema = z.object({ name: z.string().min(2), location: z.string().optional() });
type WarehouseFormData = z.infer<typeof warehouseSchema>;

const stockMoveSchema = z.object({
  productId: z.string().min(1, "Select a product"),
  warehouseId: z.string().optional(),
  type: z.enum(["in", "out", "adjustment"]),
  quantity: z.coerce.number().int().min(1),
  reference: z.string().optional(),
});
type StockMoveFormData = z.infer<typeof stockMoveSchema>;

export default function Inventory() {
  const [isOpen, setIsOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [isWhOpen, setIsWhOpen] = useState(false);
  const [isMoveOpen, setIsMoveOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const { register, handleSubmit, reset, setValue, formState: { errors } } = useForm<z.input<typeof productSchema>, unknown, ProductFormData>({ resolver: zodResolver(productSchema), defaultValues: { stockQty: 0, price: 0, cost: 0 } });
  const whForm = useForm<WarehouseFormData>({ resolver: zodResolver(warehouseSchema) });
  const moveForm = useForm<z.input<typeof stockMoveSchema>, unknown, StockMoveFormData>({ resolver: zodResolver(stockMoveSchema), defaultValues: { type: "in", quantity: 1 } });

  const { data: products = [], isLoading } = useQuery({
    queryKey: ["products"],
    queryFn: async () => { const { data, error } = await supabase.from("products").select("*").eq("tenant_id", tenant!.id).is("deleted_at", null).order("name").limit(50);
    if (error) throw error; return data; },
    enabled: !!tenant,
    staleTime: 30_000,
  });

  const { data: warehouses = [] } = useQuery({
    queryKey: ["warehouses"],
    queryFn: async () => { const { data, error } = await supabase.from("warehouses").select("*").eq("tenant_id", tenant!.id).order("name");
    if (error) throw error; return data; },
    enabled: !!tenant,
    staleTime: 30_000,
  });

  const { data: movements = [] } = useQuery({
    queryKey: ["stock_movements"],
    queryFn: async () => { const { data, error } = await supabase.from("stock_movements").select("*, products(name), warehouses(name)").eq("tenant_id", tenant!.id).order("created_at", { ascending: false }).limit(50);
    if (error) throw error; return data; },
    enabled: !!tenant,
    staleTime: 30_000,
  });

  const createMutation = useMutation({
    mutationFn: async (data: ProductFormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      const prod = await insertMutation<{ id: string }>("products", {
        tenant_id: tenant.id, name: data.name, sku: data.sku || null,
        price: data.price, cost: data.cost, category: data.category || null, stock_qty: data.stockQty,
      }, { select: "id", single: true, tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["products"] }); closeProductDialog(); toast.success("Product added"); },
    onError: (e) => toast.error(e.message),
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: ProductFormData }) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await updateMut("products", id, {
        name: data.name, sku: data.sku || null, price: data.price, cost: data.cost,
        category: data.category || null, stock_qty: data.stockQty,
      }, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["products"] }); closeProductDialog(); toast.success("Product updated"); },
    onError: (e) => toast.error(e.message),
  });

  const createWhMutation = useMutation({
    mutationFn: async (data: WarehouseFormData) => {
      if (!tenant) throw new Error("Not authenticated");
      await insertMutation("warehouses", { tenant_id: tenant.id, name: data.name, location: data.location || null }, { tenantId: tenant.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["warehouses"] }); setIsWhOpen(false); whForm.reset(); toast.success("Warehouse added"); },
    onError: (e) => toast.error(e.message),
  });

  const createMoveMutation = useMutation({
    mutationFn: async (data: StockMoveFormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      const { error } = await dbRpc("adjust_stock", {
        _product_id: data.productId,
        _tenant_id: tenant.id,
        _type: data.type,
        _quantity: data.quantity,
        _warehouse_id: data.warehouseId || null,
        _reference: data.reference || null,
        _created_by: user.id,
      });
      if (error) throw error;
      logAuditAction(tenant.id, user.id, "created", "stock_movement", undefined, null, { product_id: data.productId, type: data.type, quantity: data.quantity });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["stock_movements"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      setIsMoveOpen(false); moveForm.reset(); toast.success("Stock movement recorded");
    },
    onError: (e) => toast.error(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await softDeleteMutation("products", id, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["products"] }); setDeletingId(null); toast.success("Product deleted"); },
    onError: (e) => toast.error(e.message),
  });

  const closeProductDialog = () => { setIsOpen(false); setEditing(null); reset(); };

  const openEdit = (p: any) => {
    setEditing(p);
    setValue("name", p.name);
    setValue("sku", p.sku || "");
    setValue("price", Number(p.price));
    setValue("cost", Number(p.cost));
    setValue("category", p.category || "");
    setValue("stockQty", p.stock_qty);
    setIsOpen(true);
  };

  const openCreate = () => { setEditing(null); reset({ stockQty: 0, price: 0, cost: 0 }); setIsOpen(true); };

  const fmt = (v: number) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(v);
  const totalValue = products.reduce((s: number, p: any) => s + Number(p.price) * p.stock_qty, 0);

  if (isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="inventory"
        title="Inventory"
        description="Products, warehouses & stock"
        actions={<>
          <Button variant="outline" size="sm" onClick={() => {
            if (products.length === 0) return;
            exportToCsv("products", ["Name", "SKU", "Category", "Price", "Stock"],
              products.map((p: any) => [p.name, p.sku || "", p.category || "", String(p.price), String(p.stock_qty)]));
          }}><Download className="h-4 w-4 mr-1" /> Export</Button>
          <Button variant="outline" size="sm" onClick={() => setIsWhOpen(true)}><Plus className="h-4 w-4 mr-1" /> Warehouse</Button>
          <Button variant="outline" size="sm" onClick={() => setIsMoveOpen(true)}><ArrowDownUp className="h-4 w-4 mr-1" /> Stock Move</Button>
          <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> Add Product</Button>
        </>}
      />

      {/* Product dialog */}
      <Dialog open={isOpen} onOpenChange={(open) => { if (!open) closeProductDialog(); else setIsOpen(true); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{editing ? "Edit Product" : "Add Product"}</DialogTitle></DialogHeader>
          <form onSubmit={handleSubmit((d) => editing ? updateMutation.mutate({ id: editing.id, data: d }) : createMutation.mutate(d))} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Name</Label><Input {...register("name")} />{errors.name && <p className="text-sm text-destructive">{errors.name.message}</p>}</div>
              <div className="space-y-2"><Label>SKU</Label><Input {...register("sku")} /></div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-2"><Label>Price ($)</Label><Input type="number" min="0" step="0.01" {...register("price")} /></div>
              <div className="space-y-2"><Label>Cost ($)</Label><Input type="number" min="0" step="0.01" {...register("cost")} /></div>
              <div className="space-y-2"><Label>Stock Qty</Label><Input type="number" min="0" {...register("stockQty")} /></div>
            </div>
            <div className="space-y-2"><Label>Category</Label><Input placeholder="e.g., Electronics" {...register("category")} /></div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={closeProductDialog}>Cancel</Button>
              <Button type="submit" disabled={createMutation.isPending || updateMutation.isPending}>
                {(createMutation.isPending || updateMutation.isPending) && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {editing ? "Save" : "Add"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Warehouse dialog */}
      <Dialog open={isWhOpen} onOpenChange={setIsWhOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Add Warehouse</DialogTitle></DialogHeader>
          <form onSubmit={whForm.handleSubmit((d) => createWhMutation.mutate(d))} className="space-y-4">
            <div className="space-y-2"><Label>Name</Label><Input {...whForm.register("name")} /></div>
            <div className="space-y-2"><Label>Location</Label><Input placeholder="City, Country" {...whForm.register("location")} /></div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setIsWhOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createWhMutation.isPending}>{createWhMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Add</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Stock Movement dialog */}
      <Dialog open={isMoveOpen} onOpenChange={setIsMoveOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Record Stock Movement</DialogTitle></DialogHeader>
          <form onSubmit={moveForm.handleSubmit((d) => createMoveMutation.mutate(d))} className="space-y-4">
            <div className="space-y-2">
              <Label>Product</Label>
              <Select onValueChange={(v) => moveForm.setValue("productId", v)}>
                <SelectTrigger><SelectValue placeholder="Select product" /></SelectTrigger>
                <SelectContent>{products.map((p: any) => <SelectItem key={p.id} value={p.id}>{p.name} (Stock: {p.stock_qty})</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Type</Label>
                <Select defaultValue="in" onValueChange={(v) => moveForm.setValue("type", v as any)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="in">Stock In</SelectItem>
                    <SelectItem value="out">Stock Out</SelectItem>
                    <SelectItem value="adjustment">Adjustment</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2"><Label>Quantity</Label><Input type="number" min="1" {...moveForm.register("quantity")} /></div>
            </div>
            {warehouses.length > 0 && (
              <div className="space-y-2">
                <Label>Warehouse (optional)</Label>
                <Select onValueChange={(v) => moveForm.setValue("warehouseId", v)}>
                  <SelectTrigger><SelectValue placeholder="Select warehouse" /></SelectTrigger>
                  <SelectContent>{warehouses.map((w: any) => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-2"><Label>Reference</Label><Input placeholder="PO-001, Return, etc." {...moveForm.register("reference")} /></div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setIsMoveOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createMoveMutation.isPending}>{createMoveMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Record</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deletingId} onOpenChange={(open) => !open && setDeletingId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete product?</AlertDialogTitle><AlertDialogDescription>This will soft-delete the product.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => deletingId && deleteMutation.mutate(deletingId)}>Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {products.length === 0 && warehouses.length === 0 ? (
        <EmptyState icon={Package} title="No products yet" description="Add your products and warehouses to start tracking inventory." actionLabel="Add First Product" onAction={openCreate} />
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              { label: "Products", value: products.length },
              { label: "Total Stock", value: products.reduce((s: number, p: any) => s + p.stock_qty, 0) },
              { label: "Inventory Value", value: fmt(totalValue) },
              { label: "Warehouses", value: warehouses.length },
            ].map((kpi) => (
              <Card key={kpi.label}><CardContent className="pt-6"><p className="text-sm text-muted-foreground">{kpi.label}</p><p className="text-2xl font-bold mt-1">{kpi.value}</p></CardContent></Card>
            ))}
          </div>

          <Tabs defaultValue="products">
            <TabsList className="w-full sm:w-auto"><TabsTrigger value="products">Products</TabsTrigger><TabsTrigger value="warehouses">Warehouses</TabsTrigger><TabsTrigger value="movements">Stock Movements</TabsTrigger></TabsList>
            <TabsContent value="products">
              <DataTable
                data={products}
                searchPlaceholder="Search products..."
                searchKeys={["name", "sku", "category"]}
                filterKey="category"
                filterLabel="Category"
                filterOptions={[...new Set(products.map((p: any) => p.category).filter(Boolean))].map((c) => ({ label: c as string, value: c as string }))}
                columns={[
                  { key: "name", label: "Name", sortable: true, render: (row: any) => <span className="font-medium">{row.name}</span> },
                  { key: "sku", label: "SKU", sortable: true, className: "hidden sm:table-cell", render: (row: any) => <span className="text-muted-foreground">{row.sku || "—"}</span> },
                  { key: "category", label: "Category", sortable: true, className: "hidden md:table-cell", render: (row: any) => row.category ? <Badge variant="outline">{row.category}</Badge> : "—" },
                  { key: "price", label: "Price", sortable: true, className: "text-right", getValue: (row: any) => Number(row.price), render: (row: any) => fmt(Number(row.price)) },
                  { key: "stock_qty", label: "Stock", sortable: true, className: "text-right", getValue: (row: any) => row.stock_qty, render: (row: any) => <Badge variant={row.stock_qty < 10 ? "destructive" : "secondary"}>{row.stock_qty}</Badge> },
                  {
                    key: "actions", label: "", render: (row: any) => (
                      <div className="flex items-center gap-1">
                        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEdit(row)}><Pencil className="h-3 w-3" /></Button>
                        <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setDeletingId(row.id)}><Trash2 className="h-3 w-3" /></Button>
                      </div>
                    ),
                  },
                ] as Column<any>[]}
              />
            </TabsContent>
            <TabsContent value="warehouses">
              <Card className="overflow-x-auto">
                <Table>
                  <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Location</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {warehouses.length === 0 ? (
                      <TableRow><TableCell colSpan={3} className="text-center text-muted-foreground py-8">No warehouses yet</TableCell></TableRow>
                    ) : warehouses.map((w: any) => (
                      <TableRow key={w.id} className="data-table-row">
                        <TableCell className="font-medium">{w.name}</TableCell>
                        <TableCell>{w.location || "—"}</TableCell>
                        <TableCell><Badge variant={w.is_active ? "secondary" : "outline"}>{w.is_active ? "Active" : "Inactive"}</Badge></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Card>
            </TabsContent>
            <TabsContent value="movements">
              <Card className="overflow-x-auto">
                <Table>
                  <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Product</TableHead><TableHead>Type</TableHead><TableHead>Warehouse</TableHead><TableHead className="text-right">Qty</TableHead><TableHead>Reference</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {movements.length === 0 ? (
                      <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-8">No stock movements yet</TableCell></TableRow>
                    ) : movements.map((m: any) => (
                      <TableRow key={m.id} className="data-table-row">
                        <TableCell className="text-sm">{new Date(m.created_at).toLocaleDateString()}</TableCell>
                        <TableCell className="font-medium">{m.products?.name || "—"}</TableCell>
                        <TableCell><Badge variant="outline" className={m.type === "in" ? "bg-success/10 text-success" : m.type === "out" ? "bg-destructive/10 text-destructive" : ""}>{m.type}</Badge></TableCell>
                        <TableCell>{m.warehouses?.name || "—"}</TableCell>
                        <TableCell className="text-right font-semibold">{m.quantity}</TableCell>
                        <TableCell className="text-muted-foreground">{m.reference || "—"}{(m as any).order_id && <Badge variant="outline" className="ml-1 text-xs bg-info/10 text-info">SO</Badge>}</TableCell>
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
