// How the help assistant reads a failed ai-assistant call, and what it tells the person.
//
// The edge function answers every help failure with JSON { error: <code>, detail?, retry_after_seconds? }
// (supabase/functions/ai-assistant/help.ts — the contract); supabase-js leaves that body on the
// FunctionsHttpError's `context` (a Response). Each code gets its own sentence, and only the failures that
// waiting can fix say to ask again — a missing key, a module that is off or a broken connection never does.

export const HELP_AI_ERROR_CODES = [
  "ai_not_configured", "ai_module_off", "rate_limited", "usage_limit", "tenant_ai_unavailable",
  "ai_timeout", "ai_provider_error", "persona_required", "forbidden",
  "platform_ai_unavailable", "screens_not_captured",
] as const;
export type HelpAiErrorCode = (typeof HELP_AI_ERROR_CODES)[number];

/**
 * What went wrong: one of the contract's codes, what the browser could tell on its own, or
 * "invalid_help_request" — help.ts's 400 for a body it can't read. That one is kept out of the contract's
 * list on purpose (a page out of step with the server, not an AI outcome), but it gets its own sentence
 * rather than "something went wrong".
 */
export type HelpAiFailure = {
  code: HelpAiErrorCode | "invalid_help_request" | "offline" | "session_expired" | "unknown";
  /** From the server's retry_after_seconds, when it knows. */
  retryAfterSeconds?: number;
};

/**
 * The browser gives up a little after the server's own 25 s AI deadline (HELP_AI_TIMEOUT_MS), so the
 * server's ai_timeout normally arrives first and this only catches a request that never comes back.
 */
export const HELP_AI_CLIENT_TIMEOUT_MS = 30_000;

const isCode = (v: unknown): v is HelpAiErrorCode => typeof v === "string" && (HELP_AI_ERROR_CODES as readonly string[]).includes(v);

/** The failure behind a supabase.functions.invoke error. Never throws. */
export async function readHelpAiFailure(error: unknown): Promise<HelpAiFailure> {
  const e = (error ?? null) as { name?: unknown; context?: unknown } | null;
  const name = typeof e?.name === "string" ? e.name : "";
  if (name === "FunctionsFetchError") {
    // No answer at all: our own timeout aborted it, or the network is down.
    const cause = (e?.context ?? null) as { name?: unknown } | null;
    return { code: cause?.name === "AbortError" || cause?.name === "TimeoutError" ? "ai_timeout" : "offline" };
  }
  const ctx = e?.context as Response | undefined;
  if (ctx && typeof ctx.json === "function") {
    let body: { error?: unknown; retry_after_seconds?: unknown } | null = null;
    try { body = await ctx.clone().json(); } catch { /* not JSON (a gateway page) */ }
    if (isCode(body?.error)) {
      const ra = Number(body?.retry_after_seconds);
      return Number.isFinite(ra) && ra > 0 ? { code: body.error, retryAfterSeconds: Math.ceil(ra) } : { code: body.error };
    }
    if (body?.error === "invalid_help_request") return { code: "invalid_help_request" };
    if (ctx.status === 401) return { code: "session_expired" };
  }
  return { code: "unknown" };
}

/** "in about 3 minutes", "in about 2 hours", "on 1 Nov" — when a limit lifts. */
export function whenAgain(seconds: number, now = new Date()): string {
  if (seconds < 90) return "in about a minute";
  if (seconds < 90 * 60) return `in about ${Math.round(seconds / 60)} minutes`;
  if (seconds < 36 * 3600) return `in about ${Math.round(seconds / 3600)} hours`;
  return `on ${new Date(now.getTime() + seconds * 1000).toLocaleDateString("en-AU", { day: "numeric", month: "short" })}`;
}

/**
 * Codes that mean the AI can't run for this person at all right now (not set up, switched off, allowance
 * used up, no screens, no persona, read-only): the question went unanswered exactly as it would with no AI.
 */
const AI_NOT_ON_OFFER: ReadonlySet<HelpAiFailure["code"]> = new Set([
  "ai_not_configured", "ai_module_off", "usage_limit", "screens_not_captured", "persona_required", "forbidden",
]);

/**
 * How a question the AI failed on is counted in the unanswered-question log (submit_help_guide_miss):
 * 'no_answer' when AI isn't on offer here (it is demand for a guide, like a page without AI), and
 * 'ai_unavailable' for everything else — an outage of the AI, of the connection or of ProtectorCare in
 * between (provider errors, timeouts, limits, a refused connection or platform account, a gateway page,
 * an expired session), which says nothing about whether a guide is missing (UX-R5).
 */
export function helpAiMissReason(f: HelpAiFailure): "no_answer" | "ai_unavailable" {
  return AI_NOT_ON_OFFER.has(f.code) ? "no_answer" : "ai_unavailable";
}

/** Which AI the failure came from: a written answer, or the guide picker (organisation staff only). */
export type HelpAiLeg = "answer" | "guide";

/**
 * One honest sentence (or two) for the failure. `retryable` is true only when asking again later can
 * work; the caller never adds "try again" on its own.
 */
export function helpAiFailureText(f: HelpAiFailure, leg: HelpAiLeg, now = new Date()): { text: string; retryable: boolean } {
  // "AI answers aren't …" / "AI search isn't …"
  const ai = leg === "guide" ? { name: "AI search", is: "is", isnt: "isn't" } : { name: "AI answers", is: "are", isnt: "aren't" };
  switch (f.code) {
    case "ai_not_configured":
      return { text: `${ai.name} ${ai.isnt} set up yet, so the AI wasn't asked.`, retryable: false };
    case "ai_module_off":
      return { text: `${ai.name} ${ai.is} switched off for your organisation (the AI Assistant module).`, retryable: false };
    case "platform_ai_unavailable":
      // ProtectorCare's own provider account (no credit, or a model / request it refuses): fixed by
      // ProtectorCare, not by waiting — and not the organisation's allowance.
      return {
        text: `${ai.name} ${ai.isnt} working on ProtectorCare at the moment — ProtectorCare's AI provider is refusing its requests until ProtectorCare fixes its AI account.`,
        retryable: false,
      };
    case "screens_not_captured":
      // The server's screen library is empty for these pages: say what isn't there, never how answers would be made.
      return { text: "Written answers haven't been set up for these pages, so the AI wasn't asked.", retryable: false };
    case "tenant_ai_unavailable":
      return {
        text: "Your organisation's own AI connection isn't working, so nothing was sent to the AI. An admin can check it under Settings → AI connection.",
        retryable: false,
      };
    case "rate_limited":
      // Per person (help_answer), per organisation (help_guide) or the provider throttling — so no "you".
      return {
        text: `${ai.name} ${ai.is} paused for now — too many questions went to the AI in a short time. You can ask again ${
          f.retryAfterSeconds ? whenAgain(f.retryAfterSeconds, now) : "in a few minutes"}.`,
        retryable: true,
      };
    case "usage_limit": {
      const whose = leg === "guide" ? "Your organisation's monthly AI allowance" : "The AI allowance for help answers";
      return {
        text: f.retryAfterSeconds ? `${whose} is used up. It resets ${whenAgain(f.retryAfterSeconds, now)}.` : `${whose} is used up.`,
        retryable: false,
      };
    }
    case "ai_timeout":
      return { text: "The AI didn't answer in time. Asking again may work.", retryable: true };
    case "ai_provider_error":
      return { text: "The AI service had a problem just now. Asking again in a little while may work.", retryable: true };
    case "offline":
      return { text: "Couldn't reach ProtectorCare — check your internet connection, then ask again.", retryable: true };
    case "session_expired":
      return { text: "Your session has expired — sign in again, then ask again.", retryable: false };
    case "persona_required":
      return { text: "Written answers are only for people who work in ProtectorCare, and this account isn't set up as one yet.", retryable: false };
    case "forbidden":
      return { text: "AI answers aren't available to this account.", retryable: false };
    case "invalid_help_request":
      // help.ts answers 400 to a body it can't read. The panel never sends a question under 2 characters, so
      // what is left is a page out of step with the server — not an AI outcome, and not known to last: the
      // panel doesn't switch AI off for the session over it (like "unknown").
      return { text: "The AI service couldn't read this request, so the AI wasn't asked. Try other words; if this keeps happening, reload the page.", retryable: false };
    default:
      return { text: "Something went wrong getting an AI answer.", retryable: false };
  }
}
