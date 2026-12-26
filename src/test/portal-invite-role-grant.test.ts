// @vitest-environment node
// portal-invite (20261029130000_two_person_identity): the portal role grant can now be refused — an auditor
// login is read-only for good and can hold no other role. The function used to ignore that upsert's error,
// so an auditor's email got "invite sent" (200 ok) and a family/client record linked to — and readable by —
// the auditor login. It must report the refusal in words and put the record back as it was.
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

type Res = { data?: unknown; error?: { message: string } | null };
const { state } = vi.hoisted(() => ({
  state: {
    callerRoles: [{ role: "manager" }] as Array<{ role: string }>,
    record: null as Record<string, unknown> | null,
    roleResult: { error: null } as Res,
    undoResult: { error: null } as Res,
    existingUserId: "aud1",
    appUrl: "https://app.example.test" as string | undefined,
    tenantOpen: true as boolean,
    authCalls: [] as string[],
    ops: [] as Array<{ table: string; op: string; payload?: unknown; args?: unknown[] }>,
  },
}));

/** service-role client stub: records writes, answers reads from `state`. */
function from(table: string) {
  let op = "select";
  let payload: unknown;
  let cols: string[] = [];
  const b: Record<string, unknown> = {};
  b.select = (c = "*") => { cols = String(c).split(",").map((x) => x.trim()); return b; };
  b.eq = (...args: unknown[]) => { state.ops.push({ table, op, payload, args }); return b; };
  b.update = (p: unknown) => { op = "update"; payload = p; return b; };
  b.upsert = (p: unknown, opts: unknown) => { op = "upsert"; payload = p; state.ops.push({ table, op, payload, args: [opts] }); return b; };
  b.maybeSingle = () => b;
  b.then = (res: (v: Res) => unknown, rej?: (e: unknown) => unknown) => {
    let out: Res = { data: null, error: null };
    if (table === "user_roles" && op === "select") out = { data: state.callerRoles, error: null };
    else if (table === "user_roles" && op === "upsert") out = state.roleResult;
    else if (table === "profiles" && op === "select") out = { data: { tenant_id: "t1" }, error: null };
    else if (op === "select") {
      // Only the columns asked for, as PostgREST would answer.
      const rec = state.record;
      out = { data: rec && Object.fromEntries(Object.entries(rec).filter(([k]) => cols.includes("*") || cols.includes(k))), error: null };
    }
    else if (op === "update" && (table === "family_portal_users" || table === "clients")) {
      const updates = state.ops.filter((o) => o.table === table && o.op === "update").length;
      out = updates >= 2 ? state.undoResult : { error: null };
    }
    return Promise.resolve(out).then(res, rej);
  };
  return b;
}

vi.mock("https://esm.sh/@supabase/supabase-js@2.49.1", () => ({
  createClient: () => ({
    from,
    // SEC6: the organisation's subscription (read-only or closed refuses before any write)
    rpc: async (fn: string) => (fn === "tenant_access_open" ? { data: state.tenantOpen, error: null } : { data: null, error: { message: `unexpected rpc ${fn}` } }),
    auth: {
      getUser: async () => ({ data: { user: { id: "staff1" } }, error: null }),
      admin: {
        inviteUserByEmail: async () => {
          state.authCalls.push("inviteUserByEmail");
          return { data: null, error: { message: "A user with this email address has already been registered" } };
        },
        listUsers: async () => {
          state.authCalls.push("listUsers");
          return { data: { users: [{ id: state.existingUserId, email: String(state.record?.email ?? "") }] }, error: null };
        },
      },
    },
  }),
}));

const FN_PATH = "../../supabase/functions/portal-invite/index.ts";
let handler: (req: Request) => Promise<Response>;

beforeEach(async () => {
  state.callerRoles = [{ role: "manager" }];
  state.roleResult = { error: null };
  state.undoResult = { error: null };
  state.tenantOpen = true;
  state.existingUserId = "aud1";
  state.appUrl = "https://app.example.test";
  state.authCalls = [];
  state.ops = [];
  vi.spyOn(console, "error").mockImplementation(() => {}); // the function logs each refusal
  vi.stubGlobal("Deno", {
    env: { get: (k: string) => ({ SUPABASE_URL: "http://sb", SUPABASE_SERVICE_ROLE_KEY: "srv", SUPABASE_ANON_KEY: "anon", APP_URL: state.appUrl } as Record<string, string | undefined>)[k] },
    serve: (h: typeof handler) => { handler = h; },
  });
  vi.resetModules();
  // A non-literal specifier keeps tsc (tsconfig.app.json) out of the Deno module, which imports from a URL.
  await import(/* @vite-ignore */ FN_PATH);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const call = (body: Record<string, unknown>) =>
  handler(new Request("http://fn/portal-invite", {
    method: "POST", headers: { Authorization: "Bearer user-jwt", "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));

const recordUpdates = (table: string) =>
  state.ops.filter((o) => o.table === table && o.op === "update").map((o) => o.payload as Record<string, unknown>);

describe("portal-invite — an organisation whose subscription has ended invites no one (SEC6)", () => {
  it("answers 403 organisation_read_only before any record, role or login is touched", async () => {
    state.tenantOpen = false;
    state.record = { id: "f1", tenant_id: "t1", email: "ivy@audit.example", name: "Ivy", user_id: null, is_active: false, verified_at: null };
    const res = await call({ record_id: "f1" });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("organisation_read_only");
    expect(state.ops.filter((o) => o.op !== "select")).toEqual([]);
    expect(state.authCalls).toEqual([]);
  });
});

describe("portal-invite — the portal role grant is checked", () => {
  it("family: an auditor login is refused in words and the record is put back", async () => {
    state.record = { id: "f1", tenant_id: "t1", email: "ivy@audit.example", name: "Ivy", user_id: null, is_active: false, verified_at: null };
    state.roleResult = { error: { message: "auditor_login_cannot_hold_role" } };
    const res = await call({ record_id: "f1" });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.ok).toBeUndefined();
    expect(body.error).toBe("auditor_login_cannot_hold_role");
    expect(body.detail).toMatch(/ivy@audit\.example belongs to an auditor login.*The record was left as it was\./);
    const ups = recordUpdates("family_portal_users");
    expect(ups[0]).toMatchObject({ user_id: "aud1", is_active: true });
    expect(ups[1]).toEqual({ user_id: null, is_active: false, verified_at: null });
  });

  it("client: a refused grant restores the previous link and portal-removal mark", async () => {
    state.record = { id: "c1", tenant_id: "t1", email: "ivy@audit.example", name: "Ivy", user_id: null, portal_access_removed_at: "2026-10-01T00:00:00Z" };
    state.roleResult = { error: { message: "auditor_login_cannot_hold_role" } };
    const res = await call({ kind: "client", record_id: "c1" });
    expect(res.status).toBe(409);
    const ups = recordUpdates("clients");
    expect(ups[0]).toMatchObject({ user_id: "aud1", portal_access_removed_at: null });
    expect(ups[1]).toEqual({ user_id: null, portal_access_removed_at: "2026-10-01T00:00:00Z" });
  });

  it("any other refusal is a failure too, with the reason", async () => {
    state.record = { id: "f1", tenant_id: "t1", email: "ivy@audit.example", name: "Ivy", user_id: null, is_active: false, verified_at: null };
    state.roleResult = { error: { message: "permission denied for table user_roles" } };
    const res = await call({ record_id: "f1" });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("role_not_granted");
    expect(body.detail).toMatch(/was found, but their portal access could not be set up \(permission denied for table user_roles\)/);
    expect(recordUpdates("family_portal_users")).toHaveLength(2);
  });

  // A record linked to this login before the invite (e.g. a family member linked before the login became an
  // auditor account): no new invite is sent, and putting the record back keeps that link and its state —
  // a refused grant must not unlink or deactivate a record it found linked.
  it("family: a record already linked to the invited login keeps its link and state on a refusal", async () => {
    state.record = {
      id: "f1", tenant_id: "t1", email: "ivy@audit.example", name: "Ivy",
      user_id: "aud1", is_active: true, verified_at: "2026-09-01T00:00:00Z",
    };
    state.existingUserId = "someone-else"; // would be picked up only if the function looked the login up again
    state.roleResult = { error: { message: "auditor_login_cannot_hold_role" } };
    const res = await call({ record_id: "f1" });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("auditor_login_cannot_hold_role");
    expect(body.detail).toMatch(/The record was left as it was\./);
    expect(state.authCalls).toEqual([]);
    const roleUpsert = state.ops.find((o) => o.table === "user_roles" && o.op === "upsert");
    expect(roleUpsert?.payload).toEqual({ user_id: "aud1", role: "family" });
    const ups = recordUpdates("family_portal_users");
    expect(ups).toHaveLength(2);
    expect(ups[0]).toMatchObject({ user_id: "aud1", is_active: true });
    expect(ups[1]).toEqual({ user_id: "aud1", is_active: true, verified_at: "2026-09-01T00:00:00Z" });
  });

  it("client: a record already linked to the invited login keeps its link on any other refusal", async () => {
    state.record = { id: "c1", tenant_id: "t1", email: "cal@client.example", name: "Cal", user_id: "cli1", portal_access_removed_at: null };
    state.existingUserId = "someone-else";
    state.roleResult = { error: { message: "permission denied for table user_roles" } };
    const res = await call({ kind: "client", record_id: "c1" });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("role_not_granted");
    expect(body.detail).toMatch(/cal@client\.example was found, but their portal access could not be set up .*The record was left as it was\./);
    expect(state.authCalls).toEqual([]);
    const ups = recordUpdates("clients");
    expect(ups).toHaveLength(2);
    expect(ups[0]).toMatchObject({ user_id: "cli1", portal_access_removed_at: null });
    expect(ups[1]).toEqual({ user_id: "cli1", portal_access_removed_at: null });
  });

  it("says the record is still linked when putting it back fails", async () => {
    state.record = { id: "f1", tenant_id: "t1", email: "ivy@audit.example", name: "Ivy", user_id: null, is_active: false, verified_at: null };
    state.roleResult = { error: { message: "auditor_login_cannot_hold_role" } };
    state.undoResult = { error: { message: "timeout" } };
    const body = await (await call({ record_id: "f1" })).json();
    expect(body.detail).toMatch(/still linked to that login \(undoing the link failed: timeout\)/);
  });

  it("without APP_URL (board task CFG2) it refuses before inviting anyone or touching the record", async () => {
    state.record = { id: "f1", tenant_id: "t1", email: "fay@family.example", name: "Fay", user_id: null, is_active: false, verified_at: null };
    state.appUrl = undefined;
    const res = await call({ record_id: "f1" });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("app_url_not_configured");
    expect(state.authCalls).toEqual([]);
    expect(state.ops.filter((o) => o.op !== "select")).toEqual([]);
    // the marketing site is no stand-in
    state.appUrl = "https://prtcas.com.au";
    const again = await call({ record_id: "f1" });
    expect(again.status).toBe(500);
    expect((await again.json()).error).toBe("app_url_not_configured");
    expect(state.authCalls).toEqual([]);
  });

  it("a granted role still answers ok and leaves the link in place", async () => {
    state.record = { id: "f1", tenant_id: "t1", email: "fay@family.example", name: "Fay", user_id: null, is_active: false, verified_at: null };
    state.existingUserId = "fam1";
    const res = await call({ record_id: "f1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, user_id: "fam1", kind: "family" });
    const roleUpsert = state.ops.find((o) => o.table === "user_roles" && o.op === "upsert");
    expect(roleUpsert?.payload).toEqual({ user_id: "fam1", role: "family" });
    expect(recordUpdates("family_portal_users")).toHaveLength(1);
  });
});
