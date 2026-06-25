/**
 * Centralized error logger for production observability.
 * Captures frontend exceptions with context metadata and forwards to Sentry.
 */
import { Sentry } from "./sentry";

interface ErrorContext {
  component?: string;
  action?: string;
  userId?: string;
  tenantId?: string;
  metadata?: Record<string, unknown>;
}

const ERROR_BUFFER: Array<{ error: Error; context: ErrorContext; timestamp: string }> = [];
const MAX_BUFFER = 50;

export function captureError(error: Error, context: ErrorContext = {}) {
  const entry = {
    error,
    context,
    timestamp: new Date().toISOString(),
  };

  // Always log to console in dev
  if (import.meta.env.DEV) {
    console.error("[ErrorLogger]", error.message, context);
  }

  // Buffer errors for batch reporting
  ERROR_BUFFER.push(entry);
  if (ERROR_BUFFER.length > MAX_BUFFER) {
    ERROR_BUFFER.shift();
  }

  // Forward to Sentry (no-op if not initialised).
  Sentry.captureException(error, {
    contexts: {
      app_context: { ...context, ...(context.metadata ?? {}) } as Record<string, unknown>,
    },
  });

  if (import.meta.env.PROD) {
    console.error(`[PROD ERROR] ${error.message}`, {
      stack: error.stack,
      ...context,
    });
  }
}

export function captureMessage(message: string, level: "info" | "warn" | "error" = "info", context: ErrorContext = {}) {
  if (import.meta.env.DEV || level === "error") {
    console[level](`[Monitor] ${message}`, context);
  }
  if (level === "error") {
    Sentry.captureMessage(message, {
      contexts: { app_context: { ...context } as Record<string, unknown> },
      level: "error",
    });
  }
}

export function getRecentErrors() {
  return [...ERROR_BUFFER];
}

// Global unhandled error/rejection catcher
if (typeof window !== "undefined") {
  window.addEventListener("error", (event) => {
    captureError(event.error || new Error(event.message), {
      component: "window",
      action: "unhandled_error",
    });
  });

  window.addEventListener("unhandledrejection", (event) => {
    const error = event.reason instanceof Error ? event.reason : new Error(String(event.reason));
    captureError(error, {
      component: "window",
      action: "unhandled_rejection",
    });
  });
}
