import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/EmptyState";
import { toast } from "sonner";
import { Plus, Search, BookOpen, Trash2 } from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";

const HCP_CATEGORIES = [
  "Personal Care",
  "Domestic Assistance",
  "Social Support",
  "Nursing",
  "Allied Health",
  "Transport",
  "Meal Preparation",
  "Home Maintenance",
  "Assistive Technology",
  "Care Management",
];

export default function HCPPriceGuide() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    service_code: "",
    service_name: "",
    service_category: "care_services",
    hcp_level: "1",
    unit: "Hour",
    price_per_unit: "",
    government_subsidy_rate: "",
    client_contribution: "",
    effective_from: "",
    effective_to: "",
  });

  const { data: items = [], isLoading } = useQuery({
    queryKey: ["hcp-price-guide"],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("hcp_price_guide")
        .select("*")
        .order("service_code");
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenant,
  });

  const createMut = useMutation({
    mutationFn: async () => {
      if (!tenant) throw new Error("No tenant");
      await insertMutation("hcp_price_guide", {
        tenant_id: tenant.id,
        service_code: form.service_code,
        service_name: form.service_name,
        service_category: form.service_category,
        hcp_level: parseInt(form.hcp_level),
        unit: form.unit,
        price_per_unit: Number(form.price_per_unit) || 0,
        government_subsidy_rate: Number(form.government_subsidy_rate) || 0,
        client_contribution: Number(form.client_contribution) || 0,
        effective_from: form.effective_from || null,
        effective_to: form.effective_to || null,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["hcp-price-guide"] });
      toast.success("HCP price item added");
      setOpen(false);
      setForm({ service_code: "", service_name: "", service_category: "care_services", hcp_level: "1", unit: "Hour", price_per_unit: "", government_subsidy_rate: "", client_contribution: "", effective_from: "", effective_to: "" });
    },
    onError: (e: any) => toast.error(e.message),
  });

  const deleteMut = useMutation({
    mutationFn: async (id: string) => {
      await migrateMutation("hcp_price_guide", "delete", {}, { id });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hcp-price-guide"] }); toast.success("Item removed"); },
    onError: (e: any) => toast.error(e.message),
  });

  const filtered = items.filter((i: any) =>
    i.service_code?.toLowerCase().includes(search.toLowerCase()) ||
    i.service_name?.toLowerCase().includes(search.toLowerCase()) ||
    i.service_category?.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row gap-3 justify-between">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search service code or name..." value={search} onChange={e => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button size="sm"><Plus className="h-4 w-4 mr-1" /> Add Service</Button>
          </DialogTrigger>
          <DialogContent className="max-w-lg">
            <DialogHeader><DialogTitle>Add HCP Price Guide Service</DialogTitle></DialogHeader>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Service Code *</Label><Input value={form.service_code} onChange={e => setForm(f => ({ ...f, service_code: e.target.value }))} placeholder="HCP-PC-001" /></div>
              <div>
                <Label>Category</Label>
                <Select value={form.service_category} onValueChange={v => setForm(f => ({ ...f, service_category: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {HCP_CATEGORIES.map(c => <SelectItem key={c} value={c.toLowerCase().replace(/ /g, "_")}>{c}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="col-span-2"><Label>Service Name *</Label><Input value={form.service_name} onChange={e => setForm(f => ({ ...f, service_name: e.target.value }))} placeholder="Personal Care - Weekday" /></div>
              <div>
                <Label>HCP Level</Label>
                <Select value={form.hcp_level} onValueChange={v => setForm(f => ({ ...f, hcp_level: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">Level 1</SelectItem>
                    <SelectItem value="2">Level 2</SelectItem>
                    <SelectItem value="3">Level 3</SelectItem>
                    <SelectItem value="4">Level 4</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Unit</Label><Input value={form.unit} onChange={e => setForm(f => ({ ...f, unit: e.target.value }))} /></div>
              <div><Label>Price Per Unit ($)</Label><Input type="number" value={form.price_per_unit} onChange={e => setForm(f => ({ ...f, price_per_unit: e.target.value }))} /></div>
              <div><Label>Govt Subsidy Rate ($)</Label><Input type="number" value={form.government_subsidy_rate} onChange={e => setForm(f => ({ ...f, government_subsidy_rate: e.target.value }))} /></div>
              <div><Label>Client Contribution ($)</Label><Input type="number" value={form.client_contribution} onChange={e => setForm(f => ({ ...f, client_contribution: e.target.value }))} /></div>
              <div><Label>Effective From</Label><Input type="date" value={form.effective_from} onChange={e => setForm(f => ({ ...f, effective_from: e.target.value }))} /></div>
              <div><Label>Effective To</Label><Input type="date" value={form.effective_to} onChange={e => setForm(f => ({ ...f, effective_to: e.target.value }))} /></div>
            </div>
            <Button onClick={() => createMut.mutate()} disabled={!form.service_code || !form.service_name || createMut.isPending} className="mt-2 w-full">
              {createMut.isPending ? "Saving..." : "Add Service"}
            </Button>
          </DialogContent>
        </Dialog>
      </div>

      {filtered.length === 0 ? (
        <EmptyState icon={BookOpen} title="No HCP price guide services" description="Add Home Care Package service items with pricing for aged care billing." />
      ) : (
        <Card className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Service Name</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Level</TableHead>
                <TableHead>Unit</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead className="text-right">Subsidy</TableHead>
                <TableHead className="text-right">Client</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((item: any) => (
                <TableRow key={item.id}>
                  <TableCell className="font-mono text-xs">{item.service_code}</TableCell>
                  <TableCell className="font-medium max-w-[200px] truncate">{item.service_name}</TableCell>
                  <TableCell><Badge variant="outline" className="text-xs capitalize">{item.service_category?.replace(/_/g, " ") || "—"}</Badge></TableCell>
                  <TableCell><Badge>L{item.hcp_level}</Badge></TableCell>
                  <TableCell>{item.unit}</TableCell>
                  <TableCell className="text-right">${Number(item.price_per_unit).toFixed(2)}</TableCell>
                  <TableCell className="text-right">${Number(item.government_subsidy_rate).toFixed(2)}</TableCell>
                  <TableCell className="text-right">${Number(item.client_contribution).toFixed(2)}</TableCell>
                  <TableCell>
                    <Button variant="ghost" size="icon" onClick={() => deleteMut.mutate(item.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
