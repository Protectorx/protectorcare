import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { toast } from "sonner";
import { Plus, CheckCircle2, Clock, XCircle } from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { QueryError } from "@/components/QueryError";
import { coordinationErrorMessage } from "@/lib/coordination";

interface GoalForm {
  goal_text: string;
  category: string;
  target_date: string;
  status: string;
  progress_notes: string;
}

const emptyGoal: GoalForm = {
  goal_text: "",
  category: "daily_living",
  target_date: "",
  status: "active",
  progress_notes: "",
};

const CATEGORIES = [
  { value: "daily_living", label: "Daily Living" },
  { value: "community", label: "Community Participation" },
  { value: "employment", label: "Employment" },
  { value: "health", label: "Health & Wellbeing" },
  { value: "relationships", label: "Relationships" },
  { value: "independence", label: "Independence" },
  { value: "safety", label: "Safety" },
];

const statusConfig: Record<string, { icon: any; color: string }> = {
  active: { icon: Clock, color: "text-info" },
  achieved: { icon: CheckCircle2, color: "text-success" },
  discontinued: { icon: XCircle, color: "text-destructive" },
};

export default function GoalsTracker({ carePlanId }: { carePlanId: string }) {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<GoalForm>(emptyGoal);

  // A goal added to a plan still awaiting manager approval waits with it (tg_clinical_plan_review_gate
  // refuses an 'active' goal there for anyone but a manager).
  const { data: planReview } = useQuery({
    queryKey: ["care_plan_review_status", carePlanId],
    enabled: !!carePlanId,
    queryFn: async (): Promise<string | null> => {
      const { data, error } = await supabase.from("care_plans").select("review_status").eq("id", carePlanId).maybeSingle();
      if (error) throw error;
      return (data as { review_status?: string | null } | null)?.review_status ?? null;
    },
  });

  const { data: goals = [], isLoading, error: goalsError, refetch: refetchGoals, isFetching: goalsFetching } = useQuery({
    queryKey: ["care_plan_goals", carePlanId],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await supabase
        .from("care_plan_goals")
        .select("*")
        .eq("care_plan_id", carePlanId)
        .eq("tenant_id", tenantId!)
        .order("created_at", { ascending: false });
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
        goal_text: form.goal_text,
        category: form.category,
        target_date: form.target_date || null,
        status: form.status,
        progress_notes: form.progress_notes || null,
        updated_at: new Date().toISOString(),
      };
      if (editId) {
        // RLS refuses an edit by matching zero rows — don't report that as "Goal updated".
        const updated = await migrateMutation<Array<{ id: string }>>("care_plan_goals", "update", payload, { id: editId, select: "id" });
        if (!updated || updated.length === 0) {
          throw new Error("Goal not updated — you don't have permission to change this care plan.");
        }
      } else {
        await insertMutation("care_plan_goals", {
          ...payload,
          review_status: planReview === "pending_review" ? "pending_review" : "active",
        });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["care_plan_goals", carePlanId] });
      qc.invalidateQueries({ queryKey: ["coordinator-caseload"] });
      toast.success(editId ? "Goal updated" : "Goal added");
      setOpen(false);
      setEditId(null);
      setForm(emptyGoal);
    },
    onError: (e: Error) => toast.error(coordinationErrorMessage(e, { entity: "goal" })),
  });

  const markStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      const { data, error } = await supabase
        .from("care_plan_goals")
        .update({ status, updated_at: new Date().toISOString() })
        .eq("id", id)
        .select("id");
      if (error) throw error;
      // RLS refuses an update by returning zero rows, not an error (plan writes are limited to
      // managers, company admins and the client's support coordinator) — don't report success.
      if (!data || data.length === 0) throw new Error("Goal not updated — you don't have permission to change this care plan.");
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["care_plan_goals", carePlanId] });
      toast.success("Goal status updated");
    },
    onError: (e: any) => toast.error(e?.message ?? "Something went wrong"),
  });

  const openEdit = (g: any) => {
    setEditId(g.id);
    setForm({
      goal_text: g.goal_text,
      category: g.category,
      target_date: g.target_date || "",
      status: g.status,
      progress_notes: g.progress_notes || "",
    });
    setOpen(true);
  };

  const set = (key: keyof GoalForm, val: string) => setForm((f) => ({ ...f, [key]: val }));

  const totalGoals = goals.length;
  const achieved = goals.filter((g: any) => g.status === "achieved").length;
  const progressPct = totalGoals > 0 ? Math.round((achieved / totalGoals) * 100) : 0;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold">Care Plan Goals</h3>
          <p className="text-sm text-muted-foreground">{achieved}/{totalGoals} goals achieved</p>
        </div>
        <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setEditId(null); setForm(emptyGoal); } }}>
          <DialogTrigger asChild>
            <Button size="sm"><Plus className="h-4 w-4 mr-1" />Add Goal</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>{editId ? "Edit Goal" : "New Goal"}</DialogTitle></DialogHeader>
            <div className="grid gap-3">
              <Textarea placeholder="Goal description *" value={form.goal_text} onChange={(e) => set("goal_text", e.target.value)} rows={3} />
              <Select value={form.category} onValueChange={(v) => set("category", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CATEGORIES.map((c) => (
                    <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div>
                <label className="text-sm text-muted-foreground">Target Date</label>
                <Input type="date" value={form.target_date} onChange={(e) => set("target_date", e.target.value)} />
              </div>
              <Select value={form.status} onValueChange={(v) => set("status", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="achieved">Achieved</SelectItem>
                  <SelectItem value="discontinued">Discontinued</SelectItem>
                </SelectContent>
              </Select>
              <Textarea placeholder="Progress notes" value={form.progress_notes} onChange={(e) => set("progress_notes", e.target.value)} rows={2} />
              <Button onClick={() => save.mutate()} disabled={!form.goal_text || save.isPending} className="w-full">
                {save.isPending ? "Saving…" : editId ? "Update" : "Add Goal"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <Card>
        <CardContent className="pt-4">
          <div className="flex items-center gap-3 mb-1">
            <span className="text-sm font-medium">Overall Progress</span>
            <span className="text-sm text-muted-foreground">{progressPct}%</span>
          </div>
          <Progress value={progressPct} className="h-2" />
        </CardContent>
      </Card>

      {goalsError ? (
        <QueryError what="goals" error={goalsError} onRetry={() => void refetchGoals()} retrying={goalsFetching} />
      ) : isLoading ? (
        <p className="text-center text-muted-foreground py-8">Loading goals…</p>
      ) : goals.length === 0 ? (
        <p className="text-center text-muted-foreground py-8">No goals yet. Add the first goal above.</p>
      ) : (
        <div className="grid gap-3">
          {goals.map((g: any) => {
            const cfg = statusConfig[g.status] || statusConfig.active;
            const Icon = cfg.icon;
            const catLabel = CATEGORIES.find((c) => c.value === g.category)?.label || g.category;
            return (
              <Card key={g.id} className="cursor-pointer hover:shadow-sm transition-shadow" onClick={() => openEdit(g)}>
                <CardContent className="py-4 flex items-start gap-3">
                  <Icon className={`h-5 w-5 mt-0.5 shrink-0 ${cfg.color}`} />
                  <div className="flex-1 min-w-0">
                    <p className="font-medium">{g.goal_text}</p>
                    <div className="flex flex-wrap gap-2 mt-1">
                      <Badge variant="outline" className="text-xs">{catLabel}</Badge>
                      {g.target_date && (
                        <span className="text-xs text-muted-foreground">
                          Target: {new Date(g.target_date).toLocaleDateString()}
                        </span>
                      )}
                    </div>
                    {g.review_status === "pending_review" && (
                      <Badge variant="outline" className="mt-1 text-xs">Awaiting manager approval</Badge>
                    )}
                    {g.progress_notes && (
                      <p className="text-sm text-muted-foreground mt-1 line-clamp-2">{g.progress_notes}</p>
                    )}
                  </div>
                  <div className="flex gap-1 shrink-0">
                    {g.status !== "achieved" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-success"
                        onClick={(e) => { e.stopPropagation(); markStatus.mutate({ id: g.id, status: "achieved" }); }}
                      >
                        ✓ Achieved
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
