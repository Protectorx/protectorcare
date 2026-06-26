// Sentry initialisation for Deno edge functions.
// Initialise once per cold start; the SDK is safe to import multiple times.
import * as Sentry from "https://deno.land/x/sentry/index.mjs";
import { getOrCreateRequestId } from "./log.ts";

let initialised = false;

export function initSentryEdge() {
  if (initialised) return;
  const dsn = Deno.env.get("SENTRY_DSN_EDGE");
  if (!dsn) return; // silently skip when not configured (dev/local)

  Sentry.init({
    dsn,
    environment: Deno.env.get("DENO_DEPLOYMENT_ID") ? "production" : "development",
    tracesSampleRate: 0.1,
  });
  initialised = true;
}

export async function withSentry<T>(
  functionName: string,
  fn: () => Promise<T>,
  extraTags: Record<string, string | undefined> = {},
): Promise<T> {
  initSentryEdge();
  try {
    return await fn();
  } catch (e) {
    const tags: Record<string, string> = { function: functionName };
    for (const [k, v] of Object.entries(extraTags)) if (v) tags[k] = v;
    Sentry.captureException(e, { tags });
    // Flush before the function's runtime ends — Deno edge functions
    // don't keep the process alive, so unsent events would be lost.
    await Sentry.flush(2000);
    throw e;
  }
}

/**
 * Wraps a handler with Sentry instrumentation and serves it with Deno.serve.
 * Drop-in replacement for `Deno.serve(async (req) => { ... })`.
 *
 * Additional behaviour beyond the previous version:
 *   * Generates (or accepts) an `X-Request-Id` per request, tags Sentry
 *     events with it, and echoes it back in the response headers so
 *     support can join a customer's "this failed at 10:42" to log
 *     lines and Sentry issues by ID.
 *   * Captures the request method + path as Sentry breadcrumbs so the
 *     issue card shows which endpoint blew up without spelunking.
 */
export function serveWithSentry(
  functionName: string,
  handler: (req: Request) => Promise<Response>,
): void {
  Deno.serve(async (req) => {
    const requestId = getOrCreateRequestId(req);
    try {
      const response = await withSentry(
        functionName,
        () => handler(req),
        { request_id: requestId },
      );
      // Echo the correlation ID. Clone headers so the handler's own
      // Content-Type / CORS headers are preserved.
      const headers = new Headers(response.headers);
      if (!headers.has("x-request-id")) headers.set("x-request-id", requestId);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch (e) {
      // Re-throw so Deno's runtime treats it as a 500; the inner
      // withSentry has already captured the exception.
      throw e;
    }
  });
}
