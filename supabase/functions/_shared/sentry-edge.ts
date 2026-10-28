// Sentry initialisation for Deno edge functions.
// Initialise once per cold start; the SDK is safe to import multiple times.
// Pinned: an unversioned deno.land/x URL runs whatever release is newest at each deploy, in every function.
import * as Sentry from "https://deno.land/x/sentry@8.55.0/index.mjs";
import { getOrCreateRequestId, scrubPii } from "./log.ts";

let initialised = false;

export function initSentryEdge() {
  if (initialised) return;
  const dsn = Deno.env.get("SENTRY_DSN_EDGE");
  if (!dsn) return; // silently skip when not configured (dev/local)

  Sentry.init({
    dsn,
    environment: Deno.env.get("DENO_DEPLOYMENT_ID") ? "production" : "development",
    tracesSampleRate: 0.1,
    // Error messages often carry the row that failed (an email, a phone, an NDIS number): scrub them, as the
    // web app does, before they leave for Sentry.
    beforeSend(event) {
      if (event.message) event.message = scrubPii(event.message);
      for (const ex of event.exception?.values ?? []) {
        if (ex.value) ex.value = scrubPii(ex.value);
      }
      for (const b of event.breadcrumbs ?? []) {
        if (b.message) b.message = scrubPii(b.message);
      }
      return event;
    },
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
 * Wraps a handler with Sentry instrumentation without serving it — the
 * per-request body of serveWithSentry, split out so _shared/router.ts can
 * instrument each route of a grouped function under its own name.
 * `extraTags` are added to captured events alongside `request_id`.
 */
export function withRequestSentry(
  functionName: string,
  handler: (req: Request) => Promise<Response>,
  extraTags: Record<string, string | undefined> = {},
): (req: Request) => Promise<Response> {
  return async (req) => {
    const requestId = getOrCreateRequestId(req);
    // Errors are deliberately NOT caught here: the inner withSentry has already
    // captured the exception, and letting it propagate is what makes Deno's
    // runtime return a 500.
    const response = await withSentry(
      functionName,
      () => handler(req),
      { ...extraTags, request_id: requestId },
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
  };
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
  Deno.serve(withRequestSentry(functionName, handler));
}
