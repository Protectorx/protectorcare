import { describe, it, expect } from "vitest";
import {
  validateFormSchema, validateResponse, normaliseKey, clinicalFields, MAX_FIELDS,
  answersForSubmit, fillableSchema, answerText, ratingSteps, formSaveError,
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

// The same rules as the database's _form_answers_check (20261223120500_forms_capture_answers), so the
// screen refuses what the database would.
describe("validateResponse — matches the database check", () => {
  const schema = validateFormSchema({
    title: "T",
    fields: [
      { key: "summary", label: "Summary", type: "short_text", required: true },
      { key: "detail", label: "Detail", type: "long_text" },
      { key: "stars", label: "Stars", type: "rating" },
      { key: "on", label: "On", type: "date" },
      { key: "ok", label: "OK", type: "yes_no", required: true },
      { key: "ph", label: "Phone", type: "phone" },
      { key: "tags", label: "Tags", type: "multi_choice", options: ["a", "b"] },
      { key: "n", label: "N", type: "number", min: 0, max: 10 },
    ],
  }).schema!;
  const base = { summary: "x", ok: false };

  it("treats blank text as no answer, and a No as an answer", () => {
    expect(validateResponse(schema, { summary: "   ", ok: true }).errors.summary).toBe("Required");
    expect(validateResponse(schema, base).ok).toBe(true);
    expect(validateResponse(schema, { summary: "x" }).errors.ok).toBe("Required");
  });
  it("limits text length", () => {
    expect(validateResponse(schema, { ...base, summary: "a".repeat(1001) }).errors.summary).toMatch(/under 1,000/);
    expect(validateResponse(schema, { ...base, detail: "a".repeat(10000) }).ok).toBe(true);
    expect(validateResponse(schema, { ...base, detail: "a".repeat(10001) }).errors.detail).toBeTruthy();
  });
  it("wants whole ratings within 1-5 and numbers as numbers", () => {
    expect(validateResponse(schema, { ...base, stars: 2.5 }).errors.stars).toBeTruthy();
    expect(validateResponse(schema, { ...base, stars: 6 }).errors.stars).toMatch(/at most 5/);
    expect(validateResponse(schema, { ...base, stars: 4 }).ok).toBe(true);
    expect(validateResponse(schema, { ...base, n: "7" }).ok).toBe(true);
    expect(validateResponse(schema, { ...base, n: "seven" }).errors.n).toBe("Must be a number");
    expect(validateResponse(schema, { ...base, n: 11 }).errors.n).toMatch(/at most 10/);
  });
  it("wants real dates, a true/false yes-no, a sensible phone, no repeated options", () => {
    expect(validateResponse(schema, { ...base, on: "2026-02-30" }).errors.on).toBeTruthy();
    expect(validateResponse(schema, { ...base, on: "30/01/2026" }).errors.on).toBeTruthy();
    expect(validateResponse(schema, { ...base, on: "2026-02-28" }).ok).toBe(true);
    expect(validateResponse(schema, { summary: "x", ok: "yes" }).errors.ok).toBeTruthy();
    expect(validateResponse(schema, { ...base, ph: "call me" }).errors.ph).toBeTruthy();
    expect(validateResponse(schema, { ...base, ph: "+61 2 9999 0000" }).ok).toBe(true);
    expect(validateResponse(schema, { ...base, tags: ["a", "a"] }).errors.tags).toBeTruthy();
  });
});

describe("answersForSubmit", () => {
  const schema = validateFormSchema({
    title: "T",
    fields: [
      { key: "a", label: "A", type: "short_text" }, { key: "n", label: "N", type: "number" },
      { key: "m", label: "M", type: "multi_choice", options: ["x", "y"] }, { key: "b", label: "B", type: "yes_no" },
    ],
  }).schema!;
  it("sends only the form's fields, trimmed and typed, and leaves unanswered ones out", () => {
    expect(answersForSubmit(schema, { a: "  hi  ", n: "3", m: [], b: false, stray: "z" })).toEqual({ a: "hi", n: 3, b: false });
  });
});

describe("fillableSchema", () => {
  it("accepts a stored definition as it is", () => {
    const s = fillableSchema({ title: "T", fields: [{ key: "a", label: "A", type: "short_text", required: true }] });
    expect(s?.fields[0].key).toBe("a");
  });
  it("refuses a definition the validator had to repair, whose keys the database would not recognise", () => {
    expect(fillableSchema({ title: "T", fields: [{ key: "Bad Key", label: "A", type: "short_text" }] })).toBeNull();
    expect(fillableSchema({ title: "T", fields: [{ key: "a", label: "A" }, { key: "a", label: "B" }] })).toBeNull();
    expect(fillableSchema({ title: "T", fields: [] })).toBeNull();
    expect(fillableSchema(null)).toBeNull();
  });
});

describe("answerText and ratingSteps", () => {
  it("words stored answers", () => {
    const f = (type: string) => ({ key: "k", label: "K", type, required: false, clinical: false }) as never;
    expect(answerText(f("yes_no"), true)).toBe("Yes");
    expect(answerText(f("yes_no"), false)).toBe("No");
    expect(answerText(f("date"), "2026-02-28")).toBe("28/02/2026");
    expect(answerText(f("multi_choice"), ["a", "b"])).toBe("a, b");
    expect(answerText(f("short_text"), undefined)).toBe("—");
  });
  it("offers the rating's steps, 1-5 by default", () => {
    const f = (min?: number, max?: number) => ({ key: "k", label: "K", type: "rating", required: false, clinical: false, min, max }) as never;
    expect(ratingSteps(f())).toEqual([1, 2, 3, 4, 5]);
    expect(ratingSteps(f(0, 10))).toHaveLength(11);
    expect(ratingSteps(f(0, 100))).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("formSaveError", () => {
  it("words the database's refusals", () => {
    expect(formSaveError(new Error("already_sent"))).toMatch(/already waiting/);
    expect(formSaveError(new Error("answer_required"))).toMatch(/required question/);
    expect(formSaveError(new Error("something else"))).toBe("something else");
  });
});
