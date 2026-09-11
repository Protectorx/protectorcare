import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { Plus, Pill, CheckCircle, XCircle, Clock } from "lucide-react";
import { format } from "date-fns";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";

const ROUTES = ["oral", "topical", "subcutaneous", "intramuscular", "inhalation", "rectal", "sublingual", "other"];
const FREQUENCIES = ["once daily", "twice daily", "three times daily", "four times daily", "weekly", "as needed (PRN)", "other"];
const EMAR_STATUSES = ["given", "refused", "withheld", "not_available"];

const statusBadge: Record<string, string> = {
  given: "bg-success/15 text-success dark:bg-success dark:text-success",
  refused: "bg-destructive/15 text-destructive dark:bg-destructive dark:text-destructive",
  withheld: "bg-destructive/15 text-destructive dark:bg-destructive dark:text-destructive",
  not_available: "bg-muted text-muted-foreground",
  pending: "bg-info/15 text-info dark:bg-info dark:text-info",
};

export default function EMARTab() {
  const qc = useQueryClient();
  const [selectedClient, setSelectedClient] = useState("");
  const [medOpen, setMedOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [selectedMedId, setSelectedMedId] = useState("");

  const [medForm, setMedForm] = useState({
    medication_name: "", dosage: "", frequency: "once daily", route: "oral",
    prescriber: "", instructions: "", is_prn: false,
    start_date: new Date().toISOString().split("T")[0], end_date: "",
  });

  const [adminForm, setAdminForm] = useState({
    status: "given", refusal_reason: "", notes: "",
  });

  const { data: clients } = useQuery({
    queryKey: ["clients-list"],
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name").order("name");
      if (error) throw error;
      return data || [];
    },
  });

  const { data: medications, isLoading: medsLoading } = useQuery({
    queryKey: ["medications", selectedClient],
    enabled: !!selectedClient,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("medications")
        .select("*")
        .eq("client_id", selectedClient)
        .eq("is_active", true)
        .order("medication_name");
      if (error) throw error;
      return data || [];
    },
  });

  const { data: emarRecords } = useQuery({
    queryKey: ["emar-records", selectedClient],
    enabled: !!selectedClient,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("emar_records")
        .select("*, medications(medication_name, dosage)")
        .eq("client_id", selectedClient)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data || [];
    },
  });

  const addMed = useMutation({
    mutationFn: async () => {
      const { data: profile } = await supabase.from("profiles").select("tenant_id").single();
      if (!profile?.tenant_id) throw new Error("No tenant");
      await insertMutation("medications", {
        tenant_id: profile.tenant_id,
        client_id: selectedClient,
        ...medForm,
        end_date: medForm.end_date || null,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["medications"] });
      setMedOpen(false);
      setMedForm({ medication_name: "", dosage: "", frequency: "once daily", route: "oral", prescriber: "", instructions: "", is_prn: false, start_date: new Date().toISOString().split("T")[0], end_date: "" });
      toast.success("Medication added");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const recordAdmin = useMutation({
    mutationFn: async () => {
      const { data: profile } = await supabase.from("profiles").select("tenant_id, id").single();
      if (!profile?.tenant_id) throw new Error("No tenant");
      if (adminForm.status === "refused" && !adminForm.refusal_reason) throw new Error("Refusal reason is mandatory");
      await insertMutation("emar_records", {
        tenant_id: profile.tenant_id,
        medication_id: selectedMedId,
        client_id: selectedClient,
        employee_id: null,
        administered_at: adminForm.status === "given" ? new Date().toISOString() : null,
        status: adminForm.status,
        refusal_reason: adminForm.status === "refused" ? adminForm.refusal_reason : null,
        notes: adminForm.notes || null,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["emar-records"] });
      setAdminOpen(false);
      setAdminForm({ status: "given", refusal_reason: "", notes: "" });
      toast.success("Administration recorded");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const discontinueMed = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbUntyped.from("medications")
        .update({ is_active: false, end_date: new Date().toISOString().split("T")[0], updated_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["medications"] });
      toast.success("Medication discontinued");
    },
    onError: (e: any) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Select value={selectedClient} onValueChange={setSelectedClient}>
          <SelectTrigger className="w-[250px]"><SelectValue placeholder="Select client" /></SelectTrigger>
          <SelectContent>{clients?.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
        </Select>
      </div>

      {!selectedClient ? (
        <Card><CardContent className="py-8 text-center text-muted-foreground">Select a client to manage medications</CardContent></Card>
      ) : (
        <Tabs defaultValue="medications">
          <TabsList>
            <TabsTrigger value="medications"><Pill className="h-4 w-4 mr-1" />Medications</TabsTrigger>
            <TabsTrigger value="history"><Clock className="h-4 w-4 mr-1" />Administration History</TabsTrigger>
          </TabsList>

          <TabsContent value="medications" className="space-y-3">
            <div className="flex justify-end">
              <Dialog open={medOpen} onOpenChange={setMedOpen}>
                <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-1" />Add Medication</Button></DialogTrigger>
                <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
                  <DialogHeader><DialogTitle>Add Medication</DialogTitle></DialogHeader>
                  <div className="space-y-3">
                    <div><Label>Medication Name *</Label><Input value={medForm.medication_name} onChange={e => setMedForm(p => ({ ...p, medication_name: e.target.value }))} /></div>
                    <div className="grid grid-cols-2 gap-3">
                      <div><Label>Dosage</Label><Input value={medForm.dosage} onChange={e => setMedForm(p => ({ ...p, dosage: e.target.value }))} placeholder="e.g. 500mg" /></div>
                      <div>
                        <Label>Route</Label>
                        <Select value={medForm.route} onValueChange={v => setMedForm(p => ({ ...p, route: v }))}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>{ROUTES.map(r => <SelectItem key={r} value={r} className="capitalize">{r}</SelectItem>)}</SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div>
                      <Label>Frequency</Label>
                      <Select value={medForm.frequency} onValueChange={v => setMedForm(p => ({ ...p, frequency: v }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>{FREQUENCIES.map(f => <SelectItem key={f} value={f} className="capitalize">{f}</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                    <div><Label>Prescriber</Label><Input value={medForm.prescriber} onChange={e => setMedForm(p => ({ ...p, prescriber: e.target.value }))} /></div>
                    <div><Label>Instructions</Label><Textarea value={medForm.instructions} onChange={e => setMedForm(p => ({ ...p, instructions: e.target.value }))} rows={2} /></div>
                    <div className="grid grid-cols-2 gap-3">
                      <div><Label>Start Date</Label><Input type="date" value={medForm.start_date} onChange={e => setMedForm(p => ({ ...p, start_date: e.target.value }))} /></div>
                      <div><Label>End Date</Label><Input type="date" value={medForm.end_date} onChange={e => setMedForm(p => ({ ...p, end_date: e.target.value }))} /></div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch checked={medForm.is_prn} onCheckedChange={v => setMedForm(p => ({ ...p, is_prn: v }))} />
                      <Label>PRN (As Needed)</Label>
                    </div>
                    <Button className="w-full" onClick={() => addMed.mutate()} disabled={!medForm.medication_name || addMed.isPending}>Add Medication</Button>
                  </div>
                </DialogContent>
              </Dialog>
            </div>

            {medsLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : !medications?.length ? (
              <Card><CardContent className="py-6 text-center text-muted-foreground">No active medications</CardContent></Card>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {medications.map((med: any) => (
                  <Card key={med.id}>
                    <CardHeader className="pb-2">
                      <div className="flex items-center justify-between">
                        <CardTitle className="text-base flex items-center gap-2">
                          <Pill className="h-4 w-4" />
                          {med.medication_name}
                          {med.is_prn && <Badge variant="outline">PRN</Badge>}
                        </CardTitle>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-1 text-sm">
                      {med.dosage && <p><strong>Dosage:</strong> {med.dosage}</p>}
                      <p><strong>Route:</strong> {med.route} · <strong>Frequency:</strong> {med.frequency}</p>
                      {med.prescriber && <p className="text-muted-foreground">Prescriber: {med.prescriber}</p>}
                      {med.instructions && <p className="text-muted-foreground italic">{med.instructions}</p>}
                      <div className="flex gap-2 pt-2">
                        <Button size="sm" onClick={() => { setSelectedMedId(med.id); setAdminOpen(true); }}>Record Admin</Button>
                        <Button size="sm" variant="destructive" onClick={() => discontinueMed.mutate(med.id)}>Discontinue</Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="history" className="space-y-3">
            {!emarRecords?.length ? (
              <Card><CardContent className="py-6 text-center text-muted-foreground">No administration records</CardContent></Card>
            ) : (
              <div className="space-y-2">
                {emarRecords.map((rec: any) => (
                  <Card key={rec.id}>
                    <CardContent className="py-3 flex items-center justify-between gap-2 flex-wrap">
                      <div>
                        <p className="text-sm font-medium">{rec.medications?.medication_name || "Unknown"} {rec.medications?.dosage || ""}</p>
                        {rec.notes && <p className="text-xs text-muted-foreground">{rec.notes}</p>}
                        {rec.refusal_reason && <p className="text-xs text-destructive">Reason: {rec.refusal_reason}</p>}
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge className={statusBadge[rec.status]}>{rec.status.replace(/_/g, " ")}</Badge>
                        <span className="text-xs text-muted-foreground">{format(new Date(rec.created_at), "dd MMM HH:mm")}</span>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      )}

      {/* Administration Dialog */}
      <Dialog open={adminOpen} onOpenChange={setAdminOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record Administration</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Status *</Label>
              <Select value={adminForm.status} onValueChange={v => setAdminForm(p => ({ ...p, status: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{EMAR_STATUSES.map(s => <SelectItem key={s} value={s} className="capitalize">{s.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {adminForm.status === "refused" && (
              <div><Label>Refusal Reason *</Label><Textarea value={adminForm.refusal_reason} onChange={e => setAdminForm(p => ({ ...p, refusal_reason: e.target.value }))} rows={2} /></div>
            )}
            <div><Label>Notes</Label><Textarea value={adminForm.notes} onChange={e => setAdminForm(p => ({ ...p, notes: e.target.value }))} rows={2} /></div>
            <Button className="w-full" onClick={() => recordAdmin.mutate()} disabled={recordAdmin.isPending}>Record</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
