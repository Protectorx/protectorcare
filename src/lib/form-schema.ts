// The form-definition contract, and the validator that stands between an AI and the database.
//
// WHY A VALIDATOR IS THE POINT. These schemas are produced by a language model from a free-text
// prompt. Generated JSON is untrusted input: it can invent field types, emit duplicate or empty keys,
// produce a choice field with no choices, or nest arbitrary structure. Persisting it unchecked would
// mean the renderer is the first thing to discover the problem — in front of a user, mid-form.
// validateFormSchema is therefore whitelist-based: unknown properties are DROPPED rather than passed
// through, and anything that cannot be repaired is rejected with a reason.
//
// The shape is stored in surveys.questions. `surveys` already existed with exactly the right columns
// (title, description, questions jsonb, is_published, status) but nothing ever read or wrote them, so
// this defines the contract rather than inventing a parallel table.

export const FORM_SCHEMA_VERSION = 1 as const;

export const FIELD_TYPES = [
  "short_text", "long_text", "number", "date", "yes_no",
  "single_choice", "multi_choice", "rating", "email", "phone",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

const CHOICE_TYPES: FieldType[] = ["single_choice", "multi_choice"];

export interface FormField {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  help?: string;
  options?: string[];
  min?: number;
  max?: number;
  /** Captures clinical information — medication, diagnosis, allergy and the like. */
  clinical: boolean;
}

export interface FormSchema {
  version: typeof FORM_SCHEMA_VERSION;
  title: string;
  description?: string;
  fields: FormField[];
}

export interface ValidationResult {
  ok: boolean;
  schema: FormSchema | null;
  errors: string[];
  /** Non-fatal repairs applied, so the operator can see what was changed on their behalf. */
  warnings: string[];
}

export const MAX_FIELDS = 60;
const MAX_OPTIONS = 30;

/** Words that suggest a field captures clinical information, so it can be flagged for careful handling. */
const CLINICAL_HINTS = [
  "medication", "medicine", "dose", "dosage", "diagnos", "allerg", "condition",
  "prescri", "clinical", "symptom", "treatment", "gp ", "doctor", "practitioner",
  "seizure", "epilep", "diabet", "mental health", "behaviour support", "prn",
];

const looksClinical = (label: string, key: string): boolean => {
  const hay = `${label} ${key}`.toLowerCase();
  return CLINICAL_HINTS.some((h) => hay.includes(h));
};

/** snake_case, ASCII, starts with a letter — safe as an object key and stable across renames. */
export function normaliseKey(raw: string): string {
  return String(raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_{2,}/g, "_")
    .slice(0, 60)
    .replace(/^([^a-z])/, "f_$1");
}

const asString = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const asBool = (v: unknown): boolean => v === true || v === "true";
const asNumber = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Validate and sanitise a candidate schema. Never throws — callers get a result they can show.
 *
 * Whitelist semantics: only known field properties survive. A model that adds `"onSubmit": "..."` or
 * nests a sub-form gets that silently dropped rather than stored.
 */
export function validateFormSchema(raw: unknown): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, schema: null, errors: ["The generated form was not an object."], warnings };
  }
  const obj = raw as Record<string, unknown>;

  const title = asString(obj.title);
  if (!title) errors.push("The form has no title.");

  const rawFields = obj.fields;
  if (!Array.isArray(rawFields) || rawFields.length === 0) {
    errors.push("The form has no fields.");
    return { ok: false, schema: null, errors, warnings };
  }
  if (rawFields.length > MAX_FIELDS) {
    warnings.push(`Kept the first ${MAX_FIELDS} of ${rawFields.length} fields.`);
  }

  const seen = new Set<string>();
  const fields: FormField[] = [];

  for (const [i, rf] of rawFields.slice(0, MAX_FIELDS).entries()) {
    if (rf === null || typeof rf !== "object" || Array.isArray(rf)) {
      warnings.push(`Dropped field ${i + 1}: not an object.`);
      continue;
    }
    const f = rf as Record<string, unknown>;

    const label = asString(f.label) || asString(f.question) || asString(f.name);
    if (!label) { warnings.push(`Dropped field ${i + 1}: no label.`); continue; }

    let type = asString(f.type).toLowerCase() as FieldType;
    if (!FIELD_TYPES.includes(type)) {
      // A wrong type is recoverable — default to free text rather than discarding the question.
      warnings.push(`Field "${label}": unknown type "${asString(f.type) || "(none)"}", treated as short text.`);
      type = "short_text";
    }

    let key = normaliseKey(asString(f.key) || label);
    if (!key) { warnings.push(`Dropped field ${i + 1}: key could not be derived.`); continue; }
    if (seen.has(key)) {
      // Duplicate keys would silently overwrite answers, so make it unique rather than drop the field.
      const uniq = `${key}_${i + 1}`.slice(0, 60);
      warnings.push(`Field "${label}": duplicate key "${key}", renamed to "${uniq}".`);
      key = uniq;
    }
    seen.add(key);

    let options: string[] | undefined;
    if (CHOICE_TYPES.includes(type)) {
      const rawOpts = Array.isArray(f.options) ? f.options : [];
      options = rawOpts.map((o) => asString(o)).filter(Boolean).slice(0, MAX_OPTIONS);
      // A choice field with fewer than two options is not a choice.
      if (options.length < 2) {
        warnings.push(`Field "${label}": a ${type} needs at least two options, treated as short text.`);
        type = "short_text";
        options = undefined;
      }
    }

    let min = asNumber(f.min);
    let max = asNumber(f.max);
    if (type === "rating") {
      min = min ?? 1;
      max = max ?? 5;
      if (max <= min) { warnings.push(`Field "${label}": rating range was invalid, reset to 1–5.`); min = 1; max = 5; }
    } else if (type !== "number") {
      min = undefined; max = undefined;
    } else if (min !== undefined && max !== undefined && max < min) {
      warnings.push(`Field "${label}": max was below min, both cleared.`);
      min = undefined; max = undefined;
    }

    fields.push({
      key,
      label: label.slice(0, 300),
      type,
      required: asBool(f.required),
      help: asString(f.help) ? asString(f.help).slice(0, 500) : undefined,
      options,
      min,
      max,
      // Trust the model's own flag if set, but detect it independently too — a missed clinical field
      // is the costly direction of the error.
      clinical: asBool(f.clinical) || looksClinical(label, key),
    });
  }

  if (fields.length === 0) errors.push("No usable fields survived validation.");
  if (errors.length > 0) return { ok: false, schema: null, errors, warnings };

  return {
    ok: true,
    errors,
    warnings,
    schema: {
      version: FORM_SCHEMA_VERSION,
      title: title.slice(0, 200),
      description: asString(obj.description).slice(0, 1000) || undefined,
      fields,
    },
  };
}

/** Validate a filled-in response against its schema. Returns per-field messages, keyed by field. */
export function validateResponse(
  schema: FormSchema,
  answers: Record<string, unknown>,
): { ok: boolean; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  for (const f of schema.fields) {
    const v = answers[f.key];
    const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

    if (f.required && empty) { errors[f.key] = "Required"; continue; }
    if (empty) continue;

    if (f.type === "number" || f.type === "rating") {
      const n = asNumber(v);
      if (n === undefined) { errors[f.key] = "Must be a number"; continue; }
      if (f.min !== undefined && n < f.min) errors[f.key] = `Must be at least ${f.min}`;
      if (f.max !== undefined && n > f.max) errors[f.key] = `Must be at most ${f.max}`;
    }
    if (f.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v))) {
      errors[f.key] = "Not a valid email address";
    }
    if (f.type === "single_choice" && f.options && !f.options.includes(String(v))) {
      errors[f.key] = "Not one of the available options";
    }
    if (f.type === "multi_choice" && f.options) {
      const vals = Array.isArray(v) ? v.map(String) : [String(v)];
      if (vals.some((x) => !f.options!.includes(x))) errors[f.key] = "Contains an unavailable option";
    }
  }
  return { ok: Object.keys(errors).length === 0, errors };
}

/** Fields the platform treats as clinical, so a reviewer can be told before publishing. */
export const clinicalFields = (schema: FormSchema): FormField[] => schema.fields.filter((f) => f.clinical);
