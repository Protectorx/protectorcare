import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Plus, ArrowDown, X, Zap, Filter, Play, Save, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { webhookUrlError } from "@/lib/webhook-url";

interface WorkflowStep {
  id: string;
  type: "trigger" | "condition" | "action";
  config: Record<string, string>;
}

// These are the trigger_type values actually emitted to the workflow engine
// (via triggerWorkflow / the event bus). Only list triggers that really fire —
// the previous list advertised events like deal_won / invoice_overdue / low_stock
// that are never emitted, so tenants built workflows that silently never ran.
const TRIGGERS = [
  // Care
  { value: "care_plan_created", label: "Care Plan Created", module: "Care" },
  { value: "care_plan_pending_review", label: "Care Plan Pending Review", module: "Care" },
  { value: "shift_roster_created", label: "Shift Rostered", module: "Care" },
  { value: "shift_completed_notify", label: "Shift Completed", module: "Care" },
  { value: "service_record_created", label: "Service Record Created", module: "Care" },
  { value: "sla_breach", label: "SLA Breach", module: "Care" },
  // CRM & Sales
  { value: "contact_created", label: "Contact Created", module: "CRM" },
  { value: "deal_created", label: "Deal Created", module: "CRM" },
  { value: "lead_captured", label: "Lead Captured", module: "CRM" },
  { value: "order_created", label: "Order Created", module: "Sales" },
  { value: "sales_order_created", label: "Sales Order Created", module: "Sales" },
  // Finance
  { value: "invoice_created", label: "Invoice Created", module: "Finance" },
  { value: "expense_created", label: "Expense Created", module: "Finance" },
  { value: "budget_warning", label: "Budget Warning", module: "Finance" },
  { value: "purchase_order_created", label: "Purchase Order Created", module: "Purchase" },
  // HR & Payroll
  { value: "employee_added", label: "Employee Added", module: "HR" },
  { value: "applicant_created", label: "Applicant Created", module: "HR" },
  { value: "leave_approved", label: "Leave Approved", module: "HR" },
  { value: "appraisal_completed", label: "Appraisal Completed", module: "HR" },
  { value: "training_completed", label: "Training Completed", module: "HR" },
  { value: "payroll_run_created", label: "Payroll Run Created", module: "Payroll" },
  { value: "payroll_approved", label: "Payroll Approved", module: "Payroll" },
  // Projects & Ops
  { value: "task_created", label: "Task Created", module: "Projects" },
  { value: "task_completed", label: "Task Completed", module: "Projects" },
  { value: "maintenance_request_created", label: "Maintenance Requested", module: "Maintenance" },
  { value: "maintenance_completed", label: "Maintenance Completed", module: "Maintenance" },
  // Inventory & Marketing
  { value: "stock_moved", label: "Stock Moved", module: "Inventory" },
  { value: "campaign_engagement", label: "Campaign Engagement", module: "Marketing" },
  { value: "survey_response_received", label: "Survey Response", module: "Marketing" },
];

const CONDITIONS = [
  { value: "field_equals", label: "Field Equals" },
  { value: "field_greater", label: "Field Greater Than" },
  { value: "field_contains", label: "Field Contains" },
  { value: "field_not_empty", label: "Field Not Empty" },
  { value: "assigned_to_me", label: "Assigned to Me" },
];

const ACTIONS = [
  { value: "send_notification", label: "Send Notification" },
  { value: "send_email", label: "Send Email" },
  { value: "send_sms", label: "Send SMS" },
  { value: "create_task", label: "Create Task" },
  { value: "create_project", label: "Create Project" },
  { value: "update_field", label: "Update Field" },
  { value: "assign_user", label: "Assign User" },
  { value: "call_webhook", label: "Call Webhook" },
  { value: "create_invoice", label: "Create Invoice" },
  { value: "log_activity", label: "Log Activity" },
];

export function WorkflowVisualEditor({ onClose }: { onClose: () => void }) {
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [steps, setSteps] = useState<WorkflowStep[]>([
    { id: "trigger-1", type: "trigger", config: { value: "" } },
    { id: "action-1", type: "action", config: { value: "" } },
  ]);
  const [loopProtection, setLoopProtection] = useState(true);

  const addStep = (type: "condition" | "action", afterIndex: number) => {
    const newStep: WorkflowStep = {
      id: `${type}-${Date.now()}`,
      type,
      config: { value: "" },
    };
    const newSteps = [...steps];
    newSteps.splice(afterIndex + 1, 0, newStep);
    setSteps(newSteps);
  };

  const removeStep = (id: string) => {
    if (steps.length <= 2) return;
    setSteps(steps.filter((s) => s.id !== id));
  };

  const updateStepConfig = (id: string, key: string, value: string) => {
    setSteps(steps.map((s) => s.id === id ? { ...s, config: { ...s.config, [key]: value } } : s));
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!tenant || !user || !name.trim()) throw new Error("Name is required");
      const trigger = steps.find((s) => s.type === "trigger");
      if (!trigger?.config.value) throw new Error("Select a trigger");

      const actionSteps = steps.filter((s) => s.type === "action");
      if (!actionSteps.some((a) => a.config.value)) throw new Error("Add at least one action");
      for (const a of actionSteps) {
        if (a.config.value !== "call_webhook") continue;
        const urlErr = webhookUrlError(a.config.webhook_url || "");
        if (urlErr) throw new Error(urlErr);
      }

      // Create workflow
      const wf = await insertMutation("workflows", {
        tenant_id: tenant.id,
        name: name.trim(),
        description: `Visual workflow: ${steps.map(s => s.config.value).filter(Boolean).join(" → ")}`,
        trigger_type: trigger.config.value,
        trigger_config: {},
        created_by: user.id,
      }, { select: "id", single: true }) as any;

      // Create actions
      for (let i = 0; i < actionSteps.length; i++) {
        const step = actionSteps[i];
        if (!step.config.value) continue;
        const actionConfig: Record<string, string> = {};
        if (step.config.webhook_url) actionConfig.url = step.config.webhook_url;
        if (step.config.email_to) actionConfig.to = step.config.email_to;
        if (step.config.field_name) actionConfig.field = step.config.field_name;
        if (step.config.field_value) actionConfig.value = step.config.field_value;

        await insertMutation("workflow_actions", {
          workflow_id: wf.id,
          action_type: step.config.value as any,
          action_config: actionConfig,
          action_order: i,
        });
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["workflows"] });
      toast.success("Workflow created successfully");
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Workflow name..."
          className="text-lg font-semibold h-10 max-w-sm"
        />
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Switch checked={loopProtection} onCheckedChange={setLoopProtection} />
          <span className="text-xs">Loop protection</span>
        </div>
      </div>

      {/* Visual pipeline */}
      <div className="flex flex-col items-center gap-0">
        {steps.map((step, i) => (
          <div key={step.id} className="w-full max-w-md">
            {i > 0 && (
              <div className="flex flex-col items-center py-1">
                <ArrowDown className="h-5 w-5 text-muted-foreground" />
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 text-[10px] px-2"
                    onClick={() => addStep("condition", i - 1)}
                  >
                    <Filter className="h-3 w-3 mr-0.5" /> + Condition
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 text-[10px] px-2"
                    onClick={() => addStep("action", i - 1)}
                  >
                    <Zap className="h-3 w-3 mr-0.5" /> + Action
                  </Button>
                </div>
              </div>
            )}

            <Card className={`border-2 ${
              step.type === "trigger" ? "border-info/40 bg-info/5" :
              step.type === "condition" ? "border-warning/40 bg-warning/5" :
              "border-success/40 bg-success/5"
            }`}>
              <CardContent className="p-3">
                <div className="flex items-center justify-between mb-2">
                  <Badge variant="outline" className={`text-[10px] ${
                    step.type === "trigger" ? "bg-info/10 text-info" :
                    step.type === "condition" ? "bg-warning/10 text-warning-emphasis" :
                    "bg-success/10 text-success"
                  }`}>
                    {step.type === "trigger" ? "⚡ When" : step.type === "condition" ? "🔍 If" : "✅ Then"}
                  </Badge>
                  {step.type !== "trigger" && steps.length > 2 && (
                    <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => removeStep(step.id)}>
                      <X className="h-3 w-3" />
                    </Button>
                  )}
                </div>

                {step.type === "trigger" && (
                  <Select value={step.config.value} onValueChange={(v) => updateStepConfig(step.id, "value", v)}>
                    <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Select trigger event" /></SelectTrigger>
                    <SelectContent>
                      {TRIGGERS.map((t) => (
                        <SelectItem key={t.value} value={t.value}>
                          <span className="flex items-center gap-2">
                            <Badge variant="outline" className="text-[9px] h-4">{t.module}</Badge>
                            {t.label}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}

                {step.type === "condition" && (
                  <div className="space-y-2">
                    <Select value={step.config.value} onValueChange={(v) => updateStepConfig(step.id, "value", v)}>
                      <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Select condition" /></SelectTrigger>
                      <SelectContent>
                        {CONDITIONS.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    {step.config.value && step.config.value !== "assigned_to_me" && (
                      <div className="grid grid-cols-2 gap-2">
                        <Input className="h-8 text-sm" placeholder="Field name" value={step.config.field_name || ""} onChange={(e) => updateStepConfig(step.id, "field_name", e.target.value)} />
                        <Input className="h-8 text-sm" placeholder="Value" value={step.config.field_value || ""} onChange={(e) => updateStepConfig(step.id, "field_value", e.target.value)} />
                      </div>
                    )}
                  </div>
                )}

                {step.type === "action" && (
                  <div className="space-y-2">
                    <Select value={step.config.value} onValueChange={(v) => updateStepConfig(step.id, "value", v)}>
                      <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Select action" /></SelectTrigger>
                      <SelectContent>
                        {ACTIONS.map((a) => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    {step.config.value === "call_webhook" && (
                      <Input className="h-8 text-sm" placeholder="https://..." value={step.config.webhook_url || ""} onChange={(e) => updateStepConfig(step.id, "webhook_url", e.target.value)} />
                    )}
                    {step.config.value === "send_email" && (
                      <Input className="h-8 text-sm" placeholder="Recipient email" value={step.config.email_to || ""} onChange={(e) => updateStepConfig(step.id, "email_to", e.target.value)} />
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        ))}

        {/* Add more steps */}
        <div className="flex flex-col items-center py-2">
          <ArrowDown className="h-5 w-5 text-muted-foreground mb-1" />
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => addStep("action", steps.length - 1)}>
              <Plus className="h-3 w-3 mr-1" /> Add Action
            </Button>
            <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => addStep("condition", steps.length - 1)}>
              <Filter className="h-3 w-3 mr-1" /> Add Condition
            </Button>
          </div>
        </div>
      </div>

      {/* Save */}
      <div className="flex justify-end gap-2 pt-4 border-t">
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending || !name.trim()}>
          {saveMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Save className="h-4 w-4 mr-1" />}
          Save Workflow
        </Button>
      </div>
    </div>
  );
}
