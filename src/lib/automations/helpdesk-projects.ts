import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { dbUntyped } from "@/integrations/supabase/db";

/**
 * Helpdesk → Projects: When a ticket is escalated (high/urgent priority),
 * auto-create a task in the Projects module for follow-up.
 */
export async function onTicketEscalated(
  tenantId: string,
  userId: string,
  ticket: { id: string; subject: string; description?: string | null; priority: string; partner_id?: string | null }
) {
  try {
    // Only escalate high/urgent tickets
    if (!["high", "urgent"].includes(ticket.priority)) return;

    // Check if task already exists for this ticket
    const { data: existing } = await (dbUntyped
      .from("tasks"))
      .select("id")
      .eq("tenant_id", tenantId)
      .ilike("title", `%Ticket: ${ticket.subject}%`)
      .limit(1);

    if (existing && existing.length > 0) return;

    const { data: task, error } = await supabase
      .from("tasks")
      .insert({
        tenant_id: tenantId,
        title: `Ticket: ${ticket.subject}`,
        description: `Auto-escalated from Helpdesk (${ticket.priority} priority).\n\n${ticket.description || ""}`,
        status: "todo",
        priority: ticket.priority === "urgent" ? "critical" : "high",
        created_by: userId,
      } as any)
      .select("id, title")
      .single();

    if (error) {
      console.error("Failed to auto-create task from ticket:", error);
      return;
    }

    logAuditAction(tenantId, userId, "created", "task", task.id, null, {
      source: "helpdesk_escalation_automation",
      ticket_id: ticket.id,
    });

    triggerWorkflow("task_created", tenantId, {
      id: task.id,
      title: task.title,
      ticket_id: ticket.id,
      priority: ticket.priority,
    }, userId);

    toast.success(`Task auto-created from ${ticket.priority} ticket`, {
      action: { label: "View", onClick: () => (window.location.href = "/projects") },
    });
  } catch (err) {
    console.error("Helpdesk→Projects automation failed:", err);
  }
}
