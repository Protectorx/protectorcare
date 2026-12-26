import { supabase } from "@/integrations/supabase/client";
import { Constants } from "@/integrations/supabase/types";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { getUserContext } from "@/lib/user-context";
import { runAutomations } from "@/lib/automation-registry";
import { captureError, captureMessage } from "@/lib/error-logger";

// Bootstrap: import registrations so all automations are wired on load
import "@/lib/automation-registrations";
import { dbUntyped } from "@/integrations/supabase/db";
import { createBoundedPoller } from "@/lib/bounded-poll";

type EventHandler = (payload: Record<string, unknown>) => void | Promise<void>;

// Names the workflows engine can actually match. workflows.trigger_type is the
// workflow_trigger ENUM — querying it with any other string makes Postgres throw
// an invalid-enum-cast ERROR (22P02) on every call. Kept in sync automatically:
// regenerating types.ts refreshes Constants when the enum is widened.
const WORKFLOW_TRIGGERS = new Set<string>(Constants.public.Enums.workflow_trigger);

const handlers: Record<string, EventHandler[]> = {};

/** Register an in-memory handler for a specific event. */
export function onEvent(eventName: string, handler: EventHandler) {
  if (!handlers[eventName]) handlers[eventName] = [];
  handlers[eventName].push(handler);
  return () => {
    handlers[eventName] = handlers[eventName].filter((h) => h !== handler);
  };
}

/** Emit a system event, run local automations and trigger its workflow. */
export async function emitEvent(
  eventName: string,
  payload: Record<string, unknown>,
  sourceModule?: string
) {
  try {
    const ctx = await getUserContext();
    if (!ctx) return;

    const depth = (typeof payload._depth === "number" ? payload._depth : 0) as number;
    if (depth > 3) {
      console.warn(`[EventBus] Max depth (${depth}) exceeded for event ${eventName}, stopping`);
      return;
    }
    const enrichedPayload = { ...payload, _depth: depth + 1 };
    const traceId = (payload._execution_trace_id as string) || crypto.randomUUID();
    const tracedPayload = { ...enrichedPayload, _execution_trace_id: traceId };

    // Agent execution is handled SERVER-SIDE by the database trigger. Surface a
    // failed insert: without it, neither the server trigger nor workflow runs.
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

    const autoResult = await runAutomations(eventName, ctx.tenantId, ctx.userId, tracedPayload);
    if (autoResult.errors.length > 0) {
      captureMessage(`event-bus: ${autoResult.errors.length} automation(s) failed for ${eventName}`, "error", {
        component: "event-bus", tenantId: ctx.tenantId, metadata: { eventName, errors: autoResult.errors },
      });
    }

    for (const handler of handlers[eventName] || []) {
      try {
        await handler(tracedPayload);
      } catch (e) {
        captureError(e instanceof Error ? e : new Error(String(e)), {
          component: "event-bus", tenantId: ctx.tenantId, action: `handler:${eventName}`,
        });
      }
    }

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
 * Follow new system_events with bounded polling instead of a Realtime socket.
 * The overlapping cursor and bounded id set prevent duplicate callback delivery
 * without missing rows that share a timestamp. Each tenant gets one query at a
 * time; failures back off to two minutes and hidden/offline tabs do not poll.
 */
export function subscribeToEvents(
  tenantId: string,
  callback: (event: { event_name: string; payload: Record<string, unknown> }) => void
) {
  let cursor = new Date(Date.now() - 1_000).toISOString();
  const seen = new Set<string>();
  const poller = createBoundedPoller(async (signal) => {
    const { data, error } = await dbUntyped
      .from("system_events")
      .select("id,event_name,payload,created_at")
      .eq("tenant_id", tenantId)
      .gte("created_at", cursor)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(100);
    if (error) {
      captureMessage("event-bus: polling system_events failed", "error", {
        component: "event-bus", tenantId, metadata: { error: error.message },
      });
      throw new Error(error.message);
    }
    if (signal.cancelled) return;
    for (const row of data || []) {
      const id = String(row.id);
      if (seen.has(id)) continue;
      seen.add(id);
      cursor = row.created_at;
      callback({ event_name: row.event_name, payload: row.payload });
    }
    // Bound memory even for a long-lived tab. The one-second overlap is much
    // larger than the expected number of rows sharing a timestamp.
    if (seen.size > 1_000) {
      const keep = Array.from(seen).slice(-500);
      seen.clear();
      keep.forEach((id) => seen.add(id));
    }
  }, { intervalMs: 15_000, maxBackoffMs: 120_000 });
  return poller.stop;
}
