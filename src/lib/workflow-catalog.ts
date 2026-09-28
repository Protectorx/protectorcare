import type { Database } from "@/integrations/supabase/types";
import { webhookUrlError } from "@/lib/webhook-url";

type WorkflowTrigger = Database["public"]["Enums"]["workflow_trigger"];
type WorkflowActionType = Database["public"]["Enums"]["workflow_action_type"];

/**
 * The only triggers a workflow can be saved on. Each is emitted by the DATABASE (trigger
 * public.tg_workflow_event on tasks / invoices / crm_deals / sales_orders / employees, plus the
 * overdue-invoice sweep in public.dispatch_workflow_events), so a workflow fires however the record
 * was created — browser, billing cron, import or another edge function. Must match
 * public.workflow_supported_triggers().
 */
export const WORKFLOW_TRIGGERS: { value: WorkflowTrigger; label: string; module: string; description: string }[] = [
  { value: "deal_created", label: "Deal Created", module: "CRM", description: "A new deal is added to the CRM" },
  { value: "deal_stage_changed", label: "Deal Stage Changed", module: "CRM", description: "A deal moves to a different stage" },
  { value: "invoice_created", label: "Invoice Created", module: "Finance", description: "Any invoice is created, including by automatic shift billing" },
  { value: "invoice_overdue", label: "Invoice Overdue", module: "Finance", description: "A sent invoice passes its due date unpaid" },
  { value: "order_created", label: "Order Created", module: "Sales", description: "A new sales order is placed" },
  { value: "task_created", label: "Task Created", module: "Projects", description: "A new task is added" },
  { value: "task_completed", label: "Task Completed", module: "Projects", description: "A task is marked done" },
  { value: "employee_added", label: "Employee Added", module: "HR", description: "A new employee record is created" },
];

/**
 * The only actions the engine (supabase/functions/execute-workflow) executes. update_field and
 * assign_user exist in the enum but were never implemented, so they are not offered.
 * Must match public.workflow_supported_actions().
 */
export const WORKFLOW_ACTIONS: { value: WorkflowActionType; label: string; description: string }[] = [
  { value: "send_notification", label: "Send Notification", description: "In-app notification to the record's assignee/creator (or the workflow's author)" },
  { value: "create_task", label: "Create Task", description: "Create a follow-up task" },
  { value: "send_email", label: "Send Email", description: "Email a fixed address through the platform email queue" },
  { value: "call_webhook", label: "Call Webhook", description: "POST the event to an external https:// URL" },
];

export interface WorkflowActionInput {
  type: WorkflowActionType;
  config: { url?: string; to?: string };
}

export function triggerLabel(value: string): string {
  return WORKFLOW_TRIGGERS.find((t) => t.value === value)?.label ?? value.replace(/_/g, " ");
}

export function actionLabel(value: string): string {
  return WORKFLOW_ACTIONS.find((a) => a.value === value)?.label ?? `${value.replace(/_/g, " ")} (not supported)`;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Client-side mirror of save_workflow()'s validation, so errors show before the round trip. */
export function validateWorkflowActions(actions: WorkflowActionInput[]): string | null {
  if (actions.length === 0) return "Add at least one action";
  if (actions.length > 10) return "A workflow can have at most 10 actions";
  for (const a of actions) {
    if (!WORKFLOW_ACTIONS.some((x) => x.value === a.type)) return `Unsupported action: ${a.type}`;
    if (a.type === "call_webhook") {
      if (!/^https:\/\/[^\s/@]+/i.test(a.config.url ?? "")) return "Webhook URL must be an https:// address";
      // Same SSRF rules the engine enforces (_shared/url-safety.ts), so an unsafe URL is refused
      // when it is entered rather than failing on every run.
      const urlErr = webhookUrlError(a.config.url ?? "");
      if (urlErr) return urlErr;
    }
    if (a.type === "send_email" && !EMAIL_RE.test((a.config.to ?? "").trim())) return "Send Email needs a valid recipient address";
  }
  return null;
}
