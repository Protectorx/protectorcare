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

/**
 * snake_case, ASCII, starts with a letter, at most 60 characters — safe as an object key and stable across
 * renames. (The database accepts exactly ^[a-z][a-z0-9_]{0,59}$.)
 */
export function normaliseKey(raw: string): string {
  const k = String(raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_{2,}/g, "_");
  if (!k) return "";
  return (/^[a-z]/.test(k) ? k : `f_${k}`).slice(0, 60).replace(/_+$/, "");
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
      // Duplicate keys would silently overwrite answers, so make it unique rather than drop the field (and
      // unique against every key already taken, including one an earlier rename produced).
      let n = i + 1;
      let uniq = "";
      do { uniq = `${key.slice(0, 59 - String(n).length)}_${n}`; n += 1; } while (seen.has(uniq));
      warnings.push(`Field "${label}": duplicate key "${key}", renamed to "${uniq}".`);
      key = uniq;
    }
    seen.add(key);

    let options: string[] | undefined;
    if (CHOICE_TYPES.includes(type)) {
      const rawOpts = Array.isArray(f.options) ? f.options : [];
      options = [...new Set(rawOpts.map((o) => asString(o)).filter(Boolean))].slice(0, MAX_OPTIONS);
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
      // A scale the screens can draw as buttons: whole numbers, at most 10 steps (the database refuses others).
      if (max <= min || !Number.isInteger(min) || !Number.isInteger(max) || max - min > 10) {
        warnings.push(`Field "${label}": rating range was invalid, reset to 1–5.`); min = 1; max = 5;
      }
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

/**
 * The longest answer each text type may hold. The database refuses anything longer
 * (_form_answers_check in 20261223120500_forms_capture_answers), so the screen says so first.
 */
export const TEXT_LIMITS: Partial<Record<FieldType, number>> = {
  short_text: 1000, long_text: 10000, email: 320, phone: 50,
};

const isEmptyAnswer = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);

const NUMBER_TEXT = /^-?[0-9]{1,12}(\.[0-9]{1,6})?$/;

function realDate(s: string): boolean {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && s >= "1900-01-01" && s <= "2200-12-31";
}

/**
 * Validate a filled-in response against its schema. Returns per-field messages, keyed by field.
 *
 * The same rules the database applies when the answers are saved: a required field must be answered
 * (blank text is not an answer, a "No" is), text within its length, numbers and ratings in range
 * (ratings whole), real dates, a yes/no a true/false, choices among the options and not repeated.
 */
export function validateResponse(
  schema: FormSchema,
  answers: Record<string, unknown>,
): { ok: boolean; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  for (const f of schema.fields) {
    const v = answers[f.key];
    if (isEmptyAnswer(v)) {
      if (f.required) errors[f.key] = "Required";
      continue;
    }

    switch (f.type) {
      case "short_text": case "long_text": case "email": case "phone": {
        if (typeof v !== "string") { errors[f.key] = "Must be text"; break; }
        const s = v.trim();
        const max = TEXT_LIMITS[f.type]!;
        if ([...s].length > max) { errors[f.key] = `Keep it under ${max.toLocaleString("en-AU")} characters`; break; }
        if (f.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) errors[f.key] = "Not a valid email address";
        if (f.type === "phone" && !/^[0-9+() .-]+$/.test(s)) errors[f.key] = "Use digits, spaces and + ( ) - only";
        break;
      }
      case "number": case "rating": {
        const n = typeof v === "number" ? v : typeof v === "string" && NUMBER_TEXT.test(v.trim()) ? Number(v.trim()) : undefined;
        if (n === undefined || !Number.isFinite(n)) { errors[f.key] = "Must be a number"; break; }
        const min = f.type === "rating" ? (f.min ?? 1) : f.min;
        const max = f.type === "rating" ? (f.max ?? 5) : f.max;
        if (f.type === "rating" && !Number.isInteger(n)) { errors[f.key] = "Pick a whole number"; break; }
        if (min !== undefined && n < min) errors[f.key] = `Must be at least ${min}`;
        else if (max !== undefined && n > max) errors[f.key] = `Must be at most ${max}`;
        else if (Math.abs(n) >= 1e12) errors[f.key] = "That number is too large";
        break;
      }
      case "date":
        if (typeof v !== "string" || !realDate(v.trim())) errors[f.key] = "Pick a real date";
        break;
      case "yes_no":
        if (typeof v !== "boolean") errors[f.key] = "Pick yes or no";
        break;
      case "single_choice":
        if (typeof v !== "string" || !(f.options ?? []).includes(v)) errors[f.key] = "Not one of the available options";
        break;
      case "multi_choice": {
        if (!Array.isArray(v)) { errors[f.key] = "Contains an unavailable option"; break; }
        const vals = v;
        if (vals.some((x) => typeof x !== "string" || !(f.options ?? []).includes(x))) errors[f.key] = "Contains an unavailable option";
        else if (new Set(vals).size !== vals.length) errors[f.key] = "An option is picked twice";
        break;
      }
    }
  }
  return { ok: Object.keys(errors).length === 0, errors };
}

/**
 * The answers as they are sent to the database: only the form's own fields, unanswered ones left out,
 * text trimmed, numbers typed as numbers. (The database stores the same shape after its own check.)
 */
export function answersForSubmit(schema: FormSchema, answers: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of schema.fields) {
    const v = answers[f.key];
    if (isEmptyAnswer(v)) continue;
    if ((f.type === "number" || f.type === "rating") && typeof v === "string" && NUMBER_TEXT.test(v.trim())) out[f.key] = Number(v.trim());
    // A choice is sent exactly as the form offers it (the database compares it with the options as stored).
    else if (typeof v === "string" && f.type !== "single_choice") out[f.key] = v.trim();
    else out[f.key] = v;
  }
  return out;
}

/** The rating scale a field offers (1 to 5 unless the form says otherwise, at most 11 steps). */
export function ratingSteps(f: FormField): number[] {
  const lo = Math.ceil(f.min ?? 1);
  const hi = Math.floor(f.max ?? 5);
  if (!(hi > lo) || hi - lo > 10) return [1, 2, 3, 4, 5];
  return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
}

/** A stored answer as one line of text, for lists of responses. */
export function answerText(f: FormField, v: unknown): string {
  if (isEmptyAnswer(v)) return "—";
  if (f.type === "yes_no") return v === true ? "Yes" : v === false ? "No" : String(v);
  if (Array.isArray(v)) return v.map(String).join(", ");
  if (f.type === "date" && typeof v === "string" && realDate(v)) {
    const [y, m, d] = v.split("-");
    return `${d}/${m}/${y}`;
  }
  return String(v);
}

const FIELD_KEY = /^[a-z][a-z0-9_]{0,59}$/;

/**
 * A form as the server hands it out (the definition stored in surveys.questions, or the copy a request or
 * response keeps), taken exactly as stored: no repairs. Null when it breaks any rule of the database's
 * _form_definition_check (1 to 100 fields; unique snake_case keys; a label and a known type; a choice with at
 * least two distinct, non-blank text options without whitespace around them; min/max numbers below 1e12 either way
 * where given, max not below min; a rating scale of whole numbers at most 10 steps wide), because answers to it
 * would be refused. Repairing it here instead would show
 * a different form from the one the database checks the answers against.
 */
export function fillableSchema(raw: { title?: unknown; description?: unknown; fields?: unknown } | null | undefined): FormSchema | null {
  if (!raw || !Array.isArray(raw.fields) || raw.fields.length === 0 || raw.fields.length > 100) return null;
  const keys = new Set<string>();
  const fields: FormField[] = [];
  const num = (v: unknown): number | undefined | null =>
    v === undefined || v === null ? undefined : typeof v === "number" && Number.isFinite(v) ? v : null;
  for (const rf of raw.fields) {
    if (!rf || typeof rf !== "object" || Array.isArray(rf)) return null;
    const f = rf as Record<string, unknown>;
    const { key, type, label } = f;
    if (typeof key !== "string" || !FIELD_KEY.test(key) || keys.has(key)) return null;
    if (typeof type !== "string" || !(FIELD_TYPES as readonly string[]).includes(type)) return null;
    if (typeof label !== "string" || !label.trim()) return null;
    if (f.required !== undefined && f.required !== null && typeof f.required !== "boolean") return null;
    let min = num(f.min);
    let max = num(f.max);
    if (min === null || max === null) return null;
    let options: string[] | undefined;
    if (CHOICE_TYPES.includes(type as FieldType)) {
      if (!Array.isArray(f.options) || f.options.length < 2
          || f.options.some((o) => typeof o !== "string" || !o.trim() || o.trim() !== o)
          || new Set(f.options).size !== f.options.length) return null;
      options = f.options as string[];
    }
    if (Math.abs(min ?? 0) >= 1e12 || Math.abs(max ?? 0) >= 1e12) return null;
    if (type === "number" && min !== undefined && max !== undefined && max < min) return null;
    if (type === "rating") {
      min = min ?? 1; max = max ?? 5;
      if (!Number.isInteger(min) || !Number.isInteger(max) || max <= min || max - min > 10) return null;
    }
    keys.add(key);
    fields.push({
      key, label: label.trim(), type: type as FieldType, required: f.required === true,
      help: typeof f.help === "string" && f.help.trim() ? f.help.trim() : undefined,
      options,
      min: type === "number" || type === "rating" ? min : undefined,
      max: type === "number" || type === "rating" ? max : undefined,
      clinical: f.clinical === true,
    });
  }
  const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : "Form";
  const description = typeof raw.description === "string" && raw.description.trim() ? raw.description.trim() : undefined;
  return { version: FORM_SCHEMA_VERSION, title, description, fields };
}

/**
 * A stored copy of a form, for showing the answers saved against it. The form as it was answered when it passes the
 * rules above; otherwise (older copies) each field as stored, its key never changed, so every answer stays under the
 * question it was given for. Null when there is nothing to show.
 */
export function displaySchema(raw: { title?: unknown; description?: unknown; fields?: unknown } | null | undefined): FormSchema | null {
  const strict = fillableSchema(raw);
  if (strict) return strict;
  if (!raw || !Array.isArray(raw.fields)) return null;
  const fields: FormField[] = [];
  for (const rf of raw.fields) {
    if (!rf || typeof rf !== "object" || Array.isArray(rf)) continue;
    const f = rf as Record<string, unknown>;
    if (typeof f.key !== "string" || !f.key) continue;
    const type = typeof f.type === "string" && (FIELD_TYPES as readonly string[]).includes(f.type) ? (f.type as FieldType) : "short_text";
    fields.push({
      key: f.key,
      label: typeof f.label === "string" && f.label.trim() ? f.label.trim() : f.key,
      type, required: f.required === true, clinical: f.clinical === true,
      options: Array.isArray(f.options) ? f.options.filter((o): o is string => typeof o === "string") : undefined,
    });
  }
  if (fields.length === 0) return null;
  const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : "Form";
  return { version: FORM_SCHEMA_VERSION, title, fields };
}

/** Plain words for the database's refusals when answers are saved or a form is sent. */
export function formSaveError(e: unknown): string {
  const msg = e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e ?? "");
  const map: Record<string, string> = {
    answer_required: "A required question has no answer.",
    answer_invalid: "One of the answers isn’t in the right form — check the highlighted questions.",
    answer_too_long: "One of the answers is too long.",
    answer_out_of_range: "A number is outside the range the form allows.",
    answer_not_an_option: "An answer isn’t one of the form’s options.",
    answer_unknown_field: "The form has changed since it was opened — reload it and try again.",
    answers_not_an_object: "The answers couldn’t be read — try again.",
    answers_too_large: "The answers are too long to save in one go.",
    form_definition_invalid: "This form can’t be filled in — ask the person who built it to check it in Forms.",
    form_not_found: "This form isn’t published any more.",
    client_not_found: "You can’t fill in forms for this client.",
    shift_not_found: "That shift isn’t one you can attach this form to.",
    not_permitted: "You don’t have permission to do this.",
    already_sent: "This form is already waiting for that person’s answer.",
    family_contact_not_found: "That family contact doesn’t have access any more.",
    message_too_long: "Keep the message under 1,000 characters.",
    invalid_due_date: "Pick a due date from today, within a year.",
    form_request_not_open: "This form has already been answered or withdrawn.",
    form_request_not_found: "This form isn’t addressed to you.",
    form_already_answered: "You’ve already answered this form — thank you.",
    form_request_cancelled: "Your provider withdrew this form, so there’s nothing to send.",
    rate_limited: "Too many forms saved in the last hour — try again later.",
    recipient_sees_another_record: "That person’s app login opens a different record, so they wouldn’t see this form there.",
  };
  return map[msg] ?? (msg || "Something went wrong — try again.");
}

/** Fields the platform treats as clinical, so a reviewer can be told before publishing. */
export const clinicalFields = (schema: FormSchema): FormField[] => schema.fields.filter((f) => f.clinical);
