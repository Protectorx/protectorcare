import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Plus, ArrowDown, X, Save, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { WORKFLOW_TRIGGERS, WORKFLOW_ACTIONS, validateWorkflowActions, type WorkflowActionInput } from "@/lib/workflow-catalog";

interface WorkflowStep {
  id: string;
  type: "trigger" | "action";
  config: Record<string, string>;
}

// Only triggers the database emits and actions the engine executes (see workflow-catalog.ts).
// Conditions and a "loop protection" switch used to be offered here but were never saved or
// evaluated, so they are gone; recursion is always capped by execute-workflow itself.
const TRIGGERS = WORKFLOW_TRIGGERS;
const ACTIONS = WORKFLOW_ACTIONS;

export function WorkflowVisualEditor({ onClose }: { onClose: () => void }) {
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [steps, setSteps] = useState<WorkflowStep[]>([
    { id: "trigger-1", type: "trigger", config: { value: "" } },
    { id: "action-1", type: "action", config: { value: "" } },
  ]);

  const addStep = (afterIndex: number) => {
    const newStep: WorkflowStep = { id: `action-${Date.now()}`, type: "action", config: { value: "" } };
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
      if (actionSteps.some((a) => !a.config.value)) throw new Error("Choose an action for every step, or remove the empty one");
      const actions: WorkflowActionInput[] = actionSteps.map((step) => ({
        type: step.config.value as WorkflowActionInput["type"],
        config: step.config.value === "call_webhook" ? { url: (step.config.webhook_url ?? "").trim() }
          : step.config.value === "send_email" ? { to: (step.config.email_to ?? "").trim() } : {},
      }));
      const invalid = validateWorkflowActions(actions);
      if (invalid) throw new Error(invalid);

      // Workflow + actions in one database transaction (public.save_workflow): a rejected action
      // can no longer leave a half-written workflow behind marked Active.
      const { error } = await dbRpc<string>("save_workflow", {
        p_name: name.trim(),
        p_description: `Visual workflow: ${steps.map((s) => s.config.value).filter(Boolean).join(" → ")}`,
        p_trigger_type: trigger.config.value,
        p_actions: actions,
        p_is_active: true,
      });
      if (error) throw new Error(error.message);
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
      <Input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Workflow name..."
        className="text-lg font-semibold h-10 max-w-sm"
      />

      {/* Visual pipeline */}
      <div className="flex flex-col items-center gap-0">
        {steps.map((step, i) => (
          <div key={step.id} className="w-full max-w-md">
            {i > 0 && (
              <div className="flex flex-col items-center py-1">
                <ArrowDown className="h-5 w-5 text-muted-foreground" />
              </div>
            )}

            <Card className={`border-2 ${step.type === "trigger" ? "border-info/40 bg-info/5" : "border-success/40 bg-success/5"}`}>
              <CardContent className="p-3">
                <div className="flex items-center justify-between mb-2">
                  <Badge variant="outline" className={`text-[10px] ${step.type === "trigger" ? "bg-info/10 text-info" : "bg-success/10 text-success"}`}>
                    {step.type === "trigger" ? "When" : "Then"}
                  </Badge>
                  {step.type !== "trigger" && steps.length > 2 && (
                    <Button variant="ghost" size="icon" className="h-6 w-6" aria-label="Remove action" onClick={() => removeStep(step.id)}>
                      <X className="h-3 w-3" />
                    </Button>
                  )}
                </div>

                {step.type === "trigger" && (
                  <div className="space-y-1">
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
                    {step.config.value && (
                      <p className="text-xs text-muted-foreground">{TRIGGERS.find((t) => t.value === step.config.value)?.description}</p>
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
                      <Input className="h-8 text-sm" type="email" placeholder="Recipient email" value={step.config.email_to || ""} onChange={(e) => updateStepConfig(step.id, "email_to", e.target.value)} />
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
          <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => addStep(steps.length - 1)} disabled={steps.length > 10}>
            <Plus className="h-3 w-3 mr-1" /> Add Action
          </Button>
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
