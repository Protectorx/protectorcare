// Network-level replay contract for the Rust PostgREST-compatible facade. No live environment is required:
// the real supabase-js PostgREST client sends HTTP requests to this deterministic fetch implementation.
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

vi.mock("dexie", async () => {
  const m = await import("./helpers/fake-dexie");
  return { default: m.default, Dexie: m.default };
});
vi.mock("@/lib/offline/auth-cache", () => ({ refreshOnlineSession: async () => true }));
vi.mock("@/lib/offline/owner", () => ({
  asSession: (token: string) => ({ Authorization: `Bearer ${token}` }),
  getSessionIdentity: async () => ({ uid: "user-a", token: "rust-access-token" }),
  recordDeviceUser: async () => {},
  startOwnerTracking: () => {},
}));
vi.mock("@/integrations/supabase/client", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://rust.local", "test-anon-key", {
    global: { fetch: (input: any, init?: any) => rustFetch(input, init) },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return {
    supabase: {
      from: client.from.bind(client),
      rpc: client.rpc.bind(client),
      storage: client.storage,
    },
  };
});

import type FakeDexie from "./helpers/fake-dexie";
import { offlineDb } from "@/lib/offline/db";
import { processSyncQueue } from "@/lib/offline/sync-engine";

type Row = Record<string, unknown>;
type RecordedRequest = { method: string; path: string; authorization: string | null };

const fake = offlineDb as unknown as FakeDexie;
const state = {
  rows: new Map<string, Row>(),
  requests: [] as RecordedRequest[],
  loseNextPost: false,
  refuse: false,
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function rustFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
  const method = String(init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
  const headers = new Headers(init?.headers ?? (typeof input === "object" && "headers" in input ? input.headers : undefined));
  const authorization = headers.get("Authorization");
  state.requests.push({ method, path: `${url.pathname}${url.search}`, authorization });

  if (authorization !== "Bearer rust-access-token") {
    return json(401, { code: "PGRST301", message: "JWT expired" });
  }
  if (url.pathname !== "/rest/v1/client_notes") return json(404, { message: "not found" });

  if (method === "POST") {
    const payload = JSON.parse(String(init?.body)) as Row;
    if (state.refuse) return json(403, { code: "42501", message: "new row violates row-level security policy" });
    const id = String(payload.id);
    if (state.rows.has(id)) {
      return json(409, { code: "23505", message: "duplicate key value violates unique constraint" });
    }
    state.rows.set(id, payload);
    if (state.loseNextPost) {
      state.loseNextPost = false;
      throw new TypeError("simulated response loss after commit");
    }
    return json(201, payload);
  }

  if (method === "GET") {
    const id = url.searchParams.get("id")?.replace(/^eq\./, "");
    const row = id ? state.rows.get(id) : undefined;
    return json(200, row ? [row] : []);
  }
  return json(405, { message: "method not allowed" });
}

async function queueNote(content = "queued offline") {
  await offlineDb.syncQueue.add({
    temp_id: "note-temp",
    table: "client_notes",
    action: "insert",
    payload: { id: "note-stable-id", tenant_id: "tenant-1", client_id: "client-1", content },
    owner_user_id: "user-a",
    created_at: "2026-12-27T00:00:00.000Z",
    status: "pending",
    retries: 0,
    max_retries: 10,
  });
}

beforeAll(() => {
  if (typeof navigator === "undefined") {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
  } else {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
  }
});

beforeEach(async () => {
  state.rows.clear();
  state.requests = [];
  state.loseNextPost = false;
  state.refuse = false;
  await fake.resetAll();
});

describe("Rust-facade HTTP replay", () => {
  it("recovers an insert committed before its response was lost, without writing it twice", async () => {
    await queueNote();
    state.loseNextPost = true;

    expect(await processSyncQueue()).toEqual({ synced: 0, failed: 1 });
    expect((await offlineDb.syncQueue.toArray())[0].status).toBe("failed");
    expect(state.rows.size).toBe(1);

    expect(await processSyncQueue()).toEqual({ synced: 1, failed: 0 });
    const [item] = await offlineDb.syncQueue.toArray();
    expect([item.status, item.server_id, item.retries]).toEqual(["synced", "note-stable-id", 1]);
    expect(state.rows.size).toBe(1);
    expect(state.requests.map((r) => r.method)).toEqual(["POST", "POST", "GET"]);
    expect(state.requests.every((r) => r.authorization === "Bearer rust-access-token")).toBe(true);
  });

  it("does not accept a duplicate id whose server row contains different data", async () => {
    state.rows.set("note-stable-id", {
      id: "note-stable-id", tenant_id: "tenant-1", client_id: "client-1", content: "different server data",
    });
    await queueNote("local change");

    expect(await processSyncQueue()).toEqual({ synced: 0, failed: 1 });
    const [item] = await offlineDb.syncQueue.toArray();
    expect(item.status).toBe("failed");
    expect(item.last_error).toContain("duplicate key");
    expect(state.rows.get("note-stable-id")?.content).toBe("different server data");
    expect(state.requests.map((r) => r.method)).toEqual(["POST", "GET"]);
  });

  it("keeps a permanently refused write visible and queued", async () => {
    await queueNote();
    state.refuse = true;

    await processSyncQueue();
    await processSyncQueue();
    const [item] = await offlineDb.syncQueue.toArray();
    expect([item.status, item.retries]).toEqual(["failed", 2]);
    expect(item.last_error).toContain("row-level security");
    expect(state.rows.size).toBe(0);
    expect(state.requests.map((r) => r.method)).toEqual(["POST", "POST"]);
  });
});
