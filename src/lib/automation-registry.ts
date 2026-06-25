import { logAutomation } from "@/lib/automation-logger";

/**
 * AUTOMATION REGISTRY
 * 
 * Central registry mapping system events to automation handlers.
 * Every automation defines: trigger_event, module_source, module_target, handler.
 * 
 * The runAutomations() engine matches events → executes all relevant handlers →
 * logs execution → ensures no duplication via idempotent handlers.
 */

export interface AutomationEntry {
  /** Unique key for this automation chain */
  key: string;
  /** The event name that triggers this automation */
  trigger_event: string;
  /** Source module that emits the event */
  module_source: string;
  /** Target module that receives the action */
  module_target: string;
  /** Human-readable description */
  description: string;
  /** The handler function — receives tenantId, userId, and the event payload */
  handler: (tenantId: string, userId: string, payload: Record<string, unknown>) => Promise<void> | void;
}

const registry: AutomationEntry[] = [];
const executionLog = new Map<string, number>(); // idempotency: key → timestamp

/**
 * Register an automation in the central registry.
 */
export function registerAutomation(entry: AutomationEntry) {
  // Prevent duplicate registrations
  if (registry.some(e => e.key === entry.key)) return;
  registry.push(entry);
}

/**
 * Get all registered automations (for UI display / debugging).
 */
export function getAutomationRegistry(): ReadonlyArray<AutomationEntry> {
  return registry;
}

/**
 * Get automations matching a specific event.
 */
export function getAutomationsForEvent(eventName: string): AutomationEntry[] {
  return registry.filter(e => e.trigger_event === eventName);
}

/**
 * GLOBAL AUTOMATION ENGINE
 * 
 * Detects event type → matches automations → executes ALL relevant handlers →
 * ensures no duplication → logs execution.
 */
export async function runAutomations(
  eventName: string,
  tenantId: string,
  userId: string,
  payload: Record<string, unknown>
): Promise<{ executed: string[]; skipped: string[]; errors: string[] }> {
  const matching = getAutomationsForEvent(eventName);
  const executed: string[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];

  if (matching.length === 0) return { executed, skipped, errors };

  for (const automation of matching) {
    // Idempotency: skip if this exact automation+entity ran in the last 60 seconds
    const entityId = (payload.id || payload.entity_id || payload.shift_id || "") as string;
    const dedupeKey = `${automation.key}:${entityId}`;
    const lastRun = executionLog.get(dedupeKey);
    const now = Date.now();

    if (lastRun && now - lastRun < 60_000) {
      skipped.push(automation.key);
      continue;
    }

    try {
      executionLog.set(dedupeKey, now);
      await automation.handler(tenantId, userId, payload);
      executed.push(automation.key);

      // Log success (fire-and-forget)
      logAutomation(tenantId, automation.key, "success", {
        event: eventName,
        entity_id: entityId,
      }).catch(() => {});
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${automation.key}: ${msg}`);
      console.error(`[AutomationEngine] ${automation.key} failed:`, err);

      // Log failure (fire-and-forget)
      logAutomation(tenantId, automation.key, "failed", {
        event: eventName,
        entity_id: entityId,
      }, undefined, msg).catch(() => {});
    }
  }

  // Prune old entries from execution log (keep last 5 min)
  if (executionLog.size > 500) {
    const now = Date.now();
    const cutoff = now - 300_000;
    for (const [key, ts] of executionLog) {
      if (ts < cutoff) executionLog.delete(key);
    }
  }

  if (executed.length > 0) {
    console.log(`[AutomationEngine] Event "${eventName}": executed ${executed.length} automations`, executed);
  }

  return { executed, skipped, errors };
}
