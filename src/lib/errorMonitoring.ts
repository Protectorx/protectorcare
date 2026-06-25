/**
 * Global frontend error monitoring.
 * Captures uncaught errors and unhandled promise rejections,
 * then inserts them into public.system_events with event_name='frontend_error'.
 *
 * No third-party SDK. RLS-safe: only inserts when an authenticated session
 * with a tenant_id is available. Includes dedup + rate limiting to avoid
 * flooding the table.
 */
import { supabase } from "@/integrations/supabase/client";

const MAX_PER_MINUTE = 10;
const DEDUP_WINDOW_MS = 60_000;

let initialized = false;
const recentSignatures = new Map<string, number>(); // signature -> timestamp
let windowStart = Date.now();
let windowCount = 0;

function makeSignature(message: string, source?: string, line?: number): string {
  return `${message}::${source ?? ""}::${line ?? ""}`;
}

function shouldReport(signature: string): boolean {
  const now = Date.now();

  // Rate-limit window (per minute)
  if (now - windowStart > 60_000) {
    windowStart = now;
    windowCount = 0;
  }
  if (windowCount >= MAX_PER_MINUTE) return false;

  // Dedup
  const last = recentSignatures.get(signature);
  if (last && now - last < DEDUP_WINDOW_MS) return false;

  recentSignatures.set(signature, now);
  windowCount++;

  // Trim dedup map
  if (recentSignatures.size > 100) {
    for (const [k, t] of recentSignatures) {
      if (now - t > DEDUP_WINDOW_MS) recentSignatures.delete(k);
    }
  }
  return true;
}

async function reportError(payload: Record<string, unknown>, signature: string) {
  try {
    if (!shouldReport(signature)) return;

    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.user) return; // RLS would reject anyway

    const tenantId = (session.user.user_metadata as Record<string, unknown> | null)?.tenant_id as
      | string
      | undefined;
    if (!tenantId) return;

    await supabase.from("system_events").insert({
      tenant_id: tenantId,
      event_name: "frontend_error",
      source_module: "frontend",
      source_user_id: session.user.id,
      payload: {
        ...payload,
        url: typeof window !== "undefined" ? window.location.href : undefined,
        user_agent: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
        timestamp: new Date().toISOString(),
      },
    });
  } catch {
    // Never let the monitor itself throw
  }
}

export function initErrorMonitoring(): void {
  try {
    if (initialized || typeof window === "undefined") return;
    initialized = true;

    window.addEventListener("error", (event: ErrorEvent) => {
      try {
        const message = event.message || event.error?.message || "Unknown error";
        const signature = makeSignature(message, event.filename, event.lineno);
        reportError(
          {
            kind: "uncaught_error",
            message,
            stack: event.error?.stack ?? null,
            filename: event.filename ?? null,
            lineno: event.lineno ?? null,
            colno: event.colno ?? null,
          },
          signature,
        );
      } catch {
        /* swallow */
      }
    });

    window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
      try {
        const reason = event.reason;
        const message =
          reason instanceof Error
            ? reason.message
            : typeof reason === "string"
              ? reason
              : JSON.stringify(reason);
        const stack = reason instanceof Error ? reason.stack : null;
        const signature = makeSignature(message, "unhandledrejection");
        reportError(
          {
            kind: "unhandled_rejection",
            message,
            stack,
          },
          signature,
        );
      } catch {
        /* swallow */
      }
    });
  } catch {
    // Initialization failure must not crash the app
  }
}
