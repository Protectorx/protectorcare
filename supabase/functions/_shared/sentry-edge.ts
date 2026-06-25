// Sentry initialisation for Deno edge functions.
// Initialise once per cold start; the SDK is safe to import multiple times.
import * as Sentry from "https://deno.land/x/sentry/index.mjs";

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
): Promise<T> {
  initSentryEdge();
  try {
    return await fn();
  } catch (e) {
    Sentry.captureException(e, {
      tags: { function: functionName },
    });
    // Flush before the function's runtime ends — Deno edge functions
    // don't keep the process alive, so unsent events would be lost.
    await Sentry.flush(2000);
    throw e;
  }
}

/**
 * Wraps a handler with Sentry instrumentation and serves it with Deno.serve.
 * Drop-in replacement for `Deno.serve(async (req) => { ... })`.
 */
export function serveWithSentry(
  functionName: string,
  handler: (req: Request) => Promise<Response>,
): void {
  Deno.serve((req) => withSentry(functionName, () => handler(req)));
}
