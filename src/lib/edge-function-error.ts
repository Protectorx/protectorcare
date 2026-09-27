/**
 * The message a user should see when an edge function call fails.
 *
 * supabase-js turns every non-2xx into a FunctionsHttpError whose `.message` is always the
 * useless "Edge Function returned a non-2xx status code". The real reason is in the response
 * body, which it leaves on `error.context` (a Response). Our functions answer failures with
 * `{ error: "<machine code>", detail: "<sentence for a human>" }`, so prefer `detail`, then
 * `message`, then the code; a 2xx body with `{ error }` (older functions) is handled the same way.
 *
 * QA 2026-09-24 saw the raw supabase-js string on four screens (portal invite, print, PM/SC
 * member invite, HCP price extract). Every caller of functions.invoke should go through this.
 */
export interface EdgeFailureBody {
  error?: unknown;
  detail?: unknown;
  message?: unknown;
}

const GENERIC = /non-2xx status code|Failed to send a request to the Edge Function/i;

function pick(body: EdgeFailureBody | null | undefined): string | null {
  if (!body || typeof body !== "object") return null;
  for (const key of ["detail", "message", "error"] as const) {
    const v = body[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/** Machine codes we know how to phrase; anything else is shown as-is (it is already a sentence). */
const CODE_MESSAGES: Record<string, string> = {
  invite_failed: "The invite could not be sent.",
  not_authenticated: "Your session has expired — sign in again.",
  forbidden: "You don't have permission to do that.",
  rate_limited: "Too many attempts — wait a few minutes and try again.",
  ai_provider_auth_failed: "The AI provider rejected the platform key — an administrator needs to update it.",
};

export async function edgeFunctionMessage(
  error: unknown,
  data: unknown,
  fallback: string,
): Promise<string> {
  // 1. Non-2xx: the body is on error.context (a Response). Read it once; it may not be JSON.
  const ctx = (error as { context?: Response } | null | undefined)?.context;
  if (ctx && typeof ctx.json === "function") {
    try {
      const body = (await ctx.clone().json()) as EdgeFailureBody;
      const msg = pick(body);
      if (msg) return CODE_MESSAGES[msg] ?? msg;
    } catch {
      /* not JSON — fall through */
    }
  }
  // 2. 2xx with an error body (older functions answer 200 { error }).
  const fromData = pick(data as EdgeFailureBody);
  if (fromData) return CODE_MESSAGES[fromData] ?? fromData;
  // 3. A plain Error with a message that is not the generic supabase-js string.
  const msg = (error as { message?: unknown } | null | undefined)?.message;
  if (typeof msg === "string" && msg.trim() && !GENERIC.test(msg)) return msg.trim();
  // 4. The network-level failure ("Failed to send a request…") means the function never answered.
  if (typeof msg === "string" && /Failed to send a request/i.test(msg)) {
    return `${fallback} — the server could not be reached. Check your connection and try again.`;
  }
  return fallback;
}

/** True when the call failed at all: transport error, non-2xx, or a 2xx body carrying `error`. */
export function edgeFunctionFailed(error: unknown, data: unknown): boolean {
  return !!error || !!pick(data as EdgeFailureBody);
}

/**
 * The parsed JSON body of an edge function reply, whether it came back 2xx (`data`) or non-2xx
 * (on `error.context`). Lets a caller branch on the machine code (e.g. PRODA's
 * `vendor_registration_required`) instead of the generic supabase-js error.
 */
export async function edgeFunctionBody<T = Record<string, unknown>>(error: unknown, data: unknown): Promise<T | null> {
  const ctx = (error as { context?: Response } | null | undefined)?.context;
  if (ctx && typeof ctx.json === "function") {
    try {
      return (await ctx.clone().json()) as T;
    } catch {
      /* not JSON */
    }
  }
  return data && typeof data === "object" ? (data as T) : null;
}
