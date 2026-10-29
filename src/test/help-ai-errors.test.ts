// How the help assistant reads a failed ai-assistant call (src/lib/help/ai-errors.ts): the contract's error
// code from the response body, its retry_after_seconds, our own timeout and a lost connection — and one
// honest sentence per code, where only the failures that waiting can fix say to ask again.
import { describe, expect, it } from "vitest";
import {
  HELP_AI_CLIENT_TIMEOUT_MS, HELP_AI_ERROR_CODES, helpAiFailureText, readHelpAiFailure, whenAgain, type HelpAiFailure,
} from "@/lib/help/ai-errors";
import { HELP_AI_TIMEOUT_MS } from "../../supabase/functions/ai-assistant/help";

/** What supabase-js returns for a non-2xx answer: a FunctionsHttpError whose context is the Response. */
const httpError = (status: number, body: unknown) =>
  Object.assign(new Error("Edge Function returned a non-2xx status code"), {
    name: "FunctionsHttpError",
    context: new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }),
  });
const fetchError = (cause: { name: string }) => Object.assign(new Error("Failed to send a request to the Edge Function"), { name: "FunctionsFetchError", context: cause });

describe("readHelpAiFailure", () => {
  it("reads every contract code from the body, and retry_after_seconds when given", async () => {
    for (const code of HELP_AI_ERROR_CODES) {
      expect(await readHelpAiFailure(httpError(503, { error: code, detail: "x" }))).toEqual({ code });
    }
    expect(await readHelpAiFailure(httpError(429, { error: "rate_limited", retry_after_seconds: 179.2 }))).toEqual({ code: "rate_limited", retryAfterSeconds: 180 });
    expect(await readHelpAiFailure(httpError(429, { error: "usage_limit", retry_after_seconds: "soon" }))).toEqual({ code: "usage_limit" });
  });

  it("tells our own timeout from a lost connection, and an expired session from an unknown failure", async () => {
    expect(await readHelpAiFailure(fetchError({ name: "AbortError" }))).toEqual({ code: "ai_timeout" });
    expect(await readHelpAiFailure(fetchError({ name: "TypeError" }))).toEqual({ code: "offline" });
    expect(await readHelpAiFailure(httpError(401, { error: "Unauthorized" }))).toEqual({ code: "session_expired" });
    // A code outside the contract, a gateway's HTML page, a bare Error: not guessed at.
    expect(await readHelpAiFailure(httpError(503, { error: "ai_provider_auth_failed" }))).toEqual({ code: "unknown" });
    expect(await readHelpAiFailure(httpError(502, "<html>Bad gateway</html>"))).toEqual({ code: "unknown" });
    expect(await readHelpAiFailure(new Error("503"))).toEqual({ code: "unknown" });
    expect(await readHelpAiFailure(null)).toEqual({ code: "unknown" });
  });

  it("gives up only after the server's own AI deadline, so the server's ai_timeout normally arrives first", () => {
    expect(HELP_AI_CLIENT_TIMEOUT_MS).toBeGreaterThan(HELP_AI_TIMEOUT_MS);
  });
});

describe("helpAiFailureText", () => {
  const now = new Date("2026-10-29T10:00:00Z");
  const all: HelpAiFailure["code"][] = [...HELP_AI_ERROR_CODES, "offline", "session_expired", "unknown"];

  it("says to ask again only for failures that waiting can fix", () => {
    const retryable = all.filter((code) => helpAiFailureText({ code }, "answer", now).retryable);
    expect(retryable.sort()).toEqual(["ai_provider_error", "ai_timeout", "offline", "rate_limited"]);
    for (const code of all) {
      for (const leg of ["answer", "guide"] as const) {
        const { text, retryable: r } = helpAiFailureText({ code }, leg, now);
        if (!r && code !== "session_expired") expect(text, `${code}/${leg}`).not.toMatch(/again|in a minute|just now/i);
        expect(text.length, `${code}/${leg}`).toBeGreaterThan(10);
      }
    }
  });

  it("names what is wrong: not set up, module off, the organisation's own connection, the allowance", () => {
    expect(helpAiFailureText({ code: "ai_not_configured" }, "guide", now).text).toBe("AI search isn't set up yet, so the AI wasn't asked.");
    expect(helpAiFailureText({ code: "ai_not_configured" }, "answer", now).text).toBe("AI answers aren't set up yet, so the AI wasn't asked.");
    expect(helpAiFailureText({ code: "ai_module_off" }, "guide", now).text).toMatch(/switched off for your organisation/);
    expect(helpAiFailureText({ code: "tenant_ai_unavailable" }, "answer", now).text).toMatch(/organisation's own AI connection isn't working.*Settings → AI connection/);
    expect(helpAiFailureText({ code: "usage_limit" }, "guide", now).text).toBe("Your organisation's monthly AI allowance is used up.");
  });

  it("says when a limit lifts, when the server knows", () => {
    expect(helpAiFailureText({ code: "rate_limited", retryAfterSeconds: 180 }, "answer", now).text).toMatch(/You can ask again in about 3 minutes\.$/);
    expect(helpAiFailureText({ code: "rate_limited" }, "answer", now).text).toMatch(/You can ask again in a few minutes\.$/);
    expect(helpAiFailureText({ code: "usage_limit", retryAfterSeconds: 3 * 86400 }, "guide", now).text).toBe("Your organisation's monthly AI allowance is used up. It resets on 1 Nov.");
  });

  it("whenAgain rounds to words", () => {
    expect(whenAgain(30, now)).toBe("in about a minute");
    expect(whenAgain(600, now)).toBe("in about 10 minutes");
    expect(whenAgain(5 * 3600, now)).toBe("in about 5 hours");
    expect(whenAgain(40 * 3600, now)).toBe("on 31 Oct");
  });
});
