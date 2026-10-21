// E2E #5: the auditor portal fired link_my_employee_record on every page load and got a 403 (the
// auditor write block refuses its UPDATE on employees). Sign-in now only asks to link a staff
// record for logins that can have one: never for an auditor, nor for a participant / family login.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { mayLinkEmployeeRecord } from "@/lib/auth-bootstrap";

let roles: string[] = [];
const rpc = vi.fn((_fn: string) => Promise.resolve({ data: null, error: null }));

const chain = (table: string) => {
  const result = () => {
    if (table === "profiles") return { data: { id: "u-1", tenant_id: "t-1", full_name: "A", avatar_url: null }, error: null };
    if (table === "tenants") return { data: { id: "t-1", name: "T", slug: "t", plan: "business" }, error: null };
    if (table === "user_roles") return { data: roles.map((role) => ({ role })), error: null };
    return { data: [], error: null };
  };
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "limit"]) q[m] = () => q;
  q.single = () => Promise.resolve(result());
  q.maybeSingle = () => Promise.resolve(result());
  q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, bad);
  return q;
};

vi.mock("@/integrations/supabase/client", () => {
  const session = { user: { id: "u-1", user_metadata: {} }, access_token: "a", refresh_token: "r", expires_at: 0 };
  return {
    supabase: {
      auth: {
        onAuthStateChange: (cb: (e: string, s: unknown) => void) => {
          setTimeout(() => cb("SIGNED_IN", session), 0);
          return { data: { subscription: { unsubscribe: () => {} } } };
        },
        getSession: () => Promise.resolve({ data: { session } }),
        signOut: () => Promise.resolve({ error: null }),
        mfa: { getAuthenticatorAssuranceLevel: () => Promise.resolve({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null }) },
      },
      from: (table: string) => chain(table),
    },
  };
});
vi.mock("@/integrations/supabase/db", () => ({ dbUntyped: { rpc: (fn: string) => rpc(fn) } }));
vi.mock("@/lib/sentry", () => ({ setSentryUser: vi.fn() }));
vi.mock("@/lib/readonly-mode", () => ({ setReadOnlyMode: vi.fn() }));
vi.mock("@/lib/offline/auth-cache", () => ({ cacheSession: () => Promise.resolve() }));
vi.mock("@/lib/offline/cache", () => ({
  refreshAllCaches: vi.fn(), prefetchDailyShifts: vi.fn(), isAnyCacheStale: () => Promise.resolve(false),
}));

import { AuthProvider } from "@/contexts/AuthContext";

const signIn = async () => {
  render(<AuthProvider><div>app</div></AuthProvider>);
  // my_mfa_status is the last call of the bootstrap: once it ran, the link decision was made.
  await waitFor(() => expect(rpc.mock.calls.map((c) => c[0])).toContain("my_mfa_status"));
  return rpc.mock.calls.map((c) => c[0]);
};

beforeEach(() => { rpc.mockClear(); roles = []; });

describe("mayLinkEmployeeRecord", () => {
  it("refuses auditors and portal-only identities, keeps staff", () => {
    expect(mayLinkEmployeeRecord(["auditor"])).toBe(false);
    expect(mayLinkEmployeeRecord(["auditor", "viewer"])).toBe(false);
    expect(mayLinkEmployeeRecord(["client"])).toBe(false);
    expect(mayLinkEmployeeRecord(["family"])).toBe(false);
    expect(mayLinkEmployeeRecord(["client", "family"])).toBe(false);
    expect(mayLinkEmployeeRecord(["employee"])).toBe(true);
    expect(mayLinkEmployeeRecord(["manager"])).toBe(true);
    expect(mayLinkEmployeeRecord(["company_admin"])).toBe(true);
    expect(mayLinkEmployeeRecord(["client", "employee"])).toBe(true);
    // no role row yet (a just-provisioned admin): keep the link attempt, as before
    expect(mayLinkEmployeeRecord([])).toBe(true);
  });
});

describe("AuthProvider sign-in (E2E #5)", () => {
  it("does not call link_my_employee_record for an auditor", async () => {
    roles = ["auditor"];
    const calls = await signIn();
    expect(calls).not.toContain("link_my_employee_record");
  });

  it("still links a worker's login to their staff record", async () => {
    roles = ["employee"];
    const calls = await signIn();
    expect(calls).toContain("link_my_employee_record");
  });
});
