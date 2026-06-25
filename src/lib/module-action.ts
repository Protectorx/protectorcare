import { logSession } from "@/lib/session-logger";
import { emitEvent } from "@/lib/event-bus";
import { validateAction } from "@/lib/security-monitor";
import { logAuditAction } from "@/lib/audit-log";
import { getUserContext } from "@/lib/user-context";

interface ActionContext {
  tenantId?: string | null;
  userId?: string | null;
  entityId?: string;
  entityData?: Record<string, unknown>;
}

/**
 * Unified wrapper for all module mutations.
 * Enforces: security check → execute → session logging → event emission → audit.
 */
export async function executeModuleAction<T>(
  module: string,
  action: string,
  entityType: string,
  fn: () => Promise<T>,
  ctx?: ActionContext
): Promise<T> {
  // Use shared cached context instead of multiple getUser() calls
  const userCtx = await getUserContext();
  const userId = ctx?.userId || userCtx?.userId || null;
  const tenantId = ctx?.tenantId || userCtx?.tenantId || null;

  // 1. Security validation
  if (userId) {
    const allowed = await validateAction(userId, `${module}.${action}`);
    if (!allowed) {
      throw new Error(`Action rate-limited: ${module}.${action}`);
    }
  }

  // 2. Execute the actual mutation
  const result = await fn();

  // 3. Post-execution: fire-and-forget logging
  const entityId = ctx?.entityId || (result as any)?.id;

  logSession(module, action, entityType, entityId, ctx?.entityData);

  emitEvent(`${module}.${action}`, {
    entity_type: entityType,
    entity_id: entityId,
    ...ctx?.entityData,
  }, module);

  if (tenantId && userId) {
    logAuditAction(tenantId, userId, action, entityType, entityId, null, ctx?.entityData);
  }

  return result;
}
