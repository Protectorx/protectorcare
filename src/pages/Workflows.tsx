import { useState } from "react";
import { Plus, Loader2, Trash2, Zap, ArrowRight, PenTool } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { updateMutation as updateMut, migrateMutation } from "@/lib/migrate-mutation";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { WORKFLOW_TRIGGERS, WORKFLOW_ACTIONS, actionLabel, validateWorkflowActions, type WorkflowActionInput } from "@/lib/workflow-catalog";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { isDemo, DEMO_WORKFLOWS } from "@/lib/demo-data";
import { WorkflowVisualEditor } from "@/components/WorkflowVisualEditor";
import { ModuleHeader } from "@/components/ModuleHeader";

const triggers = WORKFLOW_TRIGGERS;
const actions = WORKFLOW_ACTIONS;

const workflowSchema = z.object({
  name: z.string().min(2, "Name is required"),
  description: z.string().optional(),
  triggerType: z.string().min(1, "Select a trigger"),
  actionType: z.string().min(1, "Select an action"),
  webhookUrl: z.string().optional(),
  emailTo: z.string().optional(),
});
type WorkflowFormData = z.infer<typeof workflowSchema>;

export default function Workflows() {
  const [isOpen, setIsOpen] = useState(false);
  const [showVisualEditor, setShowVisualEditor] = useState(false);
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const { register, handleSubmit, reset, setValue, watch, formState: { errors } } = useForm<WorkflowFormData>({ resolver: zodResolver(workflowSchema) });
  const selectedTrigger = watch("triggerType");
  const selectedAction = watch("actionType");
  const demo = isDemo();

  const { data: dbWorkflows = [], isLoading, error: loadError, refetch } = useQuery({
    queryKey: ["workflows"],
    queryFn: async () => {
      const { data, error } = await supabase.from("workflows").select("*, workflow_actions(*)").order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenant && !demo,
  });

  // Real run and delivery figures: workflow_logs (one row per workflow run, written by
  // execute-workflow) and workflow_event_outbox (server-side event delivery).
  const { data: runStats, error: statsError } = useQuery({
    queryKey: ["workflow_run_stats", tenant?.id],
    queryFn: async () => {
      const count = async (q: PromiseLike<{ count: number | null; error: { message: string } | null }>) => {
        const { count: n, error } = await q;
        if (error) throw new Error(error.message);
        return n ?? 0;
      };
      const [runs, runProblems, pending, failed] = await Promise.all([
        count(supabase.from("workflow_logs").select("id", { count: "exact", head: true })),
        count(supabase.from("workflow_logs").select("id", { count: "exact", head: true }).neq("status", "success")),
        count(dbUntyped.from("workflow_event_outbox").select("id", { count: "exact", head: true }).in("status", ["pending", "dispatched"])),
        count(dbUntyped.from("workflow_event_outbox").select("id", { count: "exact", head: true }).eq("status", "failed")),
      ]);
      return { runs, runProblems, pending, failed };
    },
    enabled: !!tenant && !demo,
  });

  const workflows = demo ? DEMO_WORKFLOWS : dbWorkflows;

  const createMutation = useMutation({
    mutationFn: async (data: WorkflowFormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      const action: WorkflowActionInput = {
        type: data.actionType as WorkflowActionInput["type"],
        config: data.actionType === "call_webhook" ? { url: (data.webhookUrl ?? "").trim() }
          : data.actionType === "send_email" ? { to: (data.emailTo ?? "").trim() } : {},
      };
      const invalid = validateWorkflowActions([action]);
      if (invalid) throw new Error(invalid);
      // One transaction: the workflow and its action are saved together or not at all.
      const { error } = await dbRpc<string>("save_workflow", {
        p_name: data.name, p_description: data.description || null, p_trigger_type: data.triggerType,
        p_actions: [action], p_is_active: true,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["workflows"] }); setIsOpen(false); reset(); toast.success("Workflow created"); },
    onError: (e) => toast.error(e.message),
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) => {
      await updateMut("workflows", id, { is_active: isActive });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["workflows"] }); toast.success("Workflow updated"); },
    onError: (e) => toast.error(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await migrateMutation("workflows", "delete", {}, { id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["workflows"] }); toast.success("Workflow deleted"); },
    onError: (e) => toast.error(e.message),
  });

  if (!demo && isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;
  if (!demo && loadError) {
    return (
      <Card>
        <CardContent className="py-10 text-center space-y-3">
          <p className="font-semibold">Workflows could not be loaded</p>
          <p className="text-sm text-muted-foreground">{(loadError as Error).message}</p>
          <Button variant="outline" onClick={() => refetch()}>Try again</Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="workflows"
        title="Workflows"
        description="Automate business processes with triggers, conditions, and actions"
        actions={<>
          <Button size="sm" variant="outline" onClick={() => setShowVisualEditor(true)}>
            <PenTool className="h-4 w-4 mr-1" /> Visual Builder
          </Button>
          <Dialog open={isOpen} onOpenChange={setIsOpen}>
            <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" /> Quick Create</Button></DialogTrigger>
            <DialogContent className="max-w-lg">
              <DialogHeader><DialogTitle>Create Workflow</DialogTitle></DialogHeader>
              <form onSubmit={handleSubmit((d) => createMutation.mutate(d))} className="space-y-4">
                <div className="space-y-2">
                  <Label>Workflow Name</Label>
                  <Input placeholder="e.g., Notify on new deals" {...register("name")} />
                  {errors.name && <p className="text-sm text-destructive">{errors.name.message}</p>}
                </div>
                <div className="space-y-2">
                  <Label>Description</Label>
                  <Input placeholder="Optional description" {...register("description")} />
                </div>
                <div className="space-y-2">
                  <Label>When this happens (Trigger)</Label>
                  <Select onValueChange={(v) => setValue("triggerType", v)}>
                    <SelectTrigger><SelectValue placeholder="Select trigger" /></SelectTrigger>
                    <SelectContent>
                      {triggers.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {errors.triggerType && <p className="text-sm text-destructive">{errors.triggerType.message}</p>}
                </div>
                <div className="space-y-2">
                  <Label>Then do this (Action)</Label>
                  <Select onValueChange={(v) => setValue("actionType", v)}>
                    <SelectTrigger><SelectValue placeholder="Select action" /></SelectTrigger>
                    <SelectContent>
                      {actions.map((a) => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {errors.actionType && <p className="text-sm text-destructive">{errors.actionType.message}</p>}
                </div>
                {selectedAction === "call_webhook" && (
                  <div className="space-y-2">
                    <Label>Webhook URL</Label>
                    <Input placeholder="https://example.com/webhook" {...register("webhookUrl")} />
                    {errors.webhookUrl && <p className="text-sm text-destructive">{errors.webhookUrl.message}</p>}
                  </div>
                )}
                {selectedAction === "send_email" && (
                  <div className="space-y-2">
                    <Label>Send the email to</Label>
                    <Input type="email" placeholder="team@example.com" {...register("emailTo")} />
                  </div>
                )}
                {selectedTrigger && (
                  <p className="text-xs text-muted-foreground">{triggers.find((t) => t.value === selectedTrigger)?.description}</p>
                )}
                {selectedTrigger && selectedAction && (
                  <Card className="bg-muted/50">
                    <CardContent className="pt-4">
                      <div className="flex items-center gap-3 text-sm">
                        <Badge variant="outline" className="bg-info/10 text-info">{triggers.find((t) => t.value === selectedTrigger)?.label}</Badge>
                        <ArrowRight className="h-4 w-4 text-muted-foreground" />
                        <Badge variant="outline" className="bg-success/10 text-success">{actions.find((a) => a.value === selectedAction)?.label}</Badge>
                      </div>
                    </CardContent>
                  </Card>
                )}
                <div className="flex justify-end gap-2 pt-2">
                  <Button type="button" variant="outline" onClick={() => setIsOpen(false)}>Cancel</Button>
                  <Button type="submit" disabled={createMutation.isPending}>{createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Create Workflow</Button>
                </div>
              </form>
            </DialogContent>
          </Dialog>
        </>}
      />

      {/* Visual Editor Dialog */}
      <Dialog open={showVisualEditor} onOpenChange={setShowVisualEditor}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Visual Workflow Builder</DialogTitle></DialogHeader>
          <WorkflowVisualEditor onClose={() => setShowVisualEditor(false)} />
        </DialogContent>
      </Dialog>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: "Total Workflows", value: workflows.length },
          { label: "Active", value: workflows.filter((w) => w.is_active).length },
          { label: "Inactive", value: workflows.filter((w) => !w.is_active).length },
          { label: "Runs (with problems)", value: demo ? "—" : statsError ? "Unavailable" : runStats ? `${runStats.runs} (${runStats.runProblems})` : "…" },
        ].map((kpi) => (
          <Card key={kpi.label}><CardContent className="pt-6"><p className="text-sm text-muted-foreground">{kpi.label}</p><p className="text-2xl font-bold mt-1">{kpi.value}</p></CardContent></Card>
        ))}
      </div>

      {!demo && runStats && (runStats.failed > 0 || runStats.pending > 0) && (
        <p className={`text-sm ${runStats.failed > 0 ? "text-destructive" : "text-muted-foreground"}`}>
          {runStats.failed > 0 && `${runStats.failed} event${runStats.failed === 1 ? "" : "s"} could not be delivered to the workflow engine after 5 attempts. `}
          {runStats.pending > 0 && `${runStats.pending} event${runStats.pending === 1 ? " is" : "s are"} queued for delivery (runs every 2 minutes).`}
        </p>
      )}

      {workflows.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center">
            <Zap className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
            <h3 className="font-semibold mb-1">No workflows yet</h3>
            <p className="text-sm text-muted-foreground mb-4">Create your first automation to streamline business processes</p>
            <div className="flex justify-center gap-2">
              <Button variant="outline" onClick={() => setShowVisualEditor(true)}><PenTool className="h-4 w-4 mr-1" /> Visual Builder</Button>
              <Button onClick={() => setIsOpen(true)}><Plus className="h-4 w-4 mr-1" /> Quick Create</Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {workflows.map((wf) => {
            const trigger = triggers.find((t) => t.value === wf.trigger_type);
            const wfActions = [...((wf as any).workflow_actions || [])].sort((a: any, b: any) => (a.action_order ?? 0) - (b.action_order ?? 0));
            return (
              <Card key={wf.id} className={!wf.is_active ? "opacity-60" : ""}>
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between">
                    <div>
                      <CardTitle className="text-base">{wf.name}</CardTitle>
                      {wf.description && <CardDescription className="text-xs mt-0.5">{wf.description}</CardDescription>}
                    </div>
                    <Switch checked={wf.is_active} onCheckedChange={(checked) => toggleMutation.mutate({ id: wf.id, isActive: checked })} />
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="flex flex-wrap items-center gap-2 text-xs mb-3">
                    <Badge variant="outline" className="bg-info/10 text-info">{trigger?.label || wf.trigger_type}</Badge>
                    <ArrowRight className="h-3 w-3 text-muted-foreground" />
                    {wfActions.length === 0
                      ? <Badge variant="outline" className="bg-destructive/10 text-destructive">No actions</Badge>
                      : wfActions.map((a: any) => (
                          <Badge key={a.id ?? a.action_type} variant="outline" className={actions.some((x) => x.value === a.action_type) ? "bg-success/10 text-success" : "bg-destructive/10 text-destructive"}>
                            {actionLabel(a.action_type)}
                          </Badge>
                        ))}
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">{new Date(wf.created_at).toLocaleDateString()}</span>
                    <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive hover:text-destructive" onClick={() => deleteMutation.mutate(wf.id)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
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
