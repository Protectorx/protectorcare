import { supabase } from "@/integrations/supabase/client";
import { getUserContext } from "@/lib/user-context";
import { dbUntyped } from "@/integrations/supabase/db";

interface SessionEntry {
  module: string;
  action: string;
  entity_type?: string;
  entity_id?: string;
  data?: Record<string, unknown>;
}

const queue: SessionEntry[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const BATCH_SIZE = 10;
const FLUSH_INTERVAL = 2000;

async function flush() {
  if (queue.length === 0) return;
  const batch = queue.splice(0, BATCH_SIZE);

  try {
    const ctx = await getUserContext();
    if (!ctx) return;
    await insertBatch(batch, ctx.userId, ctx.tenantId);
  } catch (err) {
    console.error("[SessionLogger] flush failed:", err);
  }
}

async function insertBatch(batch: SessionEntry[], userId: string, tenantId: string) {
  const rows = batch.map((e) => ({
    user_id: userId,
    tenant_id: tenantId,
    module: e.module,
    action: e.action,
    entity_type: e.entity_type || null,
    entity_id: e.entity_id || null,
    data: e.data || {},
  }));

  const { error } = await dbUntyped.from("module_sessions").insert(rows);
  if (error) console.error("[SessionLogger] insert error:", error.message);
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flush();
  }, FLUSH_INTERVAL);
}

/**
 * Log a session entry. Fire-and-forget with batching.
 */
export function logSession(
  module: string,
  action: string,
  entityType?: string,
  entityId?: string,
  data?: Record<string, unknown>
) {
  queue.push({ module, action, entity_type: entityType, entity_id: entityId, data });
  if (queue.length >= BATCH_SIZE) {
    flush();
  } else {
    scheduleFlush();
  }
}

// Flush on page unload using sendBeacon for reliability
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => flush());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
}
