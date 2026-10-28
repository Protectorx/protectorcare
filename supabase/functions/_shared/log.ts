// Structured-JSON log helper for edge functions.
//
// Replaces ad-hoc `console.log(...)` strings so Sentry events and the
// Supabase function logs can be joined up by request_id, and so the
// log lines themselves are queryable by tenant_id / fn / level.
//
// Usage:
//   import { logger } from "../_shared/log.ts";
//   const log = logger({ fn: "my-function", requestId, tenantId });
//   log.info("processed", { count: 5 });
//   log.error("upstream_failed", { status: 502, code: "x" });
//
// Each line is one JSON object on stdout/stderr. Pino-compatible
// shape so it round-trips into common log routers without massaging.

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_NUM: Record<LogLevel, number> = {
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
};

interface LoggerContext {
  fn: string;
  requestId?: string;
  tenantId?: string;
  userId?: string;
}

interface Logger {
  debug(msg: string, extra?: Record<string, unknown>): void;
  info(msg: string, extra?: Record<string, unknown>): void;
  warn(msg: string, extra?: Record<string, unknown>): void;
  error(msg: string, extra?: Record<string, unknown>): void;
  child(additional: Partial<LoggerContext>): Logger;
}

/**
 * Read the current minimum log level from env. Defaults to `info`.
 * Production prefers `info`; debug-heavy investigations bump it via
 * `LOG_LEVEL=debug` in the function secret without redeploying code.
 */
function minLevelFromEnv(): LogLevel {
  const raw = (Deno.env.get("LOG_LEVEL") ?? "info").toLowerCase();
  if (raw === "debug" || raw === "info" || raw === "warn" || raw === "error") {
    return raw;
  }
  return "info";
}

function emit(level: LogLevel, ctx: LoggerContext, msg: string, extra?: Record<string, unknown>) {
  if (LEVEL_NUM[level] < LEVEL_NUM[minLevelFromEnv()]) return;
  const line = {
    ts: new Date().toISOString(),
    level,
    fn: ctx.fn,
    request_id: ctx.requestId,
    tenant_id: ctx.tenantId,
    user_id: ctx.userId,
    msg,
    ...(extra ?? {}),
  };
  // Stringify defensively — a circular reference must not crash the
  // request, and a huge payload must not flood the log surface.
  let serialized: string;
  try {
    serialized = JSON.stringify(line);
  } catch {
    serialized = JSON.stringify({ ts: line.ts, level, fn: ctx.fn, msg, serialize_failed: true });
  }
  if (serialized.length > 8192) {
    serialized = serialized.slice(0, 8192 - 16) + "...[truncated]";
  }
  if (level === "error" || level === "warn") {
    console.error(serialized);
  } else {
    console.log(serialized);
  }
}

export function logger(ctx: LoggerContext): Logger {
  return {
    debug: (msg, extra) => emit("debug", ctx, msg, extra),
    info: (msg, extra) => emit("info", ctx, msg, extra),
    warn: (msg, extra) => emit("warn", ctx, msg, extra),
    error: (msg, extra) => emit("error", ctx, msg, extra),
    child: (additional) => logger({ ...ctx, ...additional }),
  };
}

/**
 * Generate or extract a request-correlation ID. Used as the Sentry tag
 * and echoed back to the caller in `X-Request-Id` so a customer's
 * "this failed at 10:42 PM" can be tied to exact log lines.
 */
/**
 * An email address fit for a log line: first character and domain only ("j***@example.com"), so a
 * delivery can still be traced without writing the address itself into the function logs.
 */
export function maskEmail(email: unknown): string {
  const s = typeof email === "string" ? email.trim() : "";
  const at = s.lastIndexOf("@");
  if (at < 1) return s ? "***" : "";
  return `${s[0]}***${s.slice(at)}`;
}

// The same patterns the web app's Sentry scrubber uses (src/lib/sentry.ts).
const PII_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  { pattern: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, replacement: "[email]" },
  { pattern: /\b(?:\+?61|0)[\s-]?[2-478](?:[\s-]?\d){8}\b/g, replacement: "[phone]" },
  { pattern: /\b\d{10}\b/g, replacement: "[id]" },
  { pattern: /\b\d{4}\s?\d{5}\s?\d\b/g, replacement: "[medicare]" },
];

/** Emails, Australian phone numbers and 10-digit ids (NDIS, Medicare) replaced by placeholders. */
export function scrubPii(input: string): string {
  let out = input;
  for (const { pattern, replacement } of PII_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

export function getOrCreateRequestId(req: Request): string {
  const incoming = req.headers.get("x-request-id");
  if (incoming && /^[A-Za-z0-9_-]{6,128}$/.test(incoming)) return incoming;
  return crypto.randomUUID();
}
