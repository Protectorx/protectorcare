import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { Plus, Shield, Trash2, GripVertical } from "lucide-react";
import { logAuditAction } from "@/lib/audit-log";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

export default function ComplianceChecklistManager() {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [itemOpen, setItemOpen] = useState(false);
  const [selectedChecklist, setSelectedChecklist] = useState<string | null>(null);
  const [checklistForm, setChecklistForm] = useState({ name: "", description: "", is_default: false });
  const [itemForm, setItemForm] = useState({
    label: "", description: "", item_type: "checkbox", is_mandatory: true,
    requires_photo: false, requires_notes: false, condition_trigger: "", sort_order: 0,
  });

  const { data: checklists = [] } = useQuery({
    queryKey: ["compliance_checklists", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("compliance_checklists")
        .select("*")
        .eq("is_active", true)
        .order("created_at", { ascending: false });
      if (error) throw error; return data ?? [];
    },
    enabled: !!tenantId,
  });

  const { data: items = [] } = useQuery({
    queryKey: ["checklist_items", selectedChecklist],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("compliance_checklist_items")
        .select("*")
        .eq("checklist_id", selectedChecklist!)
        .order("sort_order");
      if (error) throw error; return data ?? [];
    },
    enabled: !!selectedChecklist,
  });

  const createChecklist = useMutation({
    mutationFn: async () => {
      await insertMutation("compliance_checklists", {
        tenant_id: tenantId!,
        name: checklistForm.name,
        description: checklistForm.description || null,
        is_default: checklistForm.is_default,
        created_by: user?.id,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["compliance_checklists"] });
      logAuditAction(tenantId, user?.id, "created", "compliance_checklist");
      toast.success("Checklist created");
      setCreateOpen(false);
      setChecklistForm({ name: "", description: "", is_default: false });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const addItem = useMutation({
    mutationFn: async () => {
      await insertMutation("compliance_checklist_items", {
        checklist_id: selectedChecklist!,
        tenant_id: tenantId!,
        ...itemForm,
        condition_trigger: itemForm.condition_trigger || null,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["checklist_items"] });
      toast.success("Item added");
      setItemOpen(false);
      setItemForm({ label: "", description: "", item_type: "checkbox", is_mandatory: true, requires_photo: false, requires_notes: false, condition_trigger: "", sort_order: 0 });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const deleteItem = useMutation({
    mutationFn: async (id: string) => {
      await migrateMutation("compliance_checklist_items", "delete", {}, { id: id });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["checklist_items"] });
      toast.success("Item removed");
    },
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold flex items-center gap-2">
            <Shield className="h-5 w-5 text-primary" />
            Compliance Checklists
          </h3>
          <p className="text-sm text-muted-foreground">Define what workers must complete before ending a shift</p>
        </div>
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogTrigger asChild>
            <Button><Plus className="h-4 w-4 mr-2" />New Checklist</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Create Compliance Checklist</DialogTitle></DialogHeader>
            <div className="grid gap-3">
              <Input
                placeholder="Checklist name (e.g. Standard NDIS Shift)"
                value={checklistForm.name}
                onChange={e => setChecklistForm(f => ({ ...f, name: e.target.value }))}
              />
              <Textarea
                placeholder="Description (optional)"
                value={checklistForm.description}
                onChange={e => setChecklistForm(f => ({ ...f, description: e.target.value }))}
                rows={2}
              />
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={checklistForm.is_default}
                  onCheckedChange={v => setChecklistForm(f => ({ ...f, is_default: !!v }))}
                />
                Set as default checklist for all shifts
              </label>
              <Button onClick={() => createChecklist.mutate()} disabled={!checklistForm.name.trim()}>
                Create Checklist
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      {/* Checklists list */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {checklists.map((cl: any) => (
          <Card
            key={cl.id}
            className={`cursor-pointer transition-colors ${selectedChecklist === cl.id ? "border-primary" : "hover:border-primary/50"}`}
            onClick={() => setSelectedChecklist(cl.id)}
          >
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <p className="font-medium text-sm">{cl.name}</p>
                {cl.is_default && <Badge variant="default" className="text-[10px]">Default</Badge>}
              </div>
              {cl.description && <p className="text-xs text-muted-foreground mt-1">{cl.description}</p>}
            </CardContent>
          </Card>
        ))}
        {checklists.length === 0 && (
          <p className="text-sm text-muted-foreground col-span-full text-center py-4">
            No checklists configured. Create one to enforce compliance.
          </p>
        )}
      </div>

      {/* Checklist items */}
      {selectedChecklist && (
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm">Checklist Items</CardTitle>
              <Dialog open={itemOpen} onOpenChange={setItemOpen}>
                <DialogTrigger asChild>
                  <Button size="sm"><Plus className="h-3.5 w-3.5 mr-1" />Add Item</Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader><DialogTitle>Add Checklist Item</DialogTitle></DialogHeader>
                  <div className="grid gap-3">
                    <Input
                      placeholder="Item label (e.g. Client welfare check completed)"
                      value={itemForm.label}
                      onChange={e => setItemForm(f => ({ ...f, label: e.target.value }))}
                    />
                    <Textarea
                      placeholder="Description / instructions (optional)"
                      value={itemForm.description}
                      onChange={e => setItemForm(f => ({ ...f, description: e.target.value }))}
                      rows={2}
                    />
                    <Select value={itemForm.item_type} onValueChange={v => setItemForm(f => ({ ...f, item_type: v }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="checkbox">Checkbox (Yes/No)</SelectItem>
                        <SelectItem value="text">Text Input</SelectItem>
                        <SelectItem value="photo">Photo Upload</SelectItem>
                        <SelectItem value="select">Dropdown Select</SelectItem>
                      </SelectContent>
                    </Select>
                    <div className="flex flex-wrap gap-4">
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox checked={itemForm.is_mandatory} onCheckedChange={v => setItemForm(f => ({ ...f, is_mandatory: !!v }))} />
                        Mandatory
                      </label>
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox checked={itemForm.requires_photo} onCheckedChange={v => setItemForm(f => ({ ...f, requires_photo: !!v }))} />
                        Requires photo
                      </label>
                    </div>
                    <Input
                      placeholder="Condition trigger (e.g. 'incident') — leave empty for always"
                      value={itemForm.condition_trigger}
                      onChange={e => setItemForm(f => ({ ...f, condition_trigger: e.target.value }))}
                    />
                    <Input
                      type="number"
                      placeholder="Sort order"
                      value={itemForm.sort_order}
                      onChange={e => setItemForm(f => ({ ...f, sort_order: parseInt(e.target.value) || 0 }))}
                    />
                    <Button onClick={() => addItem.mutate()} disabled={!itemForm.label.trim()}>
                      Add Item
                    </Button>
                  </div>
                </DialogContent>
              </Dialog>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Item</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Mandatory</TableHead>
                  <TableHead>Condition</TableHead>
                  <TableHead className="w-[60px]"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-6 text-muted-foreground">
                      No items. Add checklist items to enforce compliance.
                    </TableCell>
                  </TableRow>
                ) : items.map((item: any) => (
                  <TableRow key={item.id}>
                    <TableCell>
                      <p className="font-medium text-sm">{item.label}</p>
                      {item.description && <p className="text-xs text-muted-foreground">{item.description}</p>}
                    </TableCell>
                    <TableCell><Badge variant="outline" className="text-[10px]">{item.item_type}</Badge></TableCell>
                    <TableCell>{item.is_mandatory ? <Badge variant="destructive" className="text-[10px]">Required</Badge> : <Badge variant="secondary" className="text-[10px]">Optional</Badge>}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{item.condition_trigger || "Always"}</TableCell>
                    <TableCell>
                      <Button variant="ghost" size="icon" onClick={() => deleteItem.mutate(item.id)}>
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
