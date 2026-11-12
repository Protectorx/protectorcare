// Task #12 round 3 (FIXES3 G1), moved into CI in round 4 (FIXES4 H3 INFO-EDGE-CI): the Basiq identity checks
// basiq-sync and basiq-connect run before any Basiq call. Pure modules, so vitest imports them directly.
import { describe, expect, it } from "vitest";
import { basiqIdentityRefusal, basiqTransactionsUrl } from "../../supabase/functions/basiq-sync/identity";
import { basiqConsentRefusal } from "../../supabase/functions/basiq-connect/identity";

const A = "tenant-a";
const B = "tenant-b";

describe("basiq-sync: basiqIdentityRefusal", () => {
  const conn = { tenant_id: A, basiq_user_id: "bu-1", connection_id: "c-1" };
  it("syncs a connection whose Basiq user the server recorded for a login of its tenant", () => {
    expect(basiqIdentityRefusal(conn, [{ tenant_id: A }])).toBeNull();
    expect(basiqIdentityRefusal(conn, [{ tenant_id: A }, { tenant_id: A }])).toBeNull();
  });
  it("refuses a Basiq user nobody recorded (a planted connection)", () => {
    expect(basiqIdentityRefusal(conn, [])).toBe("basiq_user_not_recorded");
    expect(basiqIdentityRefusal(conn, null)).toBe("basiq_user_not_recorded");
    expect(basiqIdentityRefusal(conn, undefined)).toBe("basiq_user_not_recorded");
  });
  it("refuses tenant B's Basiq user, also when A holds it too, and a tenant-less holder", () => {
    expect(basiqIdentityRefusal(conn, [{ tenant_id: B }])).toBe("basiq_user_of_another_tenant");
    expect(basiqIdentityRefusal(conn, [{ tenant_id: A }, { tenant_id: B }])).toBe("basiq_user_of_another_tenant");
    expect(basiqIdentityRefusal(conn, [{ tenant_id: B }, { tenant_id: A }])).toBe("basiq_user_of_another_tenant");
    expect(basiqIdentityRefusal(conn, [{ tenant_id: null }])).toBe("basiq_user_of_another_tenant");
  });
  it("refuses a connection missing its tenant or a Basiq id", () => {
    expect(basiqIdentityRefusal({ ...conn, basiq_user_id: null }, [{ tenant_id: A }])).toBe("missing_basiq_ids");
    expect(basiqIdentityRefusal({ ...conn, basiq_user_id: "  " }, [{ tenant_id: A }])).toBe("missing_basiq_ids");
    expect(basiqIdentityRefusal({ ...conn, connection_id: "" }, [{ tenant_id: A }])).toBe("missing_basiq_ids");
    expect(basiqIdentityRefusal({ ...conn, connection_id: " " }, [{ tenant_id: A }])).toBe("missing_basiq_ids");
    expect(basiqIdentityRefusal({ ...conn, tenant_id: null }, [{ tenant_id: null }])).toBe("missing_basiq_ids");
  });
});

describe("basiq-sync: basiqTransactionsUrl", () => {
  it("builds the legitimate request unchanged", () => {
    expect(basiqTransactionsUrl("https://x", "bu-1", "c-1"))
      .toBe("https://x/users/bu-1/transactions?filter=connection.id.eq('c-1')&limit=500");
    expect(basiqTransactionsUrl("https://x", "bu-1", "c-1", 20))
      .toBe("https://x/users/bu-1/transactions?filter=connection.id.eq('c-1')&limit=20");
  });
  it("encodes both ids so neither can break out of its place in the URL", () => {
    expect(basiqTransactionsUrl("https://x", "a/../b?c", "x') or ('1"))
      .toBe("https://x/users/a%2F..%2Fb%3Fc/transactions?filter=connection.id.eq('x)%20or%20(1')&limit=500");
    expect(basiqTransactionsUrl("https://x", "u#frag", "c&limit=9"))
      .toBe("https://x/users/u%23frag/transactions?filter=connection.id.eq('c%26limit%3D9')&limit=500");
  });
});

describe("basiq-connect: basiqConsentRefusal", () => {
  it("mints a consent token when the Basiq user is recorded only in the caller's tenant", () => {
    expect(basiqConsentRefusal(A, [{ tenant_id: A }])).toBeNull();
    expect(basiqConsentRefusal(A, [{ tenant_id: A }, { tenant_id: A }])).toBeNull();
  });
  it("refuses a Basiq user also recorded in another tenant or on a tenant-less login", () => {
    expect(basiqConsentRefusal(A, [{ tenant_id: A }, { tenant_id: B }])).toBe("basiq_identity_conflict");
    expect(basiqConsentRefusal(A, [{ tenant_id: B }, { tenant_id: A }])).toBe("basiq_identity_conflict");
    expect(basiqConsentRefusal(A, [{ tenant_id: A }, { tenant_id: null }])).toBe("basiq_identity_conflict");
  });
  it("fails closed when the reads disagree or the caller has no tenant", () => {
    expect(basiqConsentRefusal(A, [])).toBe("basiq_identity_conflict");
    expect(basiqConsentRefusal(A, null)).toBe("basiq_identity_conflict");
    expect(basiqConsentRefusal(A, undefined)).toBe("basiq_identity_conflict");
    expect(basiqConsentRefusal(null, [{ tenant_id: null }])).toBe("basiq_identity_conflict");
    expect(basiqConsentRefusal(undefined, [{ tenant_id: undefined as unknown as null }])).toBe("basiq_identity_conflict");
    expect(basiqConsentRefusal("", [{ tenant_id: "" }])).toBe("basiq_identity_conflict");
  });
});
