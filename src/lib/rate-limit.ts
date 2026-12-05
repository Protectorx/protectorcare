import { supabase } from "@/integrations/supabase/client";

/**
 * Client-side rate limit check. Call before sensitive operations (Login.tsx calls it with "login").
 * Returns true if the request is allowed.
 *
 * The rate-limit edge function answers a refusal with HTTP 429 and `{ allowed: false }`. supabase-js turns
 * every non-2xx into `error` (a FunctionsHttpError whose `context` is the Response), so the 429 has to be
 * read from `error.context.status`. It used to be treated as an infrastructure error and let through, so
 * the limit never blocked anyone (gap NEW-shared-23).
 *
 * Blocks when:   the function answered 429, or answered 2xx with `allowed: false`.
 * Allows when:   the function said allowed, or no verdict could be had at all: a network failure, the
 *                function missing (404), crashing (5xx), the gateway refusing the call (401) or any other
 *                non-429 error. That fail-open is deliberate: this check only throttles the browser's own
 *                login form (a script can call Supabase Auth directly and skip it; Auth's per-IP limit on
 *                its token endpoint is the server-side backstop), and failing closed would lock every user
 *                out of the app whenever the function is down.
 */
export async function checkRateLimit(action: string, identifier?: string): Promise<boolean> {
  try {
    const { data, error } = await supabase.functions.invoke("rate-limit", {
      body: { action, identifier: identifier || "anonymous" },
    });
    if (error) return !isRateLimitRefusal(error); // a 429 blocks; any other failure fails open
    return (data as { allowed?: unknown } | null)?.allowed !== false;
  } catch {
    return true; // fail open
  }
}

/** True when a functions.invoke error is the rate limiter's refusal (an HTTP 429 response). */
export function isRateLimitRefusal(error: unknown): boolean {
  return (error as { context?: { status?: unknown } } | null | undefined)?.context?.status === 429;
}
