import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Plus, Pencil, Trash2, Phone, Mail, AlertCircle } from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

interface ContactForm {
  client_id: string;
  name: string;
  relationship: string;
  phone: string;
  email: string;
  is_primary: boolean;
  is_emergency: boolean;
  notes: string;
}

const emptyForm: ContactForm = {
  client_id: "",
  name: "",
  relationship: "",
  phone: "",
  email: "",
  is_primary: false,
  is_emergency: false,
  notes: "",
};

export default function ClientContactsTab() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<ContactForm>(emptyForm);
  const [filterClient, setFilterClient] = useState("");

  const { data: clients = [] } = useQuery({
    queryKey: ["clients", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("clients")
        .select("id, name")
        .eq("tenant_id", tenantId!)
        .is("deleted_at", null)
        .order("name");
      return data;
    },
    enabled: !!tenantId,
  });

  const { data: contacts = [], isLoading } = useQuery({
    queryKey: ["client_contacts", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("client_contacts")
        .select("*")
        .eq("tenant_id", tenantId!)
        .order("name");
      return data as any[];
    },
    enabled: !!tenantId,
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!form.client_id) throw new Error("Please select a client");
      const payload = {
        client_id: form.client_id,
        tenant_id: tenantId!,
        name: form.name,
        relationship: form.relationship || null,
        phone: form.phone || null,
        email: form.email || null,
        is_primary: form.is_primary,
        is_emergency: form.is_emergency,
        notes: form.notes || null,
        updated_at: new Date().toISOString(),
      };
      if (editId) {
        await updateMutation("client_contacts", editId, payload);
      } else {
        await insertMutation("client_contacts", payload);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client_contacts"] });
      toast.success(editId ? "Contact updated" : "Contact added");
      setOpen(false);
      setEditId(null);
      setForm(emptyForm);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      await migrateMutation("client_contacts", "delete", {}, { id: id });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client_contacts"] });
      toast.success("Contact removed");
    },
  });

  const openEdit = (c: any) => {
    setEditId(c.id);
    setForm({
      client_id: c.client_id,
      name: c.name,
      relationship: c.relationship || "",
      phone: c.phone || "",
      email: c.email || "",
      is_primary: c.is_primary,
      is_emergency: c.is_emergency,
      notes: c.notes || "",
    });
    setOpen(true);
  };

  const getClientName = (clientId: string) =>
    clients.find((c: any) => c.id === clientId)?.name || "Unknown";

  const filtered = contacts.filter((c: any) =>
    !filterClient || getClientName(c.client_id).toLowerCase().includes(filterClient.toLowerCase()) ||
    c.name.toLowerCase().includes(filterClient.toLowerCase())
  );

  const set = (key: keyof ContactForm, val: any) => setForm((f) => ({ ...f, [key]: val }));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <Input placeholder="Search contacts…" value={filterClient} onChange={(e) => setFilterClient(e.target.value)} className="max-w-sm" />
        <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setEditId(null); setForm(emptyForm); } }}>
          <DialogTrigger asChild>
            <Button><Plus className="h-4 w-4 mr-2" />Add Contact</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>{editId ? "Edit Contact" : "Add Family/Guardian Contact"}</DialogTitle></DialogHeader>
            <div className="grid gap-3">
              <Select value={form.client_id} onValueChange={(v) => set("client_id", v)}>
                <SelectTrigger><SelectValue placeholder="Select client *" /></SelectTrigger>
                <SelectContent>
                  {clients.map((c: any) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input placeholder="Contact Name *" value={form.name} onChange={(e) => set("name", e.target.value)} />
              <Input placeholder="Relationship (e.g. Mother, Guardian)" value={form.relationship} onChange={(e) => set("relationship", e.target.value)} />
              <div className="grid grid-cols-2 gap-3">
                <Input placeholder="Phone" value={form.phone} onChange={(e) => set("phone", e.target.value)} />
                <Input placeholder="Email" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} />
              </div>
              <div className="flex gap-6">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={form.is_primary} onCheckedChange={(v) => set("is_primary", !!v)} />
                  Primary Contact
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={form.is_emergency} onCheckedChange={(v) => set("is_emergency", !!v)} />
                  Emergency Contact
                </label>
              </div>
              <Textarea placeholder="Notes" value={form.notes} onChange={(e) => set("notes", e.target.value)} rows={2} />
              <Button onClick={() => save.mutate()} disabled={!form.name || !form.client_id || save.isPending} className="w-full">
                {save.isPending ? "Saving…" : editId ? "Update" : "Add Contact"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <Card><CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Client</TableHead>
              <TableHead>Name</TableHead>
              <TableHead>Relationship</TableHead>
              <TableHead>Contact</TableHead>
              <TableHead>Flags</TableHead>
              <TableHead className="w-[80px]">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow><TableCell colSpan={6} className="text-center py-8 text-muted-foreground">Loading…</TableCell></TableRow>
            ) : filtered.length === 0 ? (
              <TableRow><TableCell colSpan={6} className="text-center py-8 text-muted-foreground">No contacts yet.</TableCell></TableRow>
            ) : filtered.map((c: any) => (
              <TableRow key={c.id}>
                <TableCell className="font-medium">{getClientName(c.client_id)}</TableCell>
                <TableCell>{c.name}</TableCell>
                <TableCell className="text-sm text-muted-foreground">{c.relationship || "—"}</TableCell>
                <TableCell className="text-sm">
                  {c.phone && <div className="flex items-center gap-1"><Phone className="h-3 w-3" />{c.phone}</div>}
                  {c.email && <div className="flex items-center gap-1"><Mail className="h-3 w-3" />{c.email}</div>}
                </TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    {c.is_primary && <Badge variant="default" className="text-xs">Primary</Badge>}
                    {c.is_emergency && <Badge variant="destructive" className="text-xs gap-1"><AlertCircle className="h-3 w-3" />Emergency</Badge>}
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    <Button variant="ghost" size="icon" onClick={() => openEdit(c)}><Pencil className="h-4 w-4" /></Button>
                    <Button variant="ghost" size="icon" onClick={() => remove.mutate(c.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
    </div>
  );
}
