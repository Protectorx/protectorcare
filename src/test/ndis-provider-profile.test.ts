// M04: the NDIA bulk claim file's RegistrationNumber and ABN come from the organisation's own NDIS registration
// (tenant_registrations, program 'ndis') and its ABN (tenants.abn). loadProviderProfile used to read
// compliance_business_profiles by a tenant_id column that table does not have, so both came back blank.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Res = { data: unknown; error: { message: string } | null };
let tables: Record<string, Res>;
let calls: Array<{ table: string; method: string; args: unknown[] }>;
function chain(table: string) {
  const c: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "not", "order", "limit", "in", "or", "lte", "gte"]) {
    c[m] = (...args: unknown[]) => { calls.push({ table, method: m, args }); return c; };
  }
  const res = () => tables[table] ?? { data: null, error: null };
  c.maybeSingle = () => { calls.push({ table, method: "maybeSingle", args: [] }); return Promise.resolve(res()); };
  c.single = c.maybeSingle;
  c.then = (ok: (r: Res) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(res()).then(ok, bad);
  return c;
}
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: (t: string) => chain(t), rpc: vi.fn() } }));
vi.mock("@/integrations/supabase/db", () => ({ dbUntyped: { from: (t: string) => chain(t) }, dbRpc: vi.fn() }));

import { loadProviderProfile } from "@/lib/ndis-claim-repo";
import {
  bulkRowFromClaim, generateBulkCsv, validateClaimRow, NDIA_BULK_COLUMNS, type PriceGuideMap,
} from "@/lib/ndis-bulk-claim";

beforeEach(() => { tables = {}; calls = []; });

describe("loadProviderProfile", () => {
  it("reads the organisation's verified NDIS registration number and its ABN, as digits", async () => {
    tables.tenant_registrations = { data: { registration_number: " 4050-012 345 " }, error: null };
    tables.tenants = { data: { abn: "51 824 753 556" }, error: null };
    expect(await loadProviderProfile("t1")).toEqual({ registrationNumber: "4050012345", abn: "51824753556" });
    expect(calls).toContainEqual({ table: "tenant_registrations", method: "eq", args: ["tenant_id", "t1"] });
    expect(calls).toContainEqual({ table: "tenant_registrations", method: "eq", args: ["program", "ndis"] });
    // only a registration that is registered AND verified: a pending declaration's number never reaches a file
    expect(calls).toContainEqual({ table: "tenant_registrations", method: "eq", args: ["status", "registered"] });
    expect(calls).toContainEqual({ table: "tenant_registrations", method: "not", args: ["verified_at", "is", null] });
    expect(calls).toContainEqual({ table: "tenants", method: "eq", args: ["id", "t1"] });
  });

  it("never reads the compliance-pack business profiles, which have no tenant", async () => {
    tables.compliance_business_profiles = { data: { ndis_provider_no: "WRONG", abn: "WRONG" }, error: null };
    tables.tenant_registrations = { data: { registration_number: "4050012345" }, error: null };
    tables.tenants = { data: { abn: "51824753556" }, error: null };
    expect(await loadProviderProfile("t1")).toEqual({ registrationNumber: "4050012345", abn: "51824753556" });
    expect(calls.some((c) => c.table === "compliance_business_profiles")).toBe(false);
  });

  it("is blank, not an error, when the organisation has not recorded them", async () => {
    tables.tenant_registrations = { data: null, error: null };
    tables.tenants = { data: { abn: null }, error: null };
    expect(await loadProviderProfile("t1")).toEqual({ registrationNumber: "", abn: "" });
  });

  it("throws when either read fails, so no file is built from a failed lookup", async () => {
    tables.tenant_registrations = { data: null, error: { message: "permission denied" } };
    tables.tenants = { data: { abn: "51824753556" }, error: null };
    await expect(loadProviderProfile("t1")).rejects.toThrow("Couldn't read your organisation's NDIS registration: permission denied");
    tables.tenant_registrations = { data: { registration_number: "4050012345" }, error: null };
    tables.tenants = { data: null, error: { message: "timeout" } };
    await expect(loadProviderProfile("t1")).rejects.toThrow("Couldn't read your organisation's ABN: timeout");
  });
});

const priceGuide: PriceGuideMap = new Map([
  ["01_011_0107_1_1", { priceNational: 67.56, priceRemote: 94.58, priceVeryRemote: 101.34, unit: "H" }],
]);

function draft(over: Record<string, unknown> = {}) {
  return {
    id: "c1", client_id: "p1", support_item_number: "01_011_0107_1_1", quantity: 2, hours: 2, unit_price: 67.56,
    claim_date: "2026-12-10", supports_delivered_from: "2026-12-10", supports_delivered_to: "2026-12-10",
    gst_code: "P2", claim_type: null, cancellation_reason: null, registration_number: null, abn: null,
    pricing_region: "national", ...over,
  };
}

function csvColumn(csv: string, name: string): string[] {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  const cells = (l: string) => l.split(",").map((c) => c.replace(/^"|"$/g, ""));
  const i = cells(header).indexOf(name);
  if (i < 0) throw new Error(`no column ${name}`);
  return lines.map((l) => cells(l)[i]);
}

describe("the bulk claim file carries the organisation's registration number and ABN", () => {
  it("on every row, from the profile", async () => {
    tables.tenant_registrations = { data: { registration_number: "4050012345" }, error: null };
    tables.tenants = { data: { abn: "51 824 753 556" }, error: null };
    const profile = await loadProviderProfile("t1");
    const rows = [draft(), draft({ id: "c2" })].map((c, i) => bulkRowFromClaim(c, {
      registrationNumber: profile.registrationNumber, abn: profile.abn, ndisNumber: "430000001", claimReference: `CLM-${i}`,
    }));
    for (const r of rows) expect(validateClaimRow(r, priceGuide).valid).toBe(true);
    const csv = generateBulkCsv(rows);
    expect(NDIA_BULK_COLUMNS[0]).toBe("RegistrationNumber");
    expect(csvColumn(csv, "RegistrationNumber")).toEqual(["4050012345", "4050012345"]);
    expect(csvColumn(csv, "ABN of Support Provider")).toEqual(["51824753556", "51824753556"]);
  });

  it("a claim exported before carries the organisation's current values, not the ones stamped on it", () => {
    for (const stamped of [{ registration_number: "4050099999", abn: "53 004 085 616" }, { registration_number: "", abn: "" }]) {
      const r = bulkRowFromClaim(draft(stamped), {
        registrationNumber: "4050012345", abn: "51824753556", ndisNumber: "430000001", claimReference: "CLM-1",
      });
      expect(r.registrationNumber).toBe("4050012345");
      expect(r.abn).toBe("51824753556");
    }
  });

  it("writes an ABN given with spaces as digits only (plan managers' files pass the provider's ABN as stored)", () => {
    const r = bulkRowFromClaim(draft(), {
      registrationNumber: "4050012345", abn: "51824753556", ndisNumber: "430000001", claimReference: "CLM-1",
    });
    expect(csvColumn(generateBulkCsv([{ ...r, abn: "51 824 753 556" }]), "ABN of Support Provider")).toEqual(["51824753556"]);
  });

  it("writes the registration number as digits only", () => {
    const r = bulkRowFromClaim(draft(), {
      registrationNumber: "4050 012-345", abn: "51824753556", ndisNumber: "430000001", claimReference: "CLM-1",
    });
    expect(csvColumn(generateBulkCsv([r]), "RegistrationNumber")).toEqual(["4050012345"]);
  });
});

describe("validation of the two provider fields", () => {
  const row = (over: Record<string, unknown>) => bulkRowFromClaim(draft(), {
    registrationNumber: "4050012345", abn: "51824753556", ndisNumber: "430000001", claimReference: "CLM-1", ...over,
  });

  it("a missing registration number stops the row and says where to add it", () => {
    const res = validateClaimRow(row({ registrationNumber: "  " }), priceGuide);
    expect(res.valid).toBe(false);
    expect(res.errors).toContainEqual({
      field: "RegistrationNumber",
      message: "RegistrationNumber is required: add your organisation's NDIS registration number under Admin, Registration",
    });
  });

  it("a registration number that is not an NDIA provider number stops the row", () => {
    for (const bad of ["ABC1234567", "3050012345", "4050O12345", "4051", "40500123456"]) {
      const res = validateClaimRow(row({ registrationNumber: bad }), priceGuide);
      expect(res.valid).toBe(false);
      expect(res.errors.map((e) => e.message)).toContain(
        "RegistrationNumber must be your NDIA provider number, 9 or 10 digits starting 405: correct it under Admin, Registration");
    }
    // separators are not a mistake: they are stripped
    expect(validateClaimRow(row({ registrationNumber: "4050 012-345" }), priceGuide).valid).toBe(true);
  });

  it("an ABN that fails the ATO check stops the row", () => {
    const res = validateClaimRow(row({ abn: "51824753557" }), priceGuide);
    expect(res.valid).toBe(false);
    expect(res.errors.map((e) => e.field)).toContain("ABN");
  });

  it("a blank ABN is allowed (the column is optional in the file)", () => {
    expect(validateClaimRow(row({ abn: "" }), priceGuide).valid).toBe(true);
  });
});
