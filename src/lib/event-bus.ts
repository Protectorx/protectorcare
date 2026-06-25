import { supabase } from "@/integrations/supabase/client";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { getUserContext } from "@/lib/user-context";
import { runAutomations } from "@/lib/automation-registry";

// Bootstrap: import registrations so all automations are wired on load
import "@/lib/automation-registrations";
import { dbUntyped } from "@/integrations/supabase/db";

type EventHandler = (payload: Record<string, unknown>) => void | Promise<void>;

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

    // Persist event (triggers server-side agent execution via DB trigger)
    await dbUntyped.from("system_events").insert({
      tenant_id: ctx.tenantId,
      event_name: eventName,
      payload: tracedPayload,
      source_module: sourceModule || null,
      source_user_id: ctx.userId,
      execution_trace_id: traceId,
    });

    // ── RUN ALL REGISTERED AUTOMATIONS ──
    // This is the core of the event-driven operating system:
    // every emitted event automatically triggers all matching automations.
    await runAutomations(eventName, ctx.tenantId, ctx.userId, tracedPayload);

    // Fire in-memory UI handlers
    const eventHandlers = handlers[eventName] || [];
    for (const handler of eventHandlers) {
      try {
        await handler(tracedPayload);
      } catch (e) {
        console.error(`[EventBus] handler error for ${eventName}:`, e);
      }
    }

    // Trigger workflow engine
    triggerWorkflow(eventName, ctx.tenantId, tracedPayload, ctx.userId);
  } catch (err) {
    console.error("[EventBus] emitEvent failed:", err);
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
