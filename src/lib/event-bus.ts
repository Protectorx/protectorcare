import { supabase } from "@/integrations/supabase/client";
import { Constants } from "@/integrations/supabase/types";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { getUserContext } from "@/lib/user-context";
import { runAutomations } from "@/lib/automation-registry";
import { captureError, captureMessage } from "@/lib/error-logger";

// Bootstrap: import registrations so all automations are wired on load
import "@/lib/automation-registrations";
import { dbUntyped } from "@/integrations/supabase/db";

type EventHandler = (payload: Record<string, unknown>) => void | Promise<void>;

// Names the workflows engine can actually match. workflows.trigger_type is the
// workflow_trigger ENUM — querying it with any other string makes Postgres throw
// an invalid-enum-cast ERROR (22P02) on every call. Kept in sync automatically:
// regenerating types.ts refreshes Constants when the enum is widened.
const WORKFLOW_TRIGGERS = new Set<string>(Constants.public.Enums.workflow_trigger);

const handlers: Record<string, EventHandler[]> = {};

/**
 * Register an in-memory handler for a specific event.
 */
export function onEvent(eventName: string, handler: EventHandler) {
  if (!handlers[eventName]) handlers[eventName] = [];
  handlers[eventName].push(handler);
  return () => {
    handlers[eventName] = handlers[eventName].filter((h) => h !== handler);
  };
}

/**
 * Emit a system event — persists to system_events, triggers workflows,
 * and fires in-memory handlers.
 * 
 * Agent execution is handled SERVER-SIDE via a DB trigger on system_events
 * that invokes the agent-trigger edge function. No client-side agent wiring needed.
 */
export async function emitEvent(
  eventName: string,
  payload: Record<string, unknown>,
  sourceModule?: string
) {
  try {
    const ctx = await getUserContext();
    if (!ctx) return;

    // Depth guard: prevent infinite event chains
    const depth = (typeof payload._depth === "number" ? payload._depth : 0) as number;
    if (depth > 3) {
      console.warn(`[EventBus] Max depth (${depth}) exceeded for event ${eventName}, stopping`);
      return;
    }
    const enrichedPayload = { ...payload, _depth: depth + 1 };

    // Generate execution trace ID for this event chain
    const traceId = (payload._execution_trace_id as string) || crypto.randomUUID();
    const tracedPayload = { ...enrichedPayload, _execution_trace_id: traceId };

    // Persist event (triggers server-side agent execution via DB trigger).
    // This is the critical leg: if it fails, the server-side agent trigger never
    // fires. Surface it to Sentry rather than dropping it silently.
    const { error: insertErr } = await dbUntyped.from("system_events").insert({
      tenant_id: ctx.tenantId,
      event_name: eventName,
      payload: tracedPayload,
      source_module: sourceModule || null,
      source_user_id: ctx.userId,
      execution_trace_id: traceId,
    });
    if (insertErr) {
      captureMessage(`event-bus: system_events insert failed for ${eventName}`, "error", {
        component: "event-bus", tenantId: ctx.tenantId, metadata: { eventName, error: insertErr.message },
      });
    }

    // ── RUN ALL REGISTERED AUTOMATIONS ──
    // runAutomations never throws — it collects per-handler failures. Surface any
    // so a broken automation isn't invisible (previously the return was ignored).
    const autoResult = await runAutomations(eventName, ctx.tenantId, ctx.userId, tracedPayload);
    if (autoResult.errors.length > 0) {
      captureMessage(`event-bus: ${autoResult.errors.length} automation(s) failed for ${eventName}`, "error", {
        component: "event-bus", tenantId: ctx.tenantId, metadata: { eventName, errors: autoResult.errors },
      });
    }

    // Fire in-memory UI handlers
    const eventHandlers = handlers[eventName] || [];
    for (const handler of eventHandlers) {
      try {
        await handler(tracedPayload);
      } catch (e) {
        captureError(e instanceof Error ? e : new Error(String(e)), {
          component: "event-bus", tenantId: ctx.tenantId, action: `handler:${eventName}`,
        });
      }
    }

    // Trigger workflow engine. Await so a failure is captured, not lost — the
    // caller doesn't await emitEvent, so this doesn't block the UI.
    // Only for enum-valid trigger names: module.action telemetry (e.g.
    // "user.upserted") can never match a workflow row and would only generate
    // a Postgres enum-cast ERROR per call.
    if (WORKFLOW_TRIGGERS.has(eventName)) {
      await triggerWorkflow(eventName, ctx.tenantId, tracedPayload, ctx.userId);
    }
  } catch (err) {
    captureError(err instanceof Error ? err : new Error(String(err)), {
      component: "event-bus", action: `emitEvent:${eventName}`,
    });
  }
}

/**
 * Subscribe to realtime system_events for live processing.
 */
export function subscribeToEvents(
  tenantId: string,
  callback: (event: { event_name: string; payload: Record<string, unknown> }) => void
) {
  const channel = supabase
    .channel("system-events")
    .on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "system_events",
        filter: `tenant_id=eq.${tenantId}`,
      },
      (payload) => {
        const row = payload.new as any;
        callback({ event_name: row.event_name, payload: row.payload });
      }
    )
    .subscribe();

  return () => {
    supabase.removeChannel(channel);
  };
}
