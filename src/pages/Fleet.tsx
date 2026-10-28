import { useState } from "react";
import { Plus, Loader2, Car, Download } from "lucide-react";
import { onFleetMaintenanceCost } from "@/lib/automations/fleet-maintenance";
import { onFleetCostRecorded } from "@/lib/automations/fleet-finance";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { exportToCsv } from "@/lib/export-csv";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { ModuleHeader } from "@/components/ModuleHeader";

const vehicleSchema = z.object({ name: z.string().min(2), license_plate: z.string().optional(), brand: z.string().optional(), model: z.string().optional(), year: z.coerce.number().optional(), fuel_type: z.string().default("gasoline"), driver_id: z.string().optional() });
type VehicleForm = z.infer<typeof vehicleSchema>;

const costSchema = z.object({ vehicle_id: z.string().min(1), cost_type: z.string().default("fuel"), amount: z.coerce.number().min(0), date: z.string().min(1), description: z.string().optional(), odometer: z.coerce.number().optional() });
type CostForm = z.infer<typeof costSchema>;

const statusColors: Record<string, string> = { available: "bg-success/10 text-success", in_use: "bg-primary/10 text-primary", maintenance: "bg-warning/10 text-warning-emphasis", retired: "bg-muted text-muted-foreground" };

export default function Fleet() {
  const [vehOpen, setVehOpen] = useState(false);
  const [costOpen, setCostOpen] = useState(false);
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const vehForm = useForm<z.input<typeof vehicleSchema>, unknown, VehicleForm>({ resolver: zodResolver(vehicleSchema) });
  const costForm = useForm<z.input<typeof costSchema>, unknown, CostForm>({ resolver: zodResolver(costSchema) });

  const { data: employees = [] } = useQuery({
    queryKey: ["employees"],
    queryFn: async () => { const { data, error } = await supabase.from("employees").select("id, full_name").is("deleted_at", null).order("full_name");
    if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  const { data: vehicles = [], isLoading } = useQuery({
    queryKey: ["vehicles"],
    queryFn: async () => { const { data, error } = await supabase.from("vehicles").select("*, employees(full_name)").order("name");
    if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  const { data: costs = [] } = useQuery({
    queryKey: ["vehicle_costs"],
    queryFn: async () => { const { data, error } = await supabase.from("vehicle_costs").select("*, vehicles(name)").order("date", { ascending: false }).limit(200);
    if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  const createVehMut = useMutation({
    mutationFn: async (d: VehicleForm) => {
      if (!tenant) throw new Error("No tenant");
      await insertMutation("vehicles", { tenant_id: tenant.id, name: d.name, license_plate: d.license_plate || null, brand: d.brand || null, model: d.model || null, year: d.year || null, fuel_type: d.fuel_type, driver_id: d.driver_id || null });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["vehicles"] }); setVehOpen(false); vehForm.reset(); toast.success("Vehicle added"); },
    onError: (e) => toast.error(e.message),
  });

  const createCostMut = useMutation({
    mutationFn: async (d: CostForm) => {
      if (!tenant) throw new Error("No tenant");
      await insertMutation("vehicle_costs", { tenant_id: tenant.id, vehicle_id: d.vehicle_id, cost_type: d.cost_type, amount: d.amount, date: d.date, description: d.description || null, odometer: d.odometer || null, created_by: user?.id });
    },
    onSuccess: (_, d) => {
      qc.invalidateQueries({ queryKey: ["vehicle_costs"] });
      setCostOpen(false);
      costForm.reset();
      toast.success("Cost recorded");
      const vehicle = vehicles.find((v: any) => v.id === d.vehicle_id);
      if (tenant && user) {
        // Fleet → Finance: auto-create expense entry
        onFleetCostRecorded(tenant.id, user.id, {
          vehicleId: d.vehicle_id,
          vehicleName: (vehicle as any)?.name || "Unknown",
          costType: d.cost_type as any,
          amount: d.amount,
          description: d.description || undefined,
          date: d.date,
        });
        // Fleet → Maintenance: auto-create maintenance request for maintenance costs
        if (d.cost_type === "maintenance") {
          onFleetMaintenanceCost(tenant.id, user.id, {
            vehicle_id: d.vehicle_id,
            vehicle_name: (vehicle as any)?.name || "Unknown",
            amount: d.amount,
            description: d.description || null,
          });
        }
      }
    },
    onError: (e) => toast.error(e.message),
  });

  if (isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  const totalCosts = costs.reduce((s: number, c: any) => s + ((c as any).amount || 0), 0);

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="fleet"
        title="Fleet"
        description="Manage vehicles & track costs"
        actions={<>
          <Button variant="outline" size="sm" onClick={() => setCostOpen(true)}><Plus className="h-4 w-4 mr-1" /> Add Cost</Button>
          <Button size="sm" onClick={() => { vehForm.reset(); setVehOpen(true); }}><Plus className="h-4 w-4 mr-1" /> Add Vehicle</Button>
        </>}
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[{ label: "Vehicles", value: vehicles.length }, { label: "Available", value: vehicles.filter((v: any) => (v as any).status === "available").length }, { label: "Total Costs", value: `$${totalCosts.toLocaleString()}` }, { label: "Cost Records", value: costs.length }].map(k => (
          <Card key={k.label}><CardContent className="pt-6"><p className="text-sm text-muted-foreground">{k.label}</p><p className="text-2xl font-bold mt-1">{k.value}</p></CardContent></Card>
        ))}
      </div>

      {/* Vehicle Dialog */}
      <Dialog open={vehOpen} onOpenChange={setVehOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add Vehicle</DialogTitle></DialogHeader>
          <form onSubmit={vehForm.handleSubmit((d) => createVehMut.mutate(d))} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Name</Label><Input {...vehForm.register("name")} /></div>
              <div className="space-y-2"><Label>License Plate</Label><Input {...vehForm.register("license_plate")} /></div>
            </div>
            <div className="grid grid-cols-3 gap-4">
              <div className="space-y-2"><Label>Brand</Label><Input {...vehForm.register("brand")} /></div>
              <div className="space-y-2"><Label>Model</Label><Input {...vehForm.register("model")} /></div>
              <div className="space-y-2"><Label>Year</Label><Input type="number" {...vehForm.register("year")} /></div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Fuel Type</Label>
                <Select defaultValue="gasoline" onValueChange={(v) => vehForm.setValue("fuel_type", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{["gasoline","diesel","electric","hybrid"].map(f => <SelectItem key={f} value={f}>{f}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Driver</Label>
                <Select onValueChange={(v) => vehForm.setValue("driver_id", v)}>
                  <SelectTrigger><SelectValue placeholder="None" /></SelectTrigger>
                  <SelectContent>{employees.map((e: any) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setVehOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createVehMut.isPending}>{createVehMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Add</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Cost Dialog */}
      <Dialog open={costOpen} onOpenChange={setCostOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record Cost</DialogTitle></DialogHeader>
          <form onSubmit={costForm.handleSubmit((d) => createCostMut.mutate(d))} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Vehicle</Label>
                <Select onValueChange={(v) => costForm.setValue("vehicle_id", v)}>
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>{vehicles.map((v: any) => <SelectItem key={v.id} value={v.id}>{(v as any).name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Type</Label>
                <Select defaultValue="fuel" onValueChange={(v) => costForm.setValue("cost_type", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{["fuel","maintenance","insurance","toll","parking","other"].map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Amount ($)</Label><Input type="number" min="0" step="0.01" {...costForm.register("amount")} /></div>
              <div className="space-y-2"><Label>Date</Label><Input type="date" {...costForm.register("date")} /></div>
            </div>
            <div className="space-y-2"><Label>Description</Label><Input {...costForm.register("description")} /></div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setCostOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createCostMut.isPending}>{createCostMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Tabs defaultValue="vehicles">
        <TabsList><TabsTrigger value="vehicles">Vehicles</TabsTrigger><TabsTrigger value="costs">Costs</TabsTrigger></TabsList>
        <TabsContent value="vehicles">
          {vehicles.length === 0 ? <EmptyState icon={Car} title="No vehicles" description="Add your fleet vehicles to track them." actionLabel="Add Vehicle" onAction={() => setVehOpen(true)} /> : (
            <Card className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>License</TableHead><TableHead className="hidden sm:table-cell">Brand/Model</TableHead><TableHead>Driver</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
                <TableBody>
                  {vehicles.map((v: any) => (
                    <TableRow key={v.id}>
                      <TableCell className="font-medium">{(v as any).name}</TableCell>
                      <TableCell>{(v as any).license_plate || "—"}</TableCell>
                      <TableCell className="hidden sm:table-cell">{[(v as any).brand, (v as any).model].filter(Boolean).join(" ") || "—"}</TableCell>
                      <TableCell>{(v as any).employees?.full_name || "—"}</TableCell>
                      <TableCell><Badge className={statusColors[(v as any).status] || ""}>{(v as any).status}</Badge></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          )}
        </TabsContent>
        <TabsContent value="costs">
          {costs.length === 0 ? <EmptyState icon={Car} title="No costs recorded" description="Record fuel, maintenance and other vehicle costs." actionLabel="Add Cost" onAction={() => setCostOpen(true)} /> : (
            <Card className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Vehicle</TableHead><TableHead>Type</TableHead><TableHead>Amount</TableHead><TableHead>Date</TableHead><TableHead className="hidden sm:table-cell">Description</TableHead></TableRow></TableHeader>
                <TableBody>
                  {costs.map((c: any) => (
                    <TableRow key={c.id}>
                      <TableCell className="font-medium">{(c as any).vehicles?.name || "—"}</TableCell>
                      <TableCell><Badge variant="outline">{(c as any).cost_type}</Badge></TableCell>
                      <TableCell>${((c as any).amount || 0).toLocaleString()}</TableCell>
                      <TableCell>{new Date((c as any).date).toLocaleDateString()}</TableCell>
                      <TableCell className="hidden sm:table-cell">{(c as any).description || "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
