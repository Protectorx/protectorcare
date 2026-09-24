import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { onMaintenanceCompleted } from "@/lib/automations/maintenance-inventory";
import { onMaintenanceNeedsParts } from "@/lib/automations/maintenance-purchase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Plus, Wrench } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { ModuleHeader } from "@/components/ModuleHeader";

export default function Maintenance() {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [eqOpen, setEqOpen] = useState(false);
  const [reqOpen, setReqOpen] = useState(false);
  const [eqForm, setEqForm] = useState({ name: "", category: "", serial_number: "", location: "" });
  const [reqForm, setReqForm] = useState({ title: "", description: "", priority: "medium", request_type: "corrective", equipment_id: "" });

  const { data: equipment = [] } = useQuery({
    queryKey: ["equipment", tenantId],
    queryFn: async () => { const { data, error } = await supabase.from("equipment").select("*").order("name"); if (error) throw error; return data ?? []; },
    enabled: !!tenantId,
  });

  const { data: requests = [] } = useQuery({
    queryKey: ["maintenance_requests", tenantId],
    queryFn: async () => { const { data, error } = await supabase.from("maintenance_requests").select("*").order("created_at", { ascending: false }); if (error) throw error; return data ?? []; },
    enabled: !!tenantId,
  });

  const createEq = useMutation({
    mutationFn: async () => { await insertMutation("equipment", { ...eqForm, tenant_id: tenantId!, category: eqForm.category || null, serial_number: eqForm.serial_number || null, location: eqForm.location || null }); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["equipment"] }); setEqOpen(false); toast.success("Equipment added"); },
  });

  const createReq = useMutation({
    mutationFn: async () => { await insertMutation("maintenance_requests", { title: reqForm.title, description: reqForm.description || null, priority: reqForm.priority, request_type: reqForm.request_type, equipment_id: reqForm.equipment_id || null, tenant_id: tenantId!, created_by: user?.id }); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["maintenance_requests"] }); setReqOpen(false); toast.success("Request created"); },
  });

  const completeReq = useMutation({
    mutationFn: async (req: any) => {
      await updateMutation("maintenance_requests", req.id, { status: "done" as any });
      return req;
    },
    onSuccess: (req: any) => {
      qc.invalidateQueries({ queryKey: ["maintenance_requests"] });
      if (tenantId && user) {
        onMaintenanceCompleted(tenantId, user.id, { id: req.id, title: req.title, equipment_id: req.equipment_id });
      }
    },
  });

  return (
    <div className="space-y-6">
      <ModuleHeader title="Maintenance" description="Equipment & maintenance requests" />
      <Tabs defaultValue="requests">
        <TabsList><TabsTrigger value="requests">Requests</TabsTrigger><TabsTrigger value="equipment">Equipment</TabsTrigger></TabsList>
        <TabsContent value="requests" className="space-y-4">
          <div className="flex justify-end">
            <Dialog open={reqOpen} onOpenChange={setReqOpen}>
              <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />New Request</Button></DialogTrigger>
              <DialogContent>
                <DialogHeader><DialogTitle>Maintenance Request</DialogTitle></DialogHeader>
                <div className="space-y-4">
                  <Input placeholder="Title" value={reqForm.title} onChange={e => setReqForm(f => ({ ...f, title: e.target.value }))} />
                  <Textarea placeholder="Description" value={reqForm.description} onChange={e => setReqForm(f => ({ ...f, description: e.target.value }))} rows={3} />
                  <Select value={reqForm.priority} onValueChange={v => setReqForm(f => ({ ...f, priority: v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="low">Low</SelectItem><SelectItem value="medium">Medium</SelectItem><SelectItem value="high">High</SelectItem><SelectItem value="urgent">Urgent</SelectItem></SelectContent>
                  </Select>
                  <Select value={reqForm.request_type} onValueChange={v => setReqForm(f => ({ ...f, request_type: v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="corrective">Corrective</SelectItem><SelectItem value="preventive">Preventive</SelectItem></SelectContent>
                  </Select>
                  <Button onClick={() => createReq.mutate()} disabled={!reqForm.title} className="w-full">Create</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader><TableRow><TableHead>Title</TableHead><TableHead>Type</TableHead><TableHead>Priority</TableHead><TableHead>Status</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader>
              <TableBody>
                {requests.length === 0 ? <TableRow><TableCell colSpan={4} className="text-center py-8 text-muted-foreground">No requests yet</TableCell></TableRow> :
                 requests.map((r: any) => (
                  <TableRow key={r.id}><TableCell className="font-medium"><Wrench className="h-4 w-4 inline mr-1" />{r.title}</TableCell><TableCell><Badge variant="outline">{r.request_type}</Badge></TableCell><TableCell><Badge variant={r.priority === "urgent" ? "destructive" : "secondary"}>{r.priority}</Badge></TableCell><TableCell><Badge variant="secondary">{r.status}</Badge></TableCell><TableCell>{r.status !== "done" && <Button size="sm" variant="outline" onClick={() => completeReq.mutate(r)}>Complete</Button>}</TableCell></TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>
        <TabsContent value="equipment" className="space-y-4">
          <div className="flex justify-end">
            <Dialog open={eqOpen} onOpenChange={setEqOpen}>
              <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />Add Equipment</Button></DialogTrigger>
              <DialogContent>
                <DialogHeader><DialogTitle>Add Equipment</DialogTitle></DialogHeader>
                <div className="space-y-4">
                  <Input placeholder="Name" value={eqForm.name} onChange={e => setEqForm(f => ({ ...f, name: e.target.value }))} />
                  <Input placeholder="Category" value={eqForm.category} onChange={e => setEqForm(f => ({ ...f, category: e.target.value }))} />
                  <Input placeholder="Serial number" value={eqForm.serial_number} onChange={e => setEqForm(f => ({ ...f, serial_number: e.target.value }))} />
                  <Input placeholder="Location" value={eqForm.location} onChange={e => setEqForm(f => ({ ...f, location: e.target.value }))} />
                  <Button onClick={() => createEq.mutate()} disabled={!eqForm.name} className="w-full">Add</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Category</TableHead><TableHead>Location</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
              <TableBody>
                {equipment.length === 0 ? <TableRow><TableCell colSpan={4} className="text-center py-8 text-muted-foreground">No equipment yet</TableCell></TableRow> :
                 equipment.map((e: any) => (
                  <TableRow key={e.id}><TableCell className="font-medium">{e.name}</TableCell><TableCell>{e.category || "—"}</TableCell><TableCell>{e.location || "—"}</TableCell><TableCell><Badge variant="secondary">{e.status}</Badge></TableCell></TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
