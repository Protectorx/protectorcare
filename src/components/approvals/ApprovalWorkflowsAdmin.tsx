import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Loader2, Plus, Trash2, GitBranch, X } from "lucide-react";
import { toast } from "sonner";
import { APPROVER_ROLES, type ApprovalStep } from "@/lib/approval-engine";

const ENTITY_TYPES = [
  { value: "care_plan", label: "Care plan sign-off" },
  { value: "incident", label: "Incident report" },
  { value: "invoice", label: "Invoice approval" },
  { value: "expense", label: "Expense claim" },
  { value: "leave", label: "Leave request" },
  { value: "restrictive_practice", label: "Restrictive practice authorisation" },
  { value: "general", label: "General" },
];
const roleLabel = (r: string) => APPROVER_ROLES.find((x) => x.value === r)?.label ?? r;

interface Workflow { id: string; entity_type: string; name: string; steps: ApprovalStep[]; active: boolean; }

/** Define per-entity-type approval workflows (ordered role-based steps + SLA). company_admin+. */
export default function ApprovalWorkflowsAdmin() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [entityType, setEntityType] = useState("incident");
  const [name, setName] = useState("");
  const [steps, setSteps] = useState<ApprovalStep[]>([{ key: "step1", label: "", approver_role: "manager", sla_hours: 24 }]);

  const { data: workflows = [], isLoading } = useQuery({
    queryKey: ["approval_workflows", tenant?.id],
    queryFn: async (): Promise<Workflow[]> => {
      const { data, error } = await dbUntyped.from("approval_workflows").select("id, entity_type, name, steps, active").eq("tenant_id", tenant!.id).order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as Workflow[];
    },
    enabled: !!tenant,
  });

  const reset = () => { setEditId(null); setEntityType("incident"); setName(""); setSteps([{ key: "step1", label: "", approver_role: "manager", sla_hours: 24 }]); };

  const save = useMutation({
    mutationFn: async () => {
      if (!tenant) throw new Error("No tenant");
      const num = (v: unknown) => (v === "" || v == null || Number.isNaN(Number(v))) ? undefined : Number(v);
      const clean = steps.filter((s) => s.label.trim()).map((s, i) => ({
        key: s.key || `step${i + 1}`, label: s.label.trim(), approver_role: s.approver_role,
        sla_hours: num(s.sla_hours), min_amount: num(s.min_amount), max_amount: num(s.max_amount),
      }));
      if (clean.length === 0) throw new Error("Add at least one step with a label");
      if (!name.trim()) throw new Error("Name the workflow");
      const row = { tenant_id: tenant.id, entity_type: entityType, name: name.trim(), steps: clean, active: true };
      if (editId) await dbUntyped.from("approval_workflows").update(row).eq("id", editId);
      else await dbUntyped.from("approval_workflows").insert({ ...row, created_by: user?.id ?? null });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["approval_workflows"] }); setOpen(false); reset(); toast.success("Workflow saved"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggleActive = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => { await dbUntyped.from("approval_workflows").update({ active }).eq("id", id); },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["approval_workflows"] }),
  });
  const del = useMutation({
    mutationFn: async (id: string) => { await dbUntyped.from("approval_workflows").delete().eq("id", id); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["approval_workflows"] }); toast.success("Workflow deleted"); },
  });

  const openEdit = (w: Workflow) => { setEditId(w.id); setEntityType(w.entity_type); setName(w.name); setSteps(w.steps.length ? w.steps : [{ key: "step1", label: "", approver_role: "manager", sla_hours: 24 }]); setOpen(true); };
  const setStep = (i: number, patch: Partial<ApprovalStep>) => setSteps((prev) => prev.map((s, j) => j === i ? { ...s, ...patch } : s));

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">Define the ordered, role-based approval steps for each type of item. Starting an approval uses the active workflow for that type.</p>
        <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) reset(); }}>
          <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" /> New workflow</Button></DialogTrigger>
          <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
            <DialogHeader><DialogTitle>{editId ? "Edit" : "New"} approval workflow</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label className="text-xs">Applies to</Label>
                  <Select value={entityType} onValueChange={setEntityType}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{ENTITY_TYPES.map((e) => <SelectItem key={e.value} value={e.value}>{e.label}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-1"><Label className="text-xs">Name</Label><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Incident escalation" /></div>
              </div>
              <div className="space-y-2">
                <Label className="text-xs">Steps (in order)</Label>
                {steps.map((s, i) => (
                  <div key={i} className="rounded border border-border p-2 space-y-2">
                    <div className="flex gap-2 items-center">
                      <span className="text-xs text-muted-foreground w-4">{i + 1}</span>
                      <Input className="h-8 flex-1" value={s.label} onChange={(e) => setStep(i, { label: e.target.value })} placeholder="Step label (e.g. Coordinator approval)" />
                      <Select value={s.approver_role} onValueChange={(v) => setStep(i, { approver_role: v })}>
                        <SelectTrigger className="h-8 w-40"><SelectValue /></SelectTrigger>
                        <SelectContent>{APPROVER_ROLES.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectContent>
                      </Select>
                      <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => setSteps((prev) => prev.filter((_, j) => j !== i))}><X className="h-3.5 w-3.5" /></Button>
                    </div>
                    <div className="flex gap-3 items-center pl-6 text-[11px] text-muted-foreground">
                      <span className="flex items-center gap-1">SLA <Input className="h-7 w-16" type="number" value={s.sla_hours ?? ""} onChange={(e) => setStep(i, { sla_hours: e.target.value === "" ? undefined : Number(e.target.value) })} placeholder="h" />h</span>
                      <span className="flex items-center gap-1">Amount $ <Input className="h-7 w-20" type="number" value={s.min_amount ?? ""} onChange={(e) => setStep(i, { min_amount: e.target.value === "" ? undefined : Number(e.target.value) })} placeholder="min" /> – <Input className="h-7 w-20" type="number" value={s.max_amount ?? ""} onChange={(e) => setStep(i, { max_amount: e.target.value === "" ? undefined : Number(e.target.value) })} placeholder="max" /></span>
                    </div>
                  </div>
                ))}
                <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setSteps((prev) => [...prev, { key: `step${prev.length + 1}`, label: "", approver_role: "company_admin", sla_hours: 48 }])}><Plus className="h-3 w-3 mr-1" /> Add step</Button>
                <p className="text-[11px] text-muted-foreground">Amount range is optional and gates the step by value — e.g. a coordinator step for $50–500 and a finance step for $500+ (min only). Steps outside the amount are skipped for that item.</p>
              </div>
            </div>
            <DialogFooter><Button onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Save workflow</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {isLoading ? <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      : workflows.length === 0 ? <Card><CardContent className="py-10 text-center text-muted-foreground text-sm">No workflows yet. Create one to route approvals for a type of item.</CardContent></Card>
      : <div className="grid gap-2">{workflows.map((w) => (
          <Card key={w.id}>
            <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2">
              <CardTitle className="text-sm flex items-center gap-2"><GitBranch className="h-4 w-4" /> {w.name}
                <Badge variant="outline" className="text-[10px] capitalize">{w.entity_type.replace(/_/g, " ")}</Badge>
                {!w.active && <Badge variant="secondary" className="text-[10px]">inactive</Badge>}
              </CardTitle>
              <div className="flex items-center gap-1">
                <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => openEdit(w)}>Edit</Button>
                <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => toggleActive.mutate({ id: w.id, active: !w.active })}>{w.active ? "Deactivate" : "Activate"}</Button>
                <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => del.mutate(w.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            </CardHeader>
            <CardContent className="pt-0">
              <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                {(w.steps ?? []).map((s, i) => (
                  <span key={i} className="flex items-center gap-1">
                    <span className="rounded bg-secondary px-1.5 py-0.5">{s.label} <span className="opacity-70">({roleLabel(s.approver_role).split(" (")[0]}{s.sla_hours ? ` · ${s.sla_hours}h` : ""}{(s.min_amount != null || s.max_amount != null) ? ` · $${s.min_amount ?? 0}${s.max_amount != null ? `-${s.max_amount}` : "+"}` : ""})</span></span>
                    {i < w.steps.length - 1 && <span>→</span>}
                  </span>
                ))}
              </div>
            </CardContent>
          </Card>
        ))}</div>}
    </div>
  );
}
