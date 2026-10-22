import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Pencil, Plus } from "lucide-react";
import { QueryError } from "@/components/QueryError";
import { reportSaveSuccess } from "@/lib/form-feedback";
import { coordinationErrorMessage, formatMoney } from "@/lib/coordination";
import { supportAmountShown, supportLineAmount } from "@/lib/service-agreements";
import { toast } from "sonner";

interface SupportRow {
  id: string;
  support_category: string;
  item_code: string | null;
  description: string | null;
  allocated_amount: number | null;
  allocated_hours: number | null;
  unit_price: number | null;
  review_status: string | null;
}

interface SupportForm { support_category: string; item_code: string; description: string; allocated_amount: string; allocated_hours: string; unit_price: string }
const emptyForm: SupportForm = { support_category: "", item_code: "", description: "", allocated_amount: "", allocated_hours: "", unit_price: "" };

function num(v: string): number | null {
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * The plan's funded support lines (care_plan_supports). Written by managers and the client's
 * assigned coordinator (RLS can_write_care_plan); there is deliberately no delete — a line that no
 * longer applies is set to zero with a note. Items added to a plan still awaiting manager approval
 * stay pending with it (tg_clinical_plan_review_gate).
 */
export default function CarePlanSupportsEditor({ carePlanId }: { carePlanId: string }) {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<SupportRow | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<SupportForm>(emptyForm);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const { data: planReview } = useQuery({
    queryKey: ["care_plan_review_status", carePlanId],
    enabled: !!carePlanId,
    queryFn: async (): Promise<string | null> => {
      const { data, error } = await dbUntyped.from("care_plans").select("review_status").eq("id", carePlanId).maybeSingle();
      if (error) throw error;
      return data?.review_status ?? null;
    },
  });

  const { data: rows = [], isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["care_plan_supports", carePlanId],
    enabled: !!carePlanId && !!tenantId,
    meta: { errorInline: true },
    queryFn: async (): Promise<SupportRow[]> => {
      const { data, error: e } = await dbUntyped.from("care_plan_supports")
        .select("id, support_category, item_code, description, allocated_amount, allocated_hours, unit_price, review_status")
        .eq("care_plan_id", carePlanId).order("created_at");
      if (e) throw e;
      return data ?? [];
    },
  });

  const save = useMutation({
    mutationFn: async () => {
      const payload = {
        support_category: form.support_category.trim(),
        item_code: form.item_code.trim() || null,
        description: form.description.trim() || null,
        allocated_amount: num(form.allocated_amount) ?? 0,
        allocated_hours: num(form.allocated_hours),
        unit_price: num(form.unit_price),
        updated_at: new Date().toISOString(),
      };
      if (editing) {
        const { data, error: e } = await dbUntyped.from("care_plan_supports").update(payload).eq("id", editing.id).select("id");
        if (e) throw e;
        // RLS refuses by matching zero rows — never report that as saved.
        if (!data || data.length === 0) throw new Error("Support line not updated — you don't have permission to change this care plan.");
      } else {
        const { data, error: e } = await dbUntyped.from("care_plan_supports").insert({
          ...payload,
          tenant_id: tenantId,
          care_plan_id: carePlanId,
          // A line added to a plan awaiting approval waits with it.
          review_status: planReview === "pending_review" ? "pending_review" : "active",
        }).select("id");
        if (e) throw e;
        if (!data || data.length === 0) throw new Error("Support line not added — you don't have permission to change this care plan.");
      }
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["care_plan_supports", carePlanId] });
      reportSaveSuccess("Support line", editing ? "updated" : "added");
      setOpen(false); setEditing(null); setForm(emptyForm); setErrors({});
    },
    onError: (e) => toast.error(coordinationErrorMessage(e, { entity: "support line" })),
  });

  const openNew = () => { setEditing(null); setForm(emptyForm); setErrors({}); setOpen(true); };
  const openEdit = (r: SupportRow) => {
    setEditing(r);
    setForm({
      support_category: r.support_category ?? "",
      item_code: r.item_code ?? "",
      description: r.description ?? "",
      // The column's 0 means "no amount stated" (NOT NULL DEFAULT 0, E2E #8): open it blank, as the
      // field's hint says, rather than as a "$0" the agreement does not use. Saving blank keeps 0.
      allocated_amount: r.allocated_amount != null && Number(r.allocated_amount) !== 0 ? String(r.allocated_amount) : "",
      allocated_hours: r.allocated_hours != null ? String(r.allocated_hours) : "",
      unit_price: r.unit_price != null ? String(r.unit_price) : "",
    });
    setErrors({});
    setOpen(true);
  };
  const submit = () => {
    const errs: Record<string, string> = {};
    if (!form.support_category.trim()) errs.support_category = "Enter the support category.";
    for (const k of ["allocated_amount", "allocated_hours", "unit_price"] as const) {
      const n = num(form[k]);
      if (n !== null && (Number.isNaN(n) || n < 0)) errs[k] = "Enter a number of 0 or more.";
    }
    setErrors(errs);
    if (Object.keys(errs).length === 0) save.mutate();
  };
  const set = (k: keyof SupportForm, v: string) => { setForm((f) => ({ ...f, [k]: v })); setErrors((e) => { const n = { ...e }; delete n[k]; return n; }); };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">Funded supports</CardTitle>
        <Button size="sm" onClick={openNew}><Plus className="mr-1 h-4 w-4" />Add support</Button>
      </CardHeader>
      <CardContent className="p-0">
        {error ? (
          <div className="p-4"><QueryError what="support lines" error={error} onRetry={() => void refetch()} retrying={isFetching} /></div>
        ) : isLoading ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No support lines on this plan yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Category</TableHead>
                <TableHead className="hidden md:table-cell">Item</TableHead>
                <TableHead className="text-right">Allocated</TableHead>
                <TableHead className="hidden text-right md:table-cell">Hours</TableHead>
                <TableHead className="w-[60px]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <div className="font-medium">{r.support_category}</div>
                    {r.description && <div className="text-xs text-muted-foreground">{r.description}</div>}
                    {r.review_status === "pending_review" && <Badge variant="outline" className="mt-1">Awaiting manager approval</Badge>}
                  </TableCell>
                  <TableCell className="hidden font-mono text-xs md:table-cell">{r.item_code || "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {(() => {
                      // No amount stated (the column's 0) → the agreement prices the line as hours × rate; say so (E2E #8).
                      const shown = supportAmountShown(r.allocated_amount, r.allocated_hours, r.unit_price);
                      return (
                        <>
                          {formatMoney(shown.amount)}
                          {shown.derived && <div className="text-xs text-muted-foreground">hours × rate</div>}
                        </>
                      );
                    })()}
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums md:table-cell">{r.allocated_hours ?? "—"}</TableCell>
                  <TableCell>
                    <Button variant="ghost" size="icon" aria-label={`Edit ${r.support_category}`} onClick={() => openEdit(r)}><Pencil className="h-4 w-4" /></Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setEditing(null); setForm(emptyForm); setErrors({}); } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{editing ? "Edit support line" : "Add support line"}</DialogTitle></DialogHeader>
          <div className="grid gap-3">
            <div>
              <Label htmlFor="sup-cat">Support category *</Label>
              <Input id="sup-cat" value={form.support_category} onChange={(e) => set("support_category", e.target.value)} placeholder="e.g. Core — Assistance with daily life" />
              {errors.support_category && <p className="mt-1 text-xs text-destructive">{errors.support_category}</p>}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="sup-code">Item code</Label>
                <Input id="sup-code" value={form.item_code} onChange={(e) => set("item_code", e.target.value)} placeholder="01_011_0107_1_1" />
              </div>
              <div>
                <Label htmlFor="sup-amt">Allocated ($)</Label>
                <Input id="sup-amt" type="number" min="0" step="0.01" inputMode="decimal" value={form.allocated_amount}
                  placeholder={supportLineAmount(null, form.allocated_hours, form.unit_price) > 0
                    ? supportLineAmount(null, form.allocated_hours, form.unit_price).toFixed(2) : undefined}
                  onChange={(e) => set("allocated_amount", e.target.value)} />
                {errors.allocated_amount && <p className="mt-1 text-xs text-destructive">{errors.allocated_amount}</p>}
                {!errors.allocated_amount && <p className="mt-1 text-xs text-muted-foreground">Leave blank to use hours × unit price.</p>}
              </div>
              <div>
                <Label htmlFor="sup-hours">Hours</Label>
                <Input id="sup-hours" type="number" min="0" step="0.25" inputMode="decimal" value={form.allocated_hours} onChange={(e) => set("allocated_hours", e.target.value)} />
                {errors.allocated_hours && <p className="mt-1 text-xs text-destructive">{errors.allocated_hours}</p>}
              </div>
              <div>
                <Label htmlFor="sup-price">Unit price ($)</Label>
                <Input id="sup-price" type="number" min="0" step="0.01" inputMode="decimal" value={form.unit_price} onChange={(e) => set("unit_price", e.target.value)} />
                {errors.unit_price && <p className="mt-1 text-xs text-destructive">{errors.unit_price}</p>}
              </div>
            </div>
            <div>
              <Label htmlFor="sup-desc">Description</Label>
              <Textarea id="sup-desc" rows={2} value={form.description} onChange={(e) => set("description", e.target.value)} />
            </div>
            <p className="text-xs text-muted-foreground">
              Support lines describe what the plan funds. Funding buckets (what can be billed) are set up by a manager.
            </p>
            <Button onClick={submit} disabled={save.isPending}>{save.isPending ? "Saving…" : editing ? "Save support line" : "Add support line"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
