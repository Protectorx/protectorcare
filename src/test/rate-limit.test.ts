// @vitest-environment node
// Login rate limit (gap NEW-shared-23). The rate-limit edge function refuses with HTTP 429 and
// { allowed: false }; supabase-js reports every non-2xx as `error`, and checkRateLimit used to fail open on
// any error, so the limit never blocked. These tests drive the REAL supabase client (fetch is stubbed), so
// they also pin how supabase-js 2.x surfaces a 429.
//
// The function must also be reachable before sign-in: the browser then sends the publishable key as its
// bearer token, which a verify_jwt gateway rejects with 401 (= fail open). config.toml pins it off.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { supabase } from "@/integrations/supabase/client";
import { checkRateLimit, isRateLimitRefusal } from "@/lib/rate-limit";

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("checkRateLimit blocks when the limiter refuses", () => {
  it("blocks on the function's own refusal: HTTP 429 with { allowed: false }", async () => {
    fetchMock.mockResolvedValue(jsonResponse(429, { allowed: false, remaining: 0 }));
    expect(await checkRateLimit("login", "someone@example.com")).toBe(false);
  });

  it("blocks on any other 429, whatever its body says (a 429 is a refusal, not an outage)", async () => {
    fetchMock.mockResolvedValue(new Response("Too Many Requests", { status: 429, headers: { "Content-Type": "text/plain" } }));
    expect(await checkRateLimit("login", "someone@example.com")).toBe(false);
  });

  it("does not block on the API's own request limit, which counts the whole network's anonymous requests (SEC4)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(429, { code: "over_request_rate_limit", message: "Too many requests. Try again in 5 seconds." }));
    expect(await checkRateLimit("login", "someone@example.com")).toBe(true);
    // a 429 that says anything else still blocks
    fetchMock.mockResolvedValue(jsonResponse(429, { code: "something_else", allowed: false }));
    expect(await checkRateLimit("login", "someone@example.com")).toBe(false);
  });

  it("blocks on a 2xx answer that says allowed: false", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { allowed: false, remaining: 0 }));
    expect(await checkRateLimit("login", "someone@example.com")).toBe(false);
  });

  it("sends the action and the identifier to the rate-limit function", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { allowed: true, remaining: 19 }));
    await checkRateLimit("login", "someone@example.com");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toMatch(/\/functions\/v1\/rate-limit$/);
    expect(JSON.parse(String(init.body))).toEqual({ action: "login", identifier: "someone@example.com" });
  });
});

describe("checkRateLimit allows when the limiter allows", () => {
  it("allows a 2xx answer with allowed: true", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { allowed: true, remaining: 19 }));
    expect(await checkRateLimit("login", "someone@example.com")).toBe(true);
  });
});

describe("checkRateLimit fails open when no verdict could be had", () => {
  it("allows on a network failure (the request never reached the function)", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await checkRateLimit("login", "someone@example.com")).toBe(true);
  });

  it("allows when the function crashes (500)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "Internal server error" }));
    expect(await checkRateLimit("login", "someone@example.com")).toBe(true);
  });

  it("allows when the function is missing (404)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { code: "NOT_FOUND", message: "Requested function was not found" }));
    expect(await checkRateLimit("login", "someone@example.com")).toBe(true);
  });

  it("allows when the gateway refuses the call (401)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, { code: 401, message: "Invalid JWT" }));
    expect(await checkRateLimit("login", "someone@example.com")).toBe(true);
  });

  it("allows when the call itself throws", async () => {
    // `supabase.functions` is a getter that builds a new FunctionsClient on every access, so spy on its prototype.
    const invoke = vi.spyOn(Object.getPrototypeOf(supabase.functions), "invoke").mockRejectedValue(new Error("boom"));
    expect(await checkRateLimit("login", "someone@example.com")).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("isRateLimitRefusal", () => {
  it("is true only for an error carrying a 429 response", () => {
    expect(isRateLimitRefusal({ context: new Response(null, { status: 429 }) })).toBe(true);
    expect(isRateLimitRefusal({ context: new Response(null, { status: 503 }) })).toBe(false);
    expect(isRateLimitRefusal({ context: { status: "429" } })).toBe(false);
    expect(isRateLimitRefusal(new TypeError("Failed to fetch"))).toBe(false);
    expect(isRateLimitRefusal(null)).toBe(false);
  });
});

describe("rate-limit is reachable before sign-in", () => {
  it("config.toml pins verify_jwt = false for rate-limit", () => {
    const toml = fs.readFileSync(path.resolve(__dirname, "../../supabase/config.toml"), "utf8");
    const block = toml.match(/^\s*\[functions\.rate-limit\]\s*\r?\n\s*verify_jwt\s*=\s*(true|false)\b/m);
    expect(block?.[1]).toBe("false");
  });
});
