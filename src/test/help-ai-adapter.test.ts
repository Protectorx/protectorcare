// @vitest-environment node
// The AI adapter legs the help assistant depends on (supabase/functions/_shared/ai.ts, tenant-ai.ts):
//   * a tenant AI secret that can't be read fails CLOSED — never the platform key — and is recorded,
//     audited once per episode and logged (AI-4);
//   * every provider call can carry a deadline and reports ai_timeout (AI-9);
//   * "no key" is a distinct ai_not_configured, not a bare 500 (AI-1/TC-01);
//   * platformChatTarget / tenantChatModel are the decision the calls make, so help_status can report it (AI-3).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCompletions, platformChatTarget, tenantChatModel } from "../../supabase/functions/_shared/ai";
import { TENANT_AI_UNREADABLE, chatFor, resolveTenantAi, visionRead } from "../../supabase/functions/_shared/tenant-ai";

let env: Record<string, string | undefined> = {};
type Fetched = { url: string; init: RequestInit };
let fetched: Fetched[] = [];

beforeEach(() => {
  env = {};
  fetched = [];
  vi.stubGlobal("Deno", { env: { get: (k: string) => env[k] } });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function stubFetch(handler: (url: string, init: RequestInit) => Promise<Response> | Response) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    fetched.push({ url: String(url), init });
    return handler(String(url), init);
  }));
}
const anthropicOk = (text = '{"guide_ids":[]}') =>
  new Response(JSON.stringify({ id: "m", model: "x", content: [{ type: "text", text }], stop_reason: "end_turn" }), { status: 200 });

/** A fake service-role client: rpc results by name, table rows by name, and a log of every write. */
function fakeSvc(opts: {
  secret?: { data?: unknown; error?: unknown; throws?: boolean };
  connRow?: { data?: unknown; error?: unknown };
}) {
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];
  const svc = {
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      if (fn === "get_ai_connection_secret") {
        if (opts.secret?.throws) throw new Error("network down");
        return { data: opts.secret?.data ?? null, error: opts.secret?.error ?? null };
      }
      return { data: null, error: null };
    }),
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      const chain = () => q;
      Object.assign(q, {
        select: chain, eq: chain,
        maybeSingle: async () => (table === "tenant_ai_connections" ? { data: opts.connRow?.data ?? null, error: opts.connRow?.error ?? null } : { data: null, error: null }),
        insert: async (row: Record<string, unknown>) => { inserts.push({ table, row }); return { error: null }; },
      });
      return q;
    },
  };
  return { svc, rpcCalls, inserts };
}

const DECRYPT_ERROR = { message: "Wrong key or corrupt data", code: "39000" };
const ACTIVE_ROW = { is_active: true, provider: "anthropic", model: null, last_error: null };

describe("a tenant AI secret that can't be read fails closed (AI-4)", () => {
  it("never runs the call on the platform key, says so, records it and audits it", async () => {
    env.ANTHROPIC_API_KEY = "sk-platform";
    stubFetch(() => anthropicOk());
    const { svc, rpcCalls, inserts } = fakeSvc({ secret: { error: DECRYPT_ERROR }, connRow: { data: ACTIVE_ROW } });

    const res = await chatFor(svc, "tenant-1", { model: "claude-haiku-4-5-20251001", messages: [{ role: "user", content: "hi" }] },
      { platformProvider: "anthropic", timeoutMs: 1000 });

    expect(fetched).toEqual([]); // no provider was called at all — in particular not with sk-platform
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: { message: TENANT_AI_UNREADABLE, code: "tenant_ai_unavailable" } });
    expect(rpcCalls.filter((c) => c.fn === "record_ai_connection_check")).toEqual([
      { fn: "record_ai_connection_check", args: { _tenant_id: "tenant-1", _ok: false, _error: TENANT_AI_UNREADABLE } },
    ]);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      table: "audit_logs",
      row: { tenant_id: "tenant-1", action: "ai_connection_unreadable", entity_type: "tenant_ai_connections", new_data: { fell_back_to_platform: false } },
    });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('"code":"tenant_ai_unavailable"'));
  });

  it("writes the audit row once per episode, not on every call", async () => {
    const { svc, inserts, rpcCalls } = fakeSvc({
      secret: { error: DECRYPT_ERROR }, connRow: { data: { ...ACTIVE_ROW, last_error: TENANT_AI_UNREADABLE } },
    });
    const conn = await resolveTenantAi(svc, "tenant-1");
    expect(conn?.unreadable).toBe(TENANT_AI_UNREADABLE);
    expect(inserts).toEqual([]);
    // Settings → AI connection still reflects it.
    expect(rpcCalls.some((c) => c.fn === "record_ai_connection_check" && c.args._ok === false)).toBe(true);
  });

  it("a thrown RPC, or a row that can't be checked either, also fails closed", async () => {
    for (const opts of [
      { secret: { throws: true }, connRow: { data: ACTIVE_ROW } },
      { secret: { error: DECRYPT_ERROR }, connRow: { error: { message: "timeout" } } },
      { secret: { data: null }, connRow: { data: ACTIVE_ROW } },
    ]) {
      const { svc } = fakeSvc(opts);
      expect((await resolveTenantAi(svc, "tenant-1"))?.unreadable, JSON.stringify(opts)).toBe(TENANT_AI_UNREADABLE);
    }
  });

  it("a tenant with no active connection has nothing to fall back from: the platform key is right", async () => {
    for (const row of [null, { ...ACTIVE_ROW, is_active: false }]) {
      const { svc, inserts } = fakeSvc({ secret: { error: { message: "blip" } }, connRow: { data: row } });
      expect(await resolveTenantAi(svc, "tenant-1")).toBeNull();
      expect(inserts).toEqual([]);
    }
    const { svc } = fakeSvc({ secret: { data: { connected: false } } });
    expect(await resolveTenantAi(svc, "tenant-1")).toBeNull();
  });

  it("a readable connection is returned as before", async () => {
    const { svc } = fakeSvc({ secret: { data: { connected: true, provider: "openai", api_key: "sk-t", model: "gpt-4.1-mini", endpoint_url: null } } });
    expect(await resolveTenantAi(svc, "tenant-1")).toEqual({ provider: "openai", api_key: "sk-t", model: "gpt-4.1-mini", endpoint_url: null });
  });

  it("document reads fail closed too (visionRead → tenantFailed, no fetch)", async () => {
    env.ANTHROPIC_API_KEY = "sk-platform";
    stubFetch(() => anthropicOk());
    const { svc } = fakeSvc({ secret: { error: DECRYPT_ERROR }, connRow: { data: ACTIVE_ROW } });
    const conn = await resolveTenantAi(svc, "tenant-1");
    const out = await visionRead(conn, { prompt: "read", b64: "AAAA", mediaType: "image/png", label: "t", svc, tenantId: "tenant-1" });
    expect(out).toEqual({ tenantFailed: TENANT_AI_UNREADABLE });
    expect(fetched).toEqual([]);
  });
});

describe("provider calls carry a deadline (AI-9)", () => {
  const hang = (_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });

  it("Anthropic: a stalled provider becomes 504 ai_timeout", async () => {
    env.ANTHROPIC_API_KEY = "sk-platform";
    stubFetch(hang);
    const res = await chatCompletions({ model: "claude-haiku-4-5-20251001", messages: [{ role: "user", content: "hi" }] }, { timeoutMs: 20 });
    expect(res.status).toBe(504);
    expect((await res.json()).error.code).toBe("ai_timeout");
    expect(fetched[0].init.signal).toBeDefined();
  });

  it("Ollama and a tenant endpoint time out the same way", async () => {
    env.OLLAMA_API_KEY = "ok";
    stubFetch(hang);
    const o = await chatCompletions({ messages: [{ role: "user", content: "hi" }] }, { provider: "ollama", timeoutMs: 20 });
    expect([o.status, (await o.json()).error.code]).toEqual([504, "ai_timeout"]);
    const t = await chatCompletions({ messages: [{ role: "user", content: "hi" }] },
      { tenant: { provider: "self_hosted", api_key: null, model: "llama", endpoint_url: "https://ai.example.org" }, timeoutMs: 20 });
    expect([t.status, (await t.json()).error.code]).toEqual([504, "ai_timeout"]);
  });

  it("a body that stalls after the headers is cut off too (non-streaming)", async () => {
    env.ANTHROPIC_API_KEY = "sk-platform";
    stubFetch((_url, init) => new Response(new ReadableStream({
      start(c) { init.signal?.addEventListener("abort", () => c.error(Object.assign(new Error("aborted"), { name: "AbortError" }))); },
    }), { status: 200 }));
    const res = await chatCompletions({ messages: [{ role: "user", content: "hi" }] }, { timeoutMs: 20 });
    expect([res.status, (await res.json()).error.code]).toEqual([504, "ai_timeout"]);
  });

  it("without timeoutMs nothing changes for other callers (no signal is passed)", async () => {
    env.ANTHROPIC_API_KEY = "sk-platform";
    stubFetch(() => anthropicOk("hello"));
    const res = await chatCompletions({ messages: [{ role: "user", content: "hi" }] });
    expect((await res.json()).choices[0].message.content).toBe("hello");
    expect(fetched[0].init.signal).toBeUndefined();
  });

  it("chatFor passes the deadline to the platform leg", async () => {
    env.ANTHROPIC_API_KEY = "sk-platform";
    stubFetch(hang);
    const res = await chatFor(null, null, { messages: [{ role: "user", content: "hi" }] }, { platformProvider: "anthropic", timeoutMs: 20 });
    expect(res.status).toBe(504);
  });
});

describe("no key is its own code (AI-1)", () => {
  it("Anthropic or Ollama without a key → 500 ai_not_configured, and no fetch", async () => {
    stubFetch(() => anthropicOk());
    const a = await chatCompletions({ messages: [{ role: "user", content: "hi" }] }, { provider: "anthropic" });
    expect([a.status, (await a.json()).error.code]).toEqual([500, "ai_not_configured"]);
    const o = await chatCompletions({ messages: [{ role: "user", content: "hi" }] }, { provider: "ollama" });
    expect([o.status, (await o.json()).error.code]).toEqual([500, "ai_not_configured"]);
    expect(fetched).toEqual([]);
  });

  it("a provider's 429 keeps its Retry-After", async () => {
    env.ANTHROPIC_API_KEY = "sk-platform";
    stubFetch(() => new Response('{"type":"error"}', { status: 429, headers: { "retry-after": "30" } }));
    const res = await chatCompletions({ messages: [{ role: "user", content: "hi" }] });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("30");
  });
});

describe("what a call would run on (help_status reads this)", () => {
  it("platform: forced Anthropic, Ollama-only, nothing", () => {
    env.ANTHROPIC_API_KEY = "sk";
    expect(platformChatTarget("claude-haiku-4-5-20251001", "anthropic")).toEqual({ provider: "anthropic", model: "claude-haiku-4-5-20251001", configured: true });
    env = { OLLAMA_API_KEY: "ok" };
    expect(platformChatTarget("claude-haiku-4-5-20251001", undefined)).toEqual({ provider: "ollama", model: "gpt-oss:120b", configured: true });
    env.OLLAMA_MODEL = "qwen3:32b";
    expect(platformChatTarget("claude-haiku-4-5-20251001", undefined).model).toBe("qwen3:32b");
    env = {};
    expect(platformChatTarget("claude-haiku-4-5-20251001", undefined)).toEqual({ provider: "anthropic", model: "claude-haiku-4-5-20251001", configured: false });
    env = { OLLAMA_BASE_URL: "http://ollama.local" }; // a base URL without a key can't make the call
    expect(platformChatTarget("x", undefined).configured).toBe(false);
  });

  it("the model the Ollama leg really sends is the one reported", async () => {
    env.OLLAMA_API_KEY = "ok";
    stubFetch(() => new Response('{"choices":[{"message":{"content":"{}"}}]}', { status: 200 }));
    await chatCompletions({ model: "claude-haiku-4-5-20251001", messages: [{ role: "user", content: "hi" }] });
    expect(JSON.parse(String(fetched[0].init.body)).model).toBe(platformChatTarget("claude-haiku-4-5-20251001").model);
  });

  it("tenant: their model, else the provider's default — never the caller's gateway id on OpenAI/self-hosted", () => {
    expect(tenantChatModel({ provider: "anthropic", model: null }, "claude-haiku-4-5-20251001")).toBe("claude-haiku-4-5-20251001");
    expect(tenantChatModel({ provider: "anthropic", model: "claude-sonnet-5" }, "claude-haiku-4-5-20251001")).toBe("claude-sonnet-5");
    expect(tenantChatModel({ provider: "openai", model: null }, "claude-haiku-4-5-20251001")).toBe("gpt-4o");
    expect(tenantChatModel({ provider: "mcp_endpoint", model: null }, "claude-haiku-4-5-20251001")).toBe("default");
  });
});
