import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { EmptyState } from "@/components/EmptyState";
import { toast } from "sonner";
import { Plus, FileText, AlertTriangle } from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";

export default function NDISServiceBookings() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    client_id: "",
    care_plan_id: "",
    support_item_number: "",
    start_date: "",
    end_date: "",
    allocated_hours: "",
    allocated_amount: "",
  });

  const { data: clients = [] } = useQuery({
    queryKey: ["clients-list"],
    queryFn: async () => { const { data, error } = await supabase.from("clients").select("id, name").is("deleted_at", null).order("name"); if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  const { data: carePlans = [] } = useQuery({
    queryKey: ["care-plans-list"],
    queryFn: async () => { const { data, error } = await dbUntyped.from("care_plans").select("id, plan_type, ndis_number:ndis_number_mask, client_id").eq("status", "active"); if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  const { data: priceItems = [] } = useQuery({
    queryKey: ["ndis-price-guide"],
    queryFn: async () => { const { data, error } = await dbUntyped.from("ndis_price_guide").select("support_item_number, support_item_name, price_national").order("support_item_number"); if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  const { data: bookings = [], isLoading } = useQuery({
    queryKey: ["ndis-service-bookings"],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("ndis_service_bookings")
        .select("*, clients(name), care_plans(ndis_number:ndis_number_mask, plan_type)")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenant,
  });

  const createMut = useMutation({
    mutationFn: async () => {
      if (!tenant) throw new Error("No tenant");
      await insertMutation("ndis_service_bookings", {
        tenant_id: tenant.id,
        client_id: form.client_id,
        care_plan_id: form.care_plan_id || null,
        support_item_number: form.support_item_number,
        start_date: form.start_date,
        end_date: form.end_date,
        allocated_hours: Number(form.allocated_hours) || 0,
        allocated_amount: Number(form.allocated_amount) || 0,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ndis-service-bookings"] });
      toast.success("Service booking created");
      setOpen(false);
      setForm({ client_id: "", care_plan_id: "", support_item_number: "", start_date: "", end_date: "", allocated_hours: "", allocated_amount: "" });
    },
    onError: (e: any) => toast.error(e.message),
  });

  const clientPlans = carePlans.filter((p: any) => p.client_id === form.client_id);

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <p className="text-sm text-muted-foreground">Link NDIS support items to client care plans with allocated budgets</p>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" /> New Booking</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Create Service Booking</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div>
                <Label>Client *</Label>
                <Select value={form.client_id} onValueChange={v => setForm(f => ({ ...f, client_id: v, care_plan_id: "" }))}>
                  <SelectTrigger><SelectValue placeholder="Select client" /></SelectTrigger>
                  <SelectContent>{clients.map((c: any) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              {form.client_id && clientPlans.length > 0 && (
                <div>
                  <Label>Care Plan</Label>
                  <Select value={form.care_plan_id} onValueChange={v => setForm(f => ({ ...f, care_plan_id: v }))}>
                    <SelectTrigger><SelectValue placeholder="Link to plan" /></SelectTrigger>
                    <SelectContent>{clientPlans.map((p: any) => <SelectItem key={p.id} value={p.id}>{p.plan_type} — {p.ndis_number || "No NDIS#"}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              )}
              <div>
                <Label>Support Item *</Label>
                <Select value={form.support_item_number} onValueChange={v => setForm(f => ({ ...f, support_item_number: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select NDIS item" /></SelectTrigger>
                  <SelectContent>{priceItems.map((p: any) => <SelectItem key={p.support_item_number} value={p.support_item_number}>{p.support_item_number} — {p.support_item_name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Start Date *</Label><Input type="date" value={form.start_date} onChange={e => setForm(f => ({ ...f, start_date: e.target.value }))} /></div>
                <div><Label>End Date *</Label><Input type="date" value={form.end_date} onChange={e => setForm(f => ({ ...f, end_date: e.target.value }))} /></div>
                <div><Label>Allocated Hours</Label><Input type="number" value={form.allocated_hours} onChange={e => setForm(f => ({ ...f, allocated_hours: e.target.value }))} /></div>
                <div><Label>Allocated Amount ($)</Label><Input type="number" value={form.allocated_amount} onChange={e => setForm(f => ({ ...f, allocated_amount: e.target.value }))} /></div>
              </div>
            </div>
            <Button onClick={() => createMut.mutate()} disabled={!form.client_id || !form.support_item_number || !form.start_date || !form.end_date || createMut.isPending} className="mt-2 w-full">
              {createMut.isPending ? "Creating..." : "Create Booking"}
            </Button>
          </DialogContent>
        </Dialog>
      </div>

      {bookings.length === 0 ? (
        <EmptyState icon={FileText} title="No service bookings" description="Create service bookings to link NDIS support items to client care plans." />
      ) : (
        <Card className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Client</TableHead>
                <TableHead>Support Item</TableHead>
                <TableHead>Period</TableHead>
                <TableHead>Allocated</TableHead>
                <TableHead>Used</TableHead>
                <TableHead>Utilisation</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {bookings.map((b: any) => {
                const pct = b.allocated_amount > 0 ? Math.round((b.used_amount / b.allocated_amount) * 100) : 0;
                return (
                  <TableRow key={b.id}>
                    <TableCell className="font-medium">{b.clients?.name || "—"}</TableCell>
                    <TableCell className="font-mono text-xs">{b.support_item_number}</TableCell>
                    <TableCell className="text-xs">{b.start_date} → {b.end_date}</TableCell>
                    <TableCell>${Number(b.allocated_amount).toFixed(2)}<br /><span className="text-xs text-muted-foreground">{b.allocated_hours}h</span></TableCell>
                    <TableCell>${Number(b.used_amount).toFixed(2)}<br /><span className="text-xs text-muted-foreground">{b.used_hours}h</span></TableCell>
                    <TableCell className="w-32">
                      <div className="flex items-center gap-2">
                        <Progress value={Math.min(pct, 100)} className="h-2" />
                        <span className={`text-xs font-medium ${pct > 90 ? "text-destructive" : ""}`}>{pct}%</span>
                        {pct > 90 && <AlertTriangle className="h-3 w-3 text-destructive" />}
                      </div>
                    </TableCell>
                    <TableCell><Badge variant={b.status === "active" ? "default" : "secondary"}>{b.status}</Badge></TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
