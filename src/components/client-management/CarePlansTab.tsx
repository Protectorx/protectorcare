import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { insertMutation, updateMutation } from "@/lib/migrate-mutation";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { Plus, Pencil, Target, DollarSign, Printer } from "lucide-react";
import GoalsTracker from "./GoalsTracker";
import FundsManagement from "./FundsManagement";
import { usePrintDocument } from "@/hooks/use-print-document";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";

interface CarePlanForm {
  plan_type: string;
  ndis_number: string;
  plan_start_date: string;
  plan_end_date: string;
  plan_manager: string;
  support_coordinator: string;
  status: string;
  total_budget: string;
  notes: string;
}

const emptyForm: CarePlanForm = {
  plan_type: "ndis",
  ndis_number: "",
  plan_start_date: "",
  plan_end_date: "",
  plan_manager: "",
  support_coordinator: "",
  status: "active",
  total_budget: "0",
  notes: "",
};

export default function CarePlansTab() {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  // Server-rendered print: writes a print_jobs audit row, escapes HTML,
  // tenant-guarded — preferable to a client-only render for documents
  // that end up in a compliance file.
  const { print, isPrinting } = usePrintDocument();
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<CarePlanForm>(emptyForm);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [view, setView] = useState<"list" | "goals" | "funds">("list");
  const [filterClient, setFilterClient] = useState("");

  const { data: clients = [] } = useQuery({
    queryKey: ["clients", tenantId],
    queryFn: async () => {
      const { data, error } = await (dbUntyped
        .from("clients"))
        .select("id, name")
        .eq("tenant_id", tenantId!)
        .is("deleted_at", null)
        .order("name");
      return data;
    },
    enabled: !!tenantId,
  });

  const [selectedClientId, setSelectedClientId] = useState<string>("");

  const { data: plans = [], isLoading } = useQuery({
    queryKey: ["care_plans", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("care_plans")
        .select("*")
        .eq("tenant_id", tenantId!)
        .order("created_at", { ascending: false });
      return data as any[];
    },
    enabled: !!tenantId,
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!selectedClientId) throw new Error("Please select a client");
      const payload = {
        client_id: selectedClientId,
        plan_type: form.plan_type,
        ndis_number: form.ndis_number || null,
        plan_start_date: form.plan_start_date,
        plan_end_date: form.plan_end_date,
        plan_manager: form.plan_manager || null,
        support_coordinator: form.support_coordinator || null,
        status: form.status,
        total_budget: parseFloat(form.total_budget) || 0,
        notes: form.notes || null,
        tenant_id: tenantId!,
        created_by: user?.id,
        updated_at: new Date().toISOString(),
      };
      if (editId) {
        await updateMutation("care_plans", editId, payload, { tenantId: tenantId!, userId: user?.id });
      } else {
        const created = await insertMutation<{ id: string }>("care_plans", payload, {
          tenantId: tenantId!, userId: user?.id, select: "id", single: true,
        });
        // Audit fix: a manually-created plan initialised NO funding buckets, so every budget
        // gate downstream passed vacuously and nothing could ever be committed or debited
        // against the plan. Same default category split the funding engine defines.
        const budget = parseFloat(form.total_budget) || 0;
        if (created?.id && budget > 0) {
          const { initializeFundingFromCarePlan } = await import("@/lib/funding-engine");
          await initializeFundingFromCarePlan(
            tenantId!, user?.id ?? "", created.id, selectedClientId,
            form.plan_type === "ndis" ? "ndis" : "aged_care", budget,
          );
        }
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["care_plans"] });
      toast.success(editId ? "Care plan updated" : "Care plan created");
      setOpen(false);
      setEditId(null);
      setForm(emptyForm);
      setSelectedClientId("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const openEdit = async (p: any) => {
    setEditId(p.id);
    setSelectedClientId(p.client_id);
    // NDIS number is encrypted at rest — decrypt (staff-gated, audit-logged) to pre-fill so a save
    // can't silently blank it.
    const ndis = (await dbRpc<string | null>("decrypt_care_plan_ndis", { _care_plan_id: p.id })).data;
    setForm({
      plan_type: p.plan_type,
      ndis_number: ndis || "",
      plan_start_date: p.plan_start_date,
      plan_end_date: p.plan_end_date,
      plan_manager: p.plan_manager || "",
      support_coordinator: p.support_coordinator || "",
      status: p.status,
      total_budget: String(p.total_budget),
      notes: p.notes || "",
    });
    setOpen(true);
  };

  const getClientName = (clientId: string) =>
    clients.find((c: any) => c.id === clientId)?.name || "Unknown";

  const filtered = plans.filter((p: any) =>
    !filterClient || getClientName(p.client_id).toLowerCase().includes(filterClient.toLowerCase())
  );

  const set = (key: keyof CarePlanForm, val: string) => setForm((f) => ({ ...f, [key]: val }));

  if (view === "goals" && selectedPlanId) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" onClick={() => { setView("list"); setSelectedPlanId(null); }}>
          ← Back to Care Plans
        </Button>
        <GoalsTracker carePlanId={selectedPlanId} />
      </div>
    );
  }

  if (view === "funds" && selectedPlanId) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" onClick={() => { setView("list"); setSelectedPlanId(null); }}>
          ← Back to Care Plans
        </Button>
        <FundsManagement carePlanId={selectedPlanId} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <Input
          placeholder="Filter by client…"
          value={filterClient}
          onChange={(e) => setFilterClient(e.target.value)}
          className="max-w-sm"
        />
        <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setEditId(null); setForm(emptyForm); setSelectedClientId(""); } }}>
          <DialogTrigger asChild>
            <Button><Plus className="h-4 w-4 mr-2" />New Care Plan</Button>
          </DialogTrigger>
          <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{editId ? "Edit Care Plan" : "New Care Plan"}</DialogTitle>
            </DialogHeader>
            <div className="grid gap-3">
              <Select value={selectedClientId} onValueChange={setSelectedClientId}>
                <SelectTrigger><SelectValue placeholder="Select client *" /></SelectTrigger>
                <SelectContent>
                  {clients.map((c: any) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={form.plan_type} onValueChange={(v) => set("plan_type", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ndis">NDIS</SelectItem>
                  <SelectItem value="aged_care">Aged Care</SelectItem>
                  <SelectItem value="private">Private</SelectItem>
                </SelectContent>
              </Select>
              {form.plan_type === "ndis" && (
                <Input placeholder="NDIS Number" value={form.ndis_number} onChange={(e) => set("ndis_number", e.target.value)} />
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-sm text-muted-foreground">Start Date *</label>
                  <Input type="date" value={form.plan_start_date} onChange={(e) => set("plan_start_date", e.target.value)} />
                </div>
                <div>
                  <label className="text-sm text-muted-foreground">End Date *</label>
                  <Input type="date" value={form.plan_end_date} onChange={(e) => set("plan_end_date", e.target.value)} />
                </div>
              </div>
              <Input placeholder="Plan Manager" value={form.plan_manager} onChange={(e) => set("plan_manager", e.target.value)} />
              <Input placeholder="Support Coordinator" value={form.support_coordinator} onChange={(e) => set("support_coordinator", e.target.value)} />
              <Input placeholder="Total Budget ($)" type="number" value={form.total_budget} onChange={(e) => set("total_budget", e.target.value)} />
              <Select value={form.status} onValueChange={(v) => set("status", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="expired">Expired</SelectItem>
                  <SelectItem value="under_review">Under Review</SelectItem>
                  <SelectItem value="cancelled">Cancelled</SelectItem>
                </SelectContent>
              </Select>
              <Textarea placeholder="Notes" value={form.notes} onChange={(e) => set("notes", e.target.value)} rows={3} />
              <Button
                onClick={() => save.mutate()}
                disabled={!selectedClientId || !form.plan_start_date || !form.plan_end_date || save.isPending}
                className="w-full"
              >
                {save.isPending ? "Saving…" : editId ? "Update" : "Create"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Client</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>NDIS #</TableHead>
                <TableHead>Period</TableHead>
                <TableHead>Budget</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-[140px]">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">Loading…</TableCell></TableRow>
              ) : filtered.length === 0 ? (
                <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">No care plans yet.</TableCell></TableRow>
              ) : filtered.map((p: any) => (
                <TableRow key={p.id}>
                  <TableCell className="font-medium">{getClientName(p.client_id)}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className="capitalize">{p.plan_type.replace("_", " ")}</Badge>
                  </TableCell>
                  <TableCell className="text-sm">{p.ndis_number_mask || "—"}</TableCell>
                  <TableCell className="text-sm">
                    {new Date(p.plan_start_date).toLocaleDateString()} – {new Date(p.plan_end_date).toLocaleDateString()}
                  </TableCell>
                  <TableCell className="font-medium">${Number(p.total_budget).toLocaleString()}</TableCell>
                  <TableCell>
                    <Badge variant={p.status === "active" ? "default" : "secondary"} className="capitalize">
                      {p.status.replace("_", " ")}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      <Button variant="ghost" size="icon" title="Goals" onClick={() => { setSelectedPlanId(p.id); setView("goals"); }}>
                        <Target className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="icon" title="Funding" onClick={() => { setSelectedPlanId(p.id); setView("funds"); }}>
                        <DollarSign className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={isPrinting}
                        title="Print signed copy (logs a print_jobs audit row)"
                        onClick={() => print("care_plan", p.id)}
                      >
                        <Printer className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="icon" onClick={() => openEdit(p)}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
