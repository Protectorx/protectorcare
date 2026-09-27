import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { validateRequired, hasErrors, reportFieldErrors, reportSaveError, reportSaveSuccess, fieldA11y, errorId, type FieldErrors } from "@/lib/form-feedback";
import { Plus, AlertTriangle, DollarSign, TrendingUp } from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

interface FundForm {
  category_name: string;
  allocated_amount: string;
  spent_amount: string;
  alert_threshold_pct: string;
}

const emptyFund: FundForm = {
  category_name: "",
  allocated_amount: "0",
  spent_amount: "0",
  alert_threshold_pct: "80",
};

const CATEGORY_PRESETS = [
  "Core — Assistance with Daily Life",
  "Core — Transport",
  "Core — Consumables",
  "Core — Assistance with Social & Community Participation",
  "Capacity Building — Support Coordination",
  "Capacity Building — Improved Living Arrangements",
  "Capacity Building — Increased Social & Community Participation",
  "Capacity Building — Finding & Keeping a Job",
  "Capacity Building — Improved Relationships",
  "Capacity Building — Improved Health & Wellbeing",
  "Capacity Building — Improved Learning",
  "Capacity Building — Improved Life Choices",
  "Capacity Building — Improved Daily Living",
  "Capital — Assistive Technology",
  "Capital — Home Modifications",
  "Capital — Specialist Disability Accommodation",
];

export default function FundsManagement({ carePlanId }: { carePlanId: string }) {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<FundForm>(emptyFund);
  const [errors, setErrors] = useState<FieldErrors>({});

  const { data: categories = [], isLoading } = useQuery({
    queryKey: ["ndis_funding_categories", carePlanId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("ndis_funding_categories")
        .select("*")
        .eq("care_plan_id", carePlanId)
        .eq("tenant_id", tenantId!)
        .order("category_name");
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenantId && !!carePlanId,
  });

  const save = useMutation({
    mutationFn: async () => {
      const payload = {
        care_plan_id: carePlanId,
        tenant_id: tenantId!,
        category_name: form.category_name,
        allocated_amount: parseFloat(form.allocated_amount) || 0,
        spent_amount: parseFloat(form.spent_amount) || 0,
        alert_threshold_pct: parseInt(form.alert_threshold_pct) || 80,
        updated_at: new Date().toISOString(),
      };
      if (editId) {
        await updateMutation("ndis_funding_categories", editId, payload);
      } else {
        await insertMutation("ndis_funding_categories", payload);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ndis_funding_categories", carePlanId] });
      reportSaveSuccess("Funding category", editId ? "updated" : "added");
      setOpen(false);
      setEditId(null);
      setForm(emptyFund);
      setErrors({});
    },
    onError: (e) => reportSaveError(e, { entity: "funding category", verb: editId ? "update" : "add" }),
  });

  const openEdit = (c: any) => {
    setEditId(c.id);
    setForm({
      category_name: c.category_name,
      allocated_amount: String(c.allocated_amount),
      spent_amount: String(c.spent_amount),
      alert_threshold_pct: String(c.alert_threshold_pct),
    });
    setOpen(true);
  };

  const set = (key: keyof FundForm, val: string) => {
    setForm((f) => ({ ...f, [key]: val }));
    setErrors((e) => { if (!e[key]) return e; const next = { ...e }; delete next[key]; return next; });
  };

  const submit = () => {
    const errs = validateRequired(form, {
      category_name: { required: true, label: "Category name", minLength: 2 },
      allocated_amount: { required: true, kind: "number", label: "Allocated amount" },
      spent_amount: { kind: "number", label: "Spent amount" },
      alert_threshold_pct: { required: true, kind: "integer", min: 1, max: 100, label: "Alert threshold" },
    });
    setErrors(errs);
    if (hasErrors(errs)) { reportFieldErrors(errs); return; }
    save.mutate();
  };

  const totalAllocated = categories.reduce((s: number, c: any) => s + Number(c.allocated_amount), 0);
  const totalSpent = categories.reduce((s: number, c: any) => s + Number(c.spent_amount), 0);
  const totalRemaining = totalAllocated - totalSpent;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold">Funds Management</h3>
          <p className="text-sm text-muted-foreground">NDIS funding categories & budget tracking</p>
        </div>
        <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setEditId(null); setForm(emptyFund); setErrors({}); } }}>
          <DialogTrigger asChild>
            <Button size="sm"><Plus className="h-4 w-4 mr-1" />Add Category</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>{editId ? "Edit Category" : "Add Funding Category"}</DialogTitle></DialogHeader>
            <div className="grid gap-3">
              <div>
                <label htmlFor="fund-category" className="text-sm text-muted-foreground mb-1 block">Category Name *</label>
                <Input
                  list="category-presets"
                  placeholder="Type or select a category"
                  value={form.category_name}
                  onChange={(e) => set("category_name", e.target.value)}
                  {...fieldA11y(errors, "category_name", "fund-category")}
                />
                {errors.category_name && <p id={errorId("fund-category")} className="text-xs text-destructive mt-1">{errors.category_name}</p>}
                <datalist id="category-presets">
                  {CATEGORY_PRESETS.map((p) => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="fund-allocated" className="text-sm text-muted-foreground">Allocated ($)</label>
                  <Input type="number" min="0" step="0.01" value={form.allocated_amount} onChange={(e) => set("allocated_amount", e.target.value)} {...fieldA11y(errors, "allocated_amount", "fund-allocated")} />
                  {errors.allocated_amount && <p id={errorId("fund-allocated")} className="text-xs text-destructive mt-1">{errors.allocated_amount}</p>}
                </div>
                <div>
                  <label htmlFor="fund-spent" className="text-sm text-muted-foreground">Spent ($)</label>
                  <Input type="number" min="0" step="0.01" value={form.spent_amount} onChange={(e) => set("spent_amount", e.target.value)} {...fieldA11y(errors, "spent_amount", "fund-spent")} />
                  {errors.spent_amount && <p id={errorId("fund-spent")} className="text-xs text-destructive mt-1">{errors.spent_amount}</p>}
                </div>
              </div>
              <div>
                <label htmlFor="fund-threshold" className="text-sm text-muted-foreground">Alert Threshold (%)</label>
                <Input type="number" min="1" max="100" value={form.alert_threshold_pct} onChange={(e) => set("alert_threshold_pct", e.target.value)} {...fieldA11y(errors, "alert_threshold_pct", "fund-threshold")} />
                {errors.alert_threshold_pct && <p id={errorId("fund-threshold")} className="text-xs text-destructive mt-1">{errors.alert_threshold_pct}</p>}
              </div>
              <Button onClick={submit} disabled={save.isPending} className="w-full">
                {save.isPending ? "Saving…" : editId ? "Update" : "Add"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardContent className="pt-4 flex items-center gap-3">
            <DollarSign className="h-8 w-8 text-primary" />
            <div>
              <p className="text-sm text-muted-foreground">Total Allocated</p>
              <p className="text-xl font-bold">${totalAllocated.toLocaleString()}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 flex items-center gap-3">
            <TrendingUp className="h-8 w-8 text-warning-emphasis" />
            <div>
              <p className="text-sm text-muted-foreground">Total Spent</p>
              <p className="text-xl font-bold">${totalSpent.toLocaleString()}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 flex items-center gap-3">
            <DollarSign className={`h-8 w-8 ${totalRemaining < 0 ? "text-destructive" : "text-success"}`} />
            <div>
              <p className="text-sm text-muted-foreground">Remaining</p>
              <p className="text-xl font-bold">${totalRemaining.toLocaleString()}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      {isLoading ? (
        <p className="text-center text-muted-foreground py-8">Loading…</p>
      ) : categories.length === 0 ? (
        <p className="text-center text-muted-foreground py-8">No funding categories added yet.</p>
      ) : (
        <div className="grid gap-3">
          {categories.map((c: any) => {
            const allocated = Number(c.allocated_amount);
            const spent = Number(c.spent_amount);
            const pct = allocated > 0 ? Math.round((spent / allocated) * 100) : 0;
            const isAlert = pct >= c.alert_threshold_pct;
            const isOver = pct > 100;
            return (
              <Card key={c.id} className="cursor-pointer hover:shadow-sm transition-shadow" onClick={() => openEdit(c)}>
                <CardContent className="py-4">
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm">{c.category_name}</span>
                      {isAlert && (
                        <Badge variant="destructive" className="text-xs gap-1">
                          <AlertTriangle className="h-3 w-3" />
                          {isOver ? "Over budget" : `${pct}% used`}
                        </Badge>
                      )}
                    </div>
                    <span className="text-sm text-muted-foreground">
                      ${spent.toLocaleString()} / ${allocated.toLocaleString()}
                    </span>
                  </div>
                  <Progress value={Math.min(pct, 100)} className={`h-2 ${isOver ? "[&>div]:bg-destructive" : isAlert ? "[&>div]:bg-warning" : ""}`} />
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
