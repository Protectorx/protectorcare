import { describe, expect, it } from "vitest";
import { parseCsv } from "@/pages/DataMigration";
import { formatError, validateField, MIGRATION_SAMPLES } from "@/lib/migration-samples";

describe("parseCsv", () => {
  it("parses quoted commas without shifting columns", () => {
    const input = 'name,address,phone\n"Smith, John","12 Smith St, Bondi, NSW",0400000000';
    const parsed = parseCsv(input);
    expect(parsed.headers).toEqual(["name", "address", "phone"]);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toEqual({
      name: "Smith, John",
      address: "12 Smith St, Bondi, NSW",
      phone: "0400000000",
    });
  });

  it("preserves embedded newlines and escaped quotes in quoted fields", () => {
    const input = 'name,notes\nJane,"She said ""hello""\nthen left"';
    const parsed = parseCsv(input);
    expect(parsed.rows[0].notes).toBe('She said "hello"\nthen left');
  });

  it("strips UTF-8 BOM from the first header", () => {
    const input = "\uFEFFname,email\nJohn,john@example.com";
    const parsed = parseCsv(input);
    expect(parsed.headers).toEqual(["name", "email"]);
  });
});

describe("plain-English errors", () => {
  it("formats NDIS number error with character count", () => {
    const msg = formatError("ndis_number", "too_short", "12345");
    expect(msg).toContain("9 digits");
    expect(msg).toContain("5 characters");
  });

  it("formats phone error with AU example", () => {
    const msg = formatError("phone", "phone", "not-a-phone");
    expect(msg).toContain("AU phone");
    expect(msg).toContain("0400123456");
  });

  it("formats required-field error with friendly label", () => {
    expect(formatError("full_name", "required")).toBe("Full Name is required.");
  });

  it("formats date error with DD/MM/YYYY hint", () => {
    expect(formatError("due_date", "date", "2026-31-05")).toContain("DD/MM/YYYY");
  });
});

describe("validateField", () => {
  it("accepts valid AU mobile", () => {
    expect(validateField("phone", "0400123456")).toBeNull();
    expect(validateField("phone", "+61400123456")).toBeNull();
  });
  it("rejects bad email", () => {
    expect(validateField("email", "not-an-email")).toContain("valid email");
  });
  // Nine digits starting with 43 — see NDIS_NUMBER_REGEX in client-schema.ts. These assertions
  // previously locked in a 10-digit rule that rejected every genuine participant number.
  it("requires NDIS to be 9 digits starting with 43", () => {
    expect(validateField("ndis_number", "12345")).toContain("9 digits");
    expect(validateField("ndis_number", "431234567")).toBeNull();
    // 10 digits was the old (wrong) rule — must now be rejected.
    expect(validateField("ndis_number", "4301234567")).toContain("9 digits");
    // Right length, wrong prefix.
    expect(validateField("ndis_number", "123456789")).toContain("9 digits");
  });
  it("requires DD/MM/YYYY for due_date", () => {
    expect(validateField("due_date", "2026-05-31")).toContain("DD/MM/YYYY");
    expect(validateField("due_date", "31/05/2026")).toBeNull();
  });
  it("skips empty values", () => {
    expect(validateField("email", "")).toBeNull();
  });
});

describe("CSV samples", () => {
  it("includes a DELETE-BEFORE-UPLOAD marker row first", () => {
    for (const entity of ["clients", "workers", "invoices"]) {
      const sample = MIGRATION_SAMPLES[entity];
      expect(sample.rows[0][0]).toContain("DELETE BEFORE UPLOAD");
      expect(sample.rows.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("clients sample includes external_id and ndis_number columns", () => {
    expect(MIGRATION_SAMPLES.clients.headers).toContain("external_id");
    expect(MIGRATION_SAMPLES.clients.headers).toContain("ndis_number");
  });
});
