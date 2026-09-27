import { useState } from "react";
import { Plus, Loader2, Trash2, Package, Pencil, Check, X } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

export default function CatalogItemsManager({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [price, setPrice] = useState("");
  const [taxRate, setTaxRate] = useState("0");
  const [category, setCategory] = useState("");

  // Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editPrice, setEditPrice] = useState("");
  const [editTaxRate, setEditTaxRate] = useState("0");

  const { data: items = [], isLoading } = useQuery({
    queryKey: ["catalog_items", tenant?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("catalog_items")
        .select("*")
        .eq("tenant_id", tenant!.id)
        .eq("is_active", true)
        .order("name")
        .limit(500);
      if (error) throw error;
      return (data || []) as any[];
    },
    enabled: !!tenant && open,
  });

  const addMutation = useMutation({
    mutationFn: async () => {
      if (!tenant || !user) throw new Error("Not authenticated");
      if (!name.trim()) throw new Error("Name is required");
      await insertMutation("catalog_items", {
        tenant_id: tenant.id,
        name: name.trim(),
        description: description.trim(),
        default_price: Number(price) || 0,
        default_tax_rate: Number(taxRate) || 0,
        category: category.trim(),
        created_by: user.id,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["catalog_items"] });
      setName("");
      setDescription("");
      setPrice("");
      setTaxRate("0");
      setCategory("");
      toast.success("Item added to catalog");
    },
    onError: (e) => toast.error(e.message),
  });

  const updateMutation = useMutation({
    mutationFn: async (id: string) => {
      if (!editName.trim()) throw new Error("Name is required");
      const { error } = await supabase
        .from("catalog_items")
        .update({
          name: editName.trim(),
          description: editDescription.trim(),
          default_price: Number(editPrice) || 0,
          default_tax_rate: Number(editTaxRate) || 0,
          updated_at: new Date().toISOString(),
        } as any)
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["catalog_items"] });
      setEditingId(null);
      toast.success("Item updated");
    },
    onError: (e) => toast.error(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase
        .from("catalog_items")
        .update({ is_active: false } as any)
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["catalog_items"] });
      toast.success("Item removed");
    },
    onError: (e: any) => toast.error(e?.message ?? "Something went wrong"),
  });

  const startEdit = (item: any) => {
    setEditingId(item.id);
    setEditName(item.name);
    setEditDescription(item.description || "");
    setEditPrice(String(item.default_price));
    setEditTaxRate(String(item.default_tax_rate));
  };

  const cancelEdit = () => setEditingId(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Package className="h-5 w-5" /> Service / Product Catalog
          </DialogTitle>
        </DialogHeader>

        <p className="text-sm text-muted-foreground">
          Add reusable items here. When creating invoices, you can quickly pick items from this catalog.
        </p>

        {/* Add new item form */}
        <div className="grid grid-cols-[1fr_1fr_90px_70px_90px] gap-2 items-end">
          <div className="space-y-1">
            <Label className="text-xs">Name *</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Cleaning Service" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Description</Label>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Optional detail" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Price</Label>
            <Input type="number" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Tax %</Label>
            <Input type="number" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} />
          </div>
          <Button onClick={() => addMutation.mutate()} disabled={addMutation.isPending} size="sm" className="h-9">
            {addMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Plus className="h-4 w-4 mr-1" /> Add</>}
          </Button>
        </div>

        {/* Items list */}
        {isLoading ? (
          <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : items.length === 0 ? (
          <p className="text-center text-muted-foreground text-sm py-8">No catalog items yet. Add your first item above.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Description</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead className="text-right">Tax %</TableHead>
                <TableHead className="w-20"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item: any) => (
                <TableRow key={item.id}>
                  {editingId === item.id ? (
                    <>
                      <TableCell><Input value={editName} onChange={(e) => setEditName(e.target.value)} className="h-8" /></TableCell>
                      <TableCell><Input value={editDescription} onChange={(e) => setEditDescription(e.target.value)} className="h-8" /></TableCell>
                      <TableCell><Input type="number" value={editPrice} onChange={(e) => setEditPrice(e.target.value)} className="h-8 text-right w-20" /></TableCell>
                      <TableCell><Input type="number" value={editTaxRate} onChange={(e) => setEditTaxRate(e.target.value)} className="h-8 text-right w-16" /></TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => updateMutation.mutate(item.id)} disabled={updateMutation.isPending}>
                            <Check className="h-3 w-3 text-success" />
                          </Button>
                          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={cancelEdit}>
                            <X className="h-3 w-3" />
                          </Button>
                        </div>
                      </TableCell>
                    </>
                  ) : (
                    <>
                      <TableCell className="font-medium">{item.name}</TableCell>
                      <TableCell className="text-muted-foreground">{item.description || "—"}</TableCell>
                      <TableCell className="text-right">${item.default_price}</TableCell>
                      <TableCell className="text-right">{item.default_tax_rate}%</TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => startEdit(item)}>
                            <Pencil className="h-3 w-3" />
                          </Button>
                          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => deleteMutation.mutate(item.id)}>
                            <Trash2 className="h-3 w-3 text-destructive" />
                          </Button>
                        </div>
                      </TableCell>
                    </>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </DialogContent>
    </Dialog>
  );
}
