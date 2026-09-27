import { useState } from "react";
import { Plus, Loader2, Trash2, Zap, ArrowRight, PenTool } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { insertMutation, updateMutation as updateMut, migrateMutation } from "@/lib/migrate-mutation";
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
import { webhookUrlError } from "@/lib/webhook-url";

// Only triggers that are actually emitted to the workflow engine. deal_stage_changed
// and invoice_overdue were never emitted (see WorkflowVisualEditor TRIGGERS) — a
// workflow saved on them shows "Active" but silently never fires, so they're removed.
const triggers = [
  { value: "deal_created", label: "Deal Created", description: "When a new deal is added to CRM" },
  { value: "invoice_created", label: "Invoice Created", description: "When a new invoice is generated" },
  { value: "task_completed", label: "Task Completed", description: "When a task status changes to done" },
  { value: "task_created", label: "Task Created", description: "When a new task is added" },
  { value: "order_created", label: "Order Created", description: "When a new sales order is placed" },
  { value: "employee_added", label: "Employee Added", description: "When a new employee joins" },
];

const actions = [
  { value: "send_notification", label: "Send Notification", description: "Show in-app notification" },
  { value: "create_task", label: "Create Task", description: "Automatically create a follow-up task" },
  { value: "call_webhook", label: "Call Webhook", description: "Send data to an external URL" },
  { value: "update_field", label: "Update Field", description: "Change a field value on the record" },
  { value: "assign_user", label: "Assign User", description: "Assign the record to a team member" },
  { value: "send_email", label: "Send Email", description: "Send an email notification" },
];

const workflowSchema = z.object({
  name: z.string().min(2, "Name is required"),
  description: z.string().optional(),
  triggerType: z.string().min(1, "Select a trigger"),
  actionType: z.string().min(1, "Select an action"),
  webhookUrl: z.string().url().optional().or(z.literal("")),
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

  const { data: dbWorkflows = [], isLoading } = useQuery({
    queryKey: ["workflows"],
    queryFn: async () => {
      const { data, error } = await supabase.from("workflows").select("*, workflow_actions(*)").order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
    enabled: !!tenant && !demo,
  });

  const workflows = demo ? DEMO_WORKFLOWS : dbWorkflows;

  const createMutation = useMutation({
    mutationFn: async (data: WorkflowFormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      if (data.actionType === "call_webhook") {
        const urlErr = webhookUrlError(data.webhookUrl || "");
        if (urlErr) throw new Error(urlErr);
      }
      const wf = await insertMutation<{ id: string }>("workflows", {
        tenant_id: tenant.id, name: data.name, description: data.description || null,
        trigger_type: data.triggerType as any, trigger_config: {}, created_by: user.id,
      }, { select: "id", single: true, tenantId: tenant.id, userId: user.id });
      const actionConfig: Record<string, string> = {};
      if (data.actionType === "call_webhook" && data.webhookUrl) {
        actionConfig.url = data.webhookUrl;
      }
      await insertMutation("workflow_actions", {
        workflow_id: wf.id, action_type: data.actionType as any, action_config: actionConfig, action_order: 0,
      }, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["workflows"] }); setIsOpen(false); reset(); toast.success("Workflow created"); },
    onError: (e) => toast.error(e.message),
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) => {
      await updateMut("workflows", id, { is_active: isActive });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["workflows"] }); toast.success("Workflow updated"); },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await migrateMutation("workflows", "delete", {}, { id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["workflows"] }); toast.success("Workflow deleted"); },
  });

  if (!demo && isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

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
          { label: "Executions", value: "—" },
        ].map((kpi) => (
          <Card key={kpi.label}><CardContent className="pt-6"><p className="text-sm text-muted-foreground">{kpi.label}</p><p className="text-2xl font-bold mt-1">{kpi.value}</p></CardContent></Card>
        ))}
      </div>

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
            const wfActions = (wf as any).workflow_actions || [];
            const action = actions.find((a) => a.value === wfActions[0]?.action_type);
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
                  <div className="flex items-center gap-2 text-xs mb-3">
                    <Badge variant="outline" className="bg-info/10 text-info">{trigger?.label || wf.trigger_type}</Badge>
                    <ArrowRight className="h-3 w-3 text-muted-foreground" />
                    <Badge variant="outline" className="bg-success/10 text-success">{action?.label || "Action"}</Badge>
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
