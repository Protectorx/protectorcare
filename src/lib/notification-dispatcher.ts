import { supabase } from "@/integrations/supabase/client";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";

// Map a notification entity type to a REAL route. There are no item-detail
// routes, so `/${entityType}/${entityId}` (e.g. /shift/uuid) 404s — link to the
// relevant list page instead. Unknown types get no link rather than a dead one.
const ENTITY_ROUTE: Record<string, string> = {
  shift: "/planning", roster: "/planning", client_shift: "/client-management",
  client: "/client-management", participant: "/client-management",
  care_plan: "/client-management", claim: "/client-management", ndis_claim: "/client-management",
  invoice: "/finance", payment: "/finance", finance: "/finance",
  payroll: "/payroll", super_batch: "/payroll",
  incident: "/manager-dashboard",
  compliance: "/compliance-docs", document: "/documents",
  timesheet: "/timesheets", leave: "/time-off", expense: "/expenses",
  // Childcare workspace is not open yet ("coming soon"), so its notifications land on the dashboard.
  appointment: "/appointments", enrolment: "/dashboard", booking: "/dashboard",
  employee: "/hr",
};

export type NotificationEvent =
  | "shift_completed"
  | "incident_logged"
  | "sla_breach"
  | "missing_documentation"
  | "sync_failed"
  | "invoice_overdue"
  | "invoice_rejected"
  | "invoice_disputed";

interface DispatchContext {
  entityType: string;
  entityId?: string;
  title: string;
  message: string;
  recipientUserId?: string;
  recipientEmail?: string;
  recipientPhone?: string;
}

/**
 * Central notification dispatcher — queries notification_rules and
 * routes to in-app, email, and SMS channels accordingly.
 * Additive: does not modify any existing notification logic.
 */
export async function dispatchNotification(
  event: NotificationEvent,
  tenantId: string,
  context: DispatchContext
) {
  try {
    // 1. Check notification rules for this event
    const { data: rules } = await dbUntyped
      .from("notification_rules")
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("event_type", event)
      .eq("is_active", true);

    // Default: always send in-app notification
    const channels = new Set<string>(["in_app"]);
    if (rules && rules.length > 0) {
      rules.forEach((rule: any) => channels.add(rule.channel));
    }

    const promises: Promise<any>[] = [];

    // 2. In-app notification (always)
    if (channels.has("in_app")) {
      const link = context.entityType ? (ENTITY_ROUTE[context.entityType] ?? null) : null;
      if (context.recipientUserId) {
        promises.push(
          dbUntyped.from("notifications").insert({
            tenant_id: tenantId,
            user_id: context.recipientUserId,
            title: context.title,
            message: context.message,
            type: event,
            // Deep link → a real list route for the entity type (item-detail routes
            // don't exist). Unknown types get no link instead of a 404.
            link,
          }).then(() => {})
        );
      } else {
        // A NULL-user notification is unreadable by EVERYONE — the RLS policy is
        // user_id = auth.uid(), and NULL never equals anything. Both original call sites
        // omitted the recipient, so every row this branch used to write was an invisible
        // orphan. Route recipient-less notifications to the tenant's managers instead.
        promises.push(
          dbRpc("notify_tenant_managers", {
            _title: context.title,
            _message: context.message,
            _type: "warning",
            _link: link ?? "/manager-dashboard",
          }).then(() => {})
        );
      }
    }

    // 3. Email channel
    if (channels.has("email") && context.recipientEmail) {
      promises.push(
        supabase.functions.invoke("send-transactional-email", {
          body: {
            templateName: "invoice-notification",
            recipientEmail: context.recipientEmail,
            idempotencyKey: `${event}-${context.entityId || Date.now()}`,
            templateData: {
              title: context.title,
              message: context.message,
            },
          },
        })
      );
    }

    // 4. SMS channel
    if (channels.has("sms") && context.recipientPhone) {
      promises.push(
        supabase.functions.invoke("send-sms", {
          body: {
            to: context.recipientPhone,
            message: `${context.title}: ${context.message}`,
          },
        })
      );
    }

    await Promise.allSettled(promises);
  } catch (error) {
    console.error("[NotificationDispatcher] Failed to dispatch:", event, error);
  }
}

/**
 * Convenience: dispatch a notification for a specific user by looking up their profile.
 */
export async function notifyManager(
  tenantId: string,
  event: NotificationEvent,
  context: Omit<DispatchContext, "recipientUserId">
) {
  // Find managers in the tenant
  const { data: managers } = await dbUntyped
    .from("user_roles")
    .select("user_id")
    .eq("role", "manager");

  if (!managers || managers.length === 0) return;

  // Get manager profiles within this tenant
  const managerIds = managers.map((m: any) => m.user_id);
  const { data: profiles } = await supabase
    .from("profiles")
    .select("id, full_name")
    .in("id", managerIds)
    .eq("tenant_id", tenantId);

  if (!profiles || profiles.length === 0) return;

  // Notify all managers
  await Promise.allSettled(
    profiles.map((profile) =>
      dispatchNotification(event, tenantId, {
        ...context,
        recipientUserId: profile.id,
      })
    )
  );
}
