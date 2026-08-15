import { describe, it, expect } from "vitest";
import {
  validateFormSchema, validateResponse, normaliseKey, clinicalFields, MAX_FIELDS,
} from "@/lib/form-schema";

const good = {
  title: "Incident follow-up",
  description: "Captured after a reportable incident",
  fields: [
    { key: "what_happened", label: "What happened?", type: "long_text", required: true },
    { key: "when", label: "When did it occur?", type: "date", required: true },
    { key: "severity", label: "Severity", type: "single_choice", options: ["Low", "Medium", "High"] },
  ],
};

describe("normaliseKey", () => {
  it("produces snake_case ascii", () => {
    expect(normaliseKey("What happened?")).toBe("what_happened");
    expect(normaliseKey("  Client's  Name!! ")).toBe("client_s_name");
  });
  it("never starts with a non-letter", () => {
    expect(normaliseKey("1st contact")).toMatch(/^f_/);
  });
});

describe("validateFormSchema — accepts sound input", () => {
  it("returns a normalised schema", () => {
    const r = validateFormSchema(good);
    expect(r.ok).toBe(true);
    expect(r.schema?.version).toBe(1);
    expect(r.schema?.fields).toHaveLength(3);
    expect(r.schema?.fields[0].required).toBe(true);
    expect(r.schema?.fields[2].options).toEqual(["Low", "Medium", "High"]);
  });
});

// The whole point: generated JSON is untrusted input.
describe("validateFormSchema — rejects or repairs untrusted generated output", () => {
  it("rejects a non-object", () => {
    expect(validateFormSchema("a form").ok).toBe(false);
    expect(validateFormSchema(null).ok).toBe(false);
    expect(validateFormSchema([1, 2]).ok).toBe(false);
  });

  it("rejects a form with no fields", () => {
    expect(validateFormSchema({ title: "Empty", fields: [] }).ok).toBe(false);
  });

  it("rejects a form with no title", () => {
    const r = validateFormSchema({ fields: good.fields });
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toMatch(/title/i);
  });

  it("DROPS unknown properties rather than storing them", () => {
    const r = validateFormSchema({
      title: "T",
      onSubmit: "alert('x')",
      fields: [{ key: "a", label: "A", type: "short_text", script: "danger", nested: { deep: true } }],
    });
    expect(r.ok).toBe(true);
    const f = r.schema!.fields[0] as unknown as Record<string, unknown>;
    expect(f.script).toBeUndefined();
    expect(f.nested).toBeUndefined();
    expect((r.schema as unknown as Record<string, unknown>).onSubmit).toBeUndefined();
  });

  it("downgrades an unknown field type to short text instead of discarding the question", () => {
    const r = validateFormSchema({ title: "T", fields: [{ label: "Signature", type: "biometric_scan" }] });
    expect(r.ok).toBe(true);
    expect(r.schema!.fields[0].type).toBe("short_text");
    expect(r.warnings.join(" ")).toMatch(/unknown type/i);
  });

  it("downgrades a choice field that has fewer than two options", () => {
    const r = validateFormSchema({ title: "T", fields: [{ label: "Pick", type: "single_choice", options: ["only"] }] });
    expect(r.schema!.fields[0].type).toBe("short_text");
    expect(r.schema!.fields[0].options).toBeUndefined();
  });

  it("renames duplicate keys rather than letting answers overwrite each other", () => {
    const r = validateFormSchema({
      title: "T",
      fields: [{ key: "name", label: "First name" }, { key: "name", label: "Last name" }],
    });
    expect(r.ok).toBe(true);
    const keys = r.schema!.fields.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(r.warnings.join(" ")).toMatch(/duplicate key/i);
  });

  it("derives a key when the model omits one", () => {
    const r = validateFormSchema({ title: "T", fields: [{ label: "Preferred contact time" }] });
    expect(r.schema!.fields[0].key).toBe("preferred_contact_time");
  });

  it("drops malformed fields but keeps the rest", () => {
    const r = validateFormSchema({ title: "T", fields: ["nope", { label: "Kept" }, null] });
    expect(r.ok).toBe(true);
    expect(r.schema!.fields).toHaveLength(1);
  });

  it("caps runaway field counts", () => {
    const many = Array.from({ length: MAX_FIELDS + 15 }, (_, i) => ({ label: `Q${i}` }));
    const r = validateFormSchema({ title: "T", fields: many });
    expect(r.schema!.fields).toHaveLength(MAX_FIELDS);
    expect(r.warnings.join(" ")).toMatch(/Kept the first/);
  });

  it("repairs an invalid rating range instead of trusting it", () => {
    const r = validateFormSchema({ title: "T", fields: [{ label: "Score", type: "rating", min: 9, max: 2 }] });
    expect(r.schema!.fields[0].min).toBe(1);
    expect(r.schema!.fields[0].max).toBe(5);
  });
});

// A missed clinical field is the costly direction of the error, so detection does not rely on the
// model volunteering the flag.
describe("clinical detection", () => {
  it("flags clinical fields even when the model does not", () => {
    const r = validateFormSchema({
      title: "Intake",
      fields: [
        { label: "Current medications", type: "long_text" },
        { label: "Known allergies", type: "long_text" },
        { label: "Preferred name", type: "short_text" },
      ],
    });
    const flagged = clinicalFields(r.schema!).map((f) => f.key);
    expect(flagged).toContain("current_medications");
    expect(flagged).toContain("known_allergies");
    expect(flagged).not.toContain("preferred_name");
  });

  it("honours an explicit clinical flag from the model", () => {
    const r = validateFormSchema({ title: "T", fields: [{ label: "Notes", type: "long_text", clinical: true }] });
    expect(r.schema!.fields[0].clinical).toBe(true);
  });
});

describe("validateResponse", () => {
  const schema = validateFormSchema({
    title: "T",
    fields: [
      { key: "name", label: "Name", type: "short_text", required: true },
      { key: "age", label: "Age", type: "number", min: 0, max: 120 },
      { key: "email", label: "Email", type: "email" },
      { key: "sev", label: "Severity", type: "single_choice", options: ["Low", "High"] },
      { key: "tags", label: "Tags", type: "multi_choice", options: ["a", "b"] },
    ],
  }).schema!;

  it("requires required fields", () => {
    const r = validateResponse(schema, {});
    expect(r.ok).toBe(false);
    expect(r.errors.name).toBe("Required");
  });

  it("accepts a valid response", () => {
    expect(validateResponse(schema, { name: "A", age: 30, email: "a@b.com", sev: "Low", tags: ["a"] }).ok).toBe(true);
  });

  it("enforces numeric bounds", () => {
    expect(validateResponse(schema, { name: "A", age: 200 }).errors.age).toMatch(/at most/);
    expect(validateResponse(schema, { name: "A", age: -1 }).errors.age).toMatch(/at least/);
  });

  it("rejects a bad email and an option that is not on the list", () => {
    expect(validateResponse(schema, { name: "A", email: "nope" }).errors.email).toBeTruthy();
    expect(validateResponse(schema, { name: "A", sev: "Critical" }).errors.sev).toBeTruthy();
    expect(validateResponse(schema, { name: "A", tags: ["a", "zzz"] }).errors.tags).toBeTruthy();
  });

  it("ignores optional fields left blank", () => {
    expect(validateResponse(schema, { name: "A" }).ok).toBe(true);
  });
});
