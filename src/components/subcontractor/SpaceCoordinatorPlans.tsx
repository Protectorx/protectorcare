// BR-1 space: a space's in-house coordinator amends care plans, goals and funded supports for its own clients (owner:
// "Yes" — the same powers tenant coordinators have). Everything goes through the space_coord_* functions, which only
// pass for the coordinator's own active assignment on a client allocated to their space; review status stays a
// manager decision and nothing is deleted from here.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { dbRpc } from "@/integrations/supabase/db";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Loader2 } from "lucide-react";
import { changedFields } from "@/lib/space-coordination";

export interface SpaceGoal { id: string; category: string; goal_text: string; status: string; target_date: string | null; progress_notes: string | null; review_status: string }
export interface SpaceSupport { id: string; support_category: string; description: string | null; item_code: string | null; allocated_amount: number; allocated_hours: number | null; unit_price: number | null; review_status: string }
export interface SpacePlan { id: string; plan_type: string; status: string; review_status: string; plan_start_date: string; plan_end_date: string; total_budget: number; notes: string | null; goals: SpaceGoal[]; supports: SpaceSupport[] }

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(fn, args);
  if (error) throw new Error(error.message.replace(/^[a-z_]+:\s*/, ""));
  return data as T;
}

export function SpaceCoordinatorPlans({ clientId, clientName, open, onClose }: { clientId: string; clientName: string; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const key = ["space-coord-plans", clientId];
  const { data, isLoading, error } = useQuery({
    queryKey: key, enabled: open,
    queryFn: () => rpc<{ plans: SpacePlan[] }>("space_coord_get_plans", { _client_id: clientId }),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const save = useMutation({
    mutationFn: (v: { fn: string; args: Record<string, unknown> }) => rpc<string>(v.fn, v.args),
    onSuccess: () => { toast.success("Saved"); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Care plan — {clientName}</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground">You can amend this participant's plan, goals and funded supports as their coordinator. Approving a plan stays with PRTCAS managers, and items can't be deleted from here.</p>
        {isLoading && <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin" /></div>}
        {error && <p className="text-sm text-destructive">{(error as Error).message}</p>}
        {(data?.plans ?? []).length === 0 && !isLoading && !error && (
          <Button size="sm" onClick={() => save.mutate({ fn: "space_coord_save_plan", args: { _client_id: clientId, _plan_id: null, _fields: {} } })}>Start a care plan</Button>
        )}
        {(data?.plans ?? []).map((p) => <PlanBlock key={p.id} clientId={clientId} plan={p} busy={save.isPending} onSave={(fn, args) => save.mutate({ fn, args })} />)}
      </DialogContent>
    </Dialog>
  );
}

function PlanBlock({ clientId, plan, busy, onSave }: { clientId: string; plan: SpacePlan; busy: boolean; onSave: (fn: string, args: Record<string, unknown>) => void }) {
  const [h, setH] = useState({ plan_start_date: plan.plan_start_date, plan_end_date: plan.plan_end_date, total_budget: String(plan.total_budget ?? ""), notes: plan.notes ?? "" });
  const [goal, setGoal] = useState({ category: "", goal_text: "" });
  const [sup, setSup] = useState({ support_category: "", allocated_amount: "", item_code: "" });
  return (
    <div className="space-y-3 rounded-md border p-3" data-testid="space-plan">
      <div className="flex items-center gap-2 text-sm font-medium">{plan.plan_type.toUpperCase()} plan <Badge variant="outline">{plan.review_status === "pending_review" ? "Awaiting PRTCAS approval" : plan.status}</Badge></div>
      <div className="grid gap-2 sm:grid-cols-4">
        <div className="space-y-1"><Label className="text-xs">Start</Label><Input type="date" value={h.plan_start_date} onChange={(e) => setH((x) => ({ ...x, plan_start_date: e.target.value }))} /></div>
        <div className="space-y-1"><Label className="text-xs">End</Label><Input type="date" value={h.plan_end_date} onChange={(e) => setH((x) => ({ ...x, plan_end_date: e.target.value }))} /></div>
        <div className="space-y-1"><Label className="text-xs">Total budget</Label><Input inputMode="decimal" value={h.total_budget} onChange={(e) => setH((x) => ({ ...x, total_budget: e.target.value }))} /></div>
        <div className="flex items-end"><Button size="sm" disabled={busy} onClick={() => onSave("space_coord_save_plan", { _client_id: clientId, _plan_id: plan.id, _fields: changedFields({ ...plan, total_budget: String(plan.total_budget), notes: plan.notes ?? "" }, h) })}>Save plan</Button></div>
      </div>
      <div className="space-y-1"><Label className="text-xs">Notes</Label><Textarea rows={2} value={h.notes} onChange={(e) => setH((x) => ({ ...x, notes: e.target.value }))} /></div>

      <p className="pt-1 text-xs font-semibold uppercase text-muted-foreground">Goals</p>
      {plan.goals.map((g) => <GoalRow key={g.id} planId={plan.id} goal={g} busy={busy} onSave={onSave} />)}
      <div className="grid gap-2 sm:grid-cols-[140px_1fr_auto]">
        <Input placeholder="Category" value={goal.category} onChange={(e) => setGoal((x) => ({ ...x, category: e.target.value }))} />
        <Input placeholder="New goal" value={goal.goal_text} onChange={(e) => setGoal((x) => ({ ...x, goal_text: e.target.value }))} />
        <Button size="sm" variant="outline" disabled={busy || !goal.goal_text.trim()} onClick={() => { onSave("space_coord_save_goal", { _care_plan_id: plan.id, _goal_id: null, _fields: goal }); setGoal({ category: "", goal_text: "" }); }}>Add goal</Button>
      </div>

      <p className="pt-1 text-xs font-semibold uppercase text-muted-foreground">Funded supports</p>
      {plan.supports.map((s) => <SupportRow key={s.id} planId={plan.id} support={s} busy={busy} onSave={onSave} />)}
      <div className="grid gap-2 sm:grid-cols-[1fr_140px_120px_auto]">
        <Input placeholder="Support category" value={sup.support_category} onChange={(e) => setSup((x) => ({ ...x, support_category: e.target.value }))} />
        <Input placeholder="Item code" value={sup.item_code} onChange={(e) => setSup((x) => ({ ...x, item_code: e.target.value }))} />
        <Input placeholder="Amount" inputMode="decimal" value={sup.allocated_amount} onChange={(e) => setSup((x) => ({ ...x, allocated_amount: e.target.value }))} />
        <Button size="sm" variant="outline" disabled={busy || !sup.support_category.trim()} onClick={() => { onSave("space_coord_save_support", { _care_plan_id: plan.id, _support_id: null, _fields: sup }); setSup({ support_category: "", allocated_amount: "", item_code: "" }); }}>Add support</Button>
      </div>
    </div>
  );
}

function GoalRow({ planId, goal, busy, onSave }: { planId: string; goal: SpaceGoal; busy: boolean; onSave: (fn: string, args: Record<string, unknown>) => void }) {
  const [v, setV] = useState({ goal_text: goal.goal_text, status: goal.status, progress_notes: goal.progress_notes ?? "" });
  return (
    <div className="grid gap-2 sm:grid-cols-[1fr_130px_1fr_auto] items-start">
      <Input value={v.goal_text} onChange={(e) => setV((x) => ({ ...x, goal_text: e.target.value }))} />
      <Input value={v.status} onChange={(e) => setV((x) => ({ ...x, status: e.target.value }))} aria-label="Goal status" />
      <Input placeholder="Progress notes" value={v.progress_notes} onChange={(e) => setV((x) => ({ ...x, progress_notes: e.target.value }))} />
      <Button size="sm" variant="outline" disabled={busy} onClick={() => onSave("space_coord_save_goal", { _care_plan_id: planId, _goal_id: goal.id, _fields: changedFields({ ...goal, progress_notes: goal.progress_notes ?? "" }, v) })}>Save</Button>
    </div>
  );
}

function SupportRow({ planId, support, busy, onSave }: { planId: string; support: SpaceSupport; busy: boolean; onSave: (fn: string, args: Record<string, unknown>) => void }) {
  const [v, setV] = useState({ support_category: support.support_category, allocated_amount: String(support.allocated_amount ?? ""), item_code: support.item_code ?? "" });
  return (
    <div className="grid gap-2 sm:grid-cols-[1fr_140px_120px_auto]">
      <Input value={v.support_category} onChange={(e) => setV((x) => ({ ...x, support_category: e.target.value }))} />
      <Input value={v.item_code} onChange={(e) => setV((x) => ({ ...x, item_code: e.target.value }))} aria-label="Item code" />
      <Input inputMode="decimal" value={v.allocated_amount} onChange={(e) => setV((x) => ({ ...x, allocated_amount: e.target.value }))} aria-label="Amount" />
      <Button size="sm" variant="outline" disabled={busy} onClick={() => onSave("space_coord_save_support", { _care_plan_id: planId, _support_id: support.id, _fields: changedFields({ ...support, allocated_amount: String(support.allocated_amount), item_code: support.item_code ?? "" }, v) })}>Save</Button>
    </div>
  );
}
