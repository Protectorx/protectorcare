import { supabase } from "@/integrations/supabase/client";
import { getUserContext } from "@/lib/user-context";
import { dbUntyped } from "@/integrations/supabase/db";

type RiskLevel = "low" | "medium" | "high" | "critical";

interface SecurityLogEntry {
  action: string;
  risk_level: RiskLevel;
  reason: string;
  metadata?: Record<string, unknown>;
}

// In-memory rate tracking per action
const actionCounts: Record<string, { count: number; windowStart: number }> = {};
const RATE_WINDOW_MS = 60_000; // 1 minute
const RATE_LIMIT = 60; // max actions per window

/**
 * Log a security event.
 */
export async function logSecurityEvent(entry: SecurityLogEntry) {
  try {
    const ctx = await getUserContext();
    if (!ctx) return;

    await dbUntyped.from("security_logs").insert({
      tenant_id: ctx.tenantId,
      user_id: ctx.userId,
      action: entry.action,
      risk_level: entry.risk_level,
      reason: entry.reason,
      metadata: entry.metadata || {},
    });
  } catch (err) {
    console.error("[SecurityMonitor] logSecurityEvent failed:", err);
  }
}

/**
 * Validate an action before execution. Returns true if allowed.
 */
export async function validateAction(
  userId: string,
  action: string,
  _payload?: Record<string, unknown>
): Promise<boolean> {
  // Rate limiting check
  const key = `${userId}:${action}`;
  const now = Date.now();
  if (!actionCounts[key] || now - actionCounts[key].windowStart > RATE_WINDOW_MS) {
    actionCounts[key] = { count: 0, windowStart: now };
  }
  actionCounts[key].count++;

  if (actionCounts[key].count > RATE_LIMIT) {
    logSecurityEvent({
      action,
      risk_level: "high",
      reason: `Rate limit exceeded: ${actionCounts[key].count} actions in ${RATE_WINDOW_MS}ms`,
      metadata: { user_id: userId, count: actionCounts[key].count },
    });
    return false;
  }

  // Anomaly: unusual burst (>30 actions in a minute)
  if (actionCounts[key].count > 30) {
    logSecurityEvent({
      action,
      risk_level: "medium",
      reason: "Unusual activity burst detected",
      metadata: { user_id: userId, count: actionCounts[key].count },
    });
  }

  return true;
}

/**
 * Detect anomalies for a user by checking recent security logs.
 */
export async function detectAnomaly(userId: string): Promise<{
  riskScore: number;
  recentAlerts: number;
}> {
  try {
    const ctx = await getUserContext();
    if (!ctx) return { riskScore: 0, recentAlerts: 0 };

    const oneDayAgo = new Date(Date.now() - 86_400_000).toISOString();
    const { data: logs, error } = await supabase
      .from("security_logs")
      .select("risk_level")
      .eq("tenant_id", ctx.tenantId)
      .eq("user_id", userId)
      .gte("created_at", oneDayAgo);

    if (error || !logs) return { riskScore: 0, recentAlerts: 0 };

    const riskWeights: Record<string, number> = { low: 1, medium: 5, high: 15, critical: 50 };
    const riskScore = (logs as any[]).reduce(
      (sum, l) => sum + (riskWeights[l.risk_level] || 0),
      0
    );

    return { riskScore, recentAlerts: logs.length };
  } catch {
    return { riskScore: 0, recentAlerts: 0 };
  }
}
