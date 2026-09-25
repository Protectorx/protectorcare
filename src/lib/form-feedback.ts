// Shared feedback for Create / Save actions.
//
// Three jobs, kept deliberately small so every dialog in the app can use them the same way:
//   1. validateRequired(values, rules)  → { field: "human message" } for inline errors
//   2. reportSaveError(error, { entity }) → maps Supabase / Postgres / Edge / network failures to a
//      sentence a coordinator can act on, toasts it, and returns it
//   3. reportSaveSuccess(entity, verb)   → the matching success toast
//
// Plus the a11y glue (fieldA11y / errorId) so an input carries aria-invalid + aria-describedby that
// points at the <p id="…-error"> rendered under it.
//
// This file is framework-light on purpose: plain TypeScript, no JSX, so it can be unit-tested
// without a DOM and used from react-hook-form forms and useState forms alike.

import { NDIS_NUMBER_RE } from "@/lib/ndis-number";
import { toast } from "sonner";
import { READ_ONLY_MESSAGE } from "@/lib/readonly-mode";
import { isValidAbn as isValidAbnStrict } from "@/lib/abn";

// ---------------------------------------------------------------------------------------------
// 1. Field validation
// ---------------------------------------------------------------------------------------------

export type FieldKind =
  | "text"
  | "email"
  | "phone"      // Australian mobile / landline / 13-1300-1800
  | "date"       // YYYY-MM-DD (or anything Date can parse)
  | "datetime"   // YYYY-MM-DDTHH:MM
  | "time"       // HH:MM
  | "number"     // finite number; >= 0 unless `min` is given
  | "integer"    // whole number; >= 0 unless `min` is given
  | "postcode"   // 4 digits
  | "ndis"       // 9 digits starting with 43 (same rule as the claim validator)
  | "abn"        // 11 digits with a valid ABN checksum
  | "url";

export interface FieldRule<T extends object = Record<string, unknown>> {
  /** Human label used in messages. Defaults to a prettified key ("plan_start_date" → "Plan start date"). */
  label?: string;
  required?: boolean;
  kind?: FieldKind;
  /** Numbers: minimum value. Defaults to 0 for number/integer kinds. */
  min?: number;
  /** Numbers: maximum value. */
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: RegExp;
  patternMessage?: string;
  /** Dates: must be on/after this other field (e.g. end date notBefore start date). */
  notBefore?: keyof T & string;
  /** Dates: must be on/before this other field. */
  notAfter?: keyof T & string;
  /** Dates: must not be in the future (date of birth, incident time). */
  past?: boolean;
  /** Dates: must not be in the past (a booking, a plan end). */
  future?: boolean;
  /** Restrict to a known set (a Select whose value is still "" or a stale option). */
  oneOf?: readonly string[];
  /** Escape hatch. Return a message to fail, anything falsy to pass. Runs after the built-in checks. */
  validate?: (value: unknown, values: T) => string | null | undefined | false;
}

export type FieldRules<T extends object = Record<string, unknown>> = Partial<Record<keyof T & string, FieldRule<T>>>;

/** Field key → first human-readable problem with it. Empty object means the form is valid. */
export type FieldErrors = Record<string, string>;

const ACRONYMS: Record<string, string> = {
  id: "ID", ndis: "NDIS", abn: "ABN", acn: "ACN", tfn: "TFN", gst: "GST", url: "URL", abn_number: "ABN",
  dob: "Date of birth", sms: "SMS", api: "API", sil: "SIL", sda: "SDA", rn: "RN", bsb: "BSB",
};

/** "plan_start_date" / "planStartDate" → "Plan start date"; "client_id" → "Client". */
export function humaniseKey(key: string): string {
  const words = String(key ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  // "client_id" reads better as "Client" than "Client ID" when it's a foreign-key select.
  if (words.length > 1 && words[words.length - 1] === "id") words.pop();
  const out = words.map((w) => ACRONYMS[w] ?? w).join(" ");
  return out ? out.charAt(0).toUpperCase() + out.slice(1) : "This field";
}

/** "Date of birth" → "date of birth" but "NDIS number" stays — acronyms keep their case mid-sentence. */
const decap = (s: string): string => {
  const [first = "", ...rest] = s.split(" ");
  const keep = first.length > 1 && first === first.toUpperCase();
  return [keep ? first : first.toLowerCase(), ...rest].join(" ");
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// Mobile 04xx, landline 02/03/07/08 (with or without +61), and 13 / 1300 / 1800 numbers.
const AU_PHONE_RE = /^(?:(?:\+?61|0)[2-478]\d{8}|1[38]00\d{6}|13\d{4})$/;
const POSTCODE_RE = /^\d{4}$/;
const NDIS_RE = NDIS_NUMBER_RE;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;

export function isValidEmail(v: string): boolean {
  return EMAIL_RE.test(v.trim());
}

export function isValidAuPhone(v: string): boolean {
  const digits = v.replace(/[\s\-().]/g, "");
  return AU_PHONE_RE.test(digits);
}

// One ABN rule for the whole app (src/lib/abn.ts: ATO modulus-89, rejects the leading zero the
// ATO never issues). This used to carry its own laxer copy, so `kind: "abn"` and the provider
// approval gate could disagree about the same number.
export function isValidAbn(v: string): boolean {
  return isValidAbnStrict(v);
}

/**
 * Timestamp for a date-ish value, or null when it isn't a real date. Strict for the
 * YYYY-MM-DD[THH:MM] shapes our inputs produce (rejects 2024-02-30), lenient otherwise.
 */
export function parseDateValue(v: unknown): number | null {
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.getTime() : null;
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const [, y, mo, d, hh = "0", mm = "0", ss = "0"] = m;
    const dt = new Date(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mm), Number(ss));
    const ok =
      dt.getFullYear() === Number(y) && dt.getMonth() === Number(mo) - 1 && dt.getDate() === Number(d) &&
      Number(hh) < 24 && Number(mm) < 60 && Number(ss) < 60;
    return ok ? dt.getTime() : null;
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

export function isBlank(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === "string") return v.trim() === "";
  if (typeof v === "number") return Number.isNaN(v);
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

function toNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const s = v.trim().replace(/^\$/, "").replace(/,/g, "");
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Validate a flat form object against per-field rules. Returns the first problem per field, keyed
 * by field name, so the result can be spread straight into inline error rendering.
 *
 *   const errs = validateRequired(form, {
 *     client_id: { required: true, label: "Client" },
 *     start_date: { required: true, kind: "date" },
 *     end_date: { required: true, kind: "date", notBefore: "start_date" },
 *     amount: { required: true, kind: "number", min: 0.01 },
 *   });
 */
export function validateRequired<T extends object>(values: T, rules: FieldRules<T>): FieldErrors {
  const errors: FieldErrors = {};
  const get = (k: string) => (values as Record<string, unknown>)[k];

  for (const key of Object.keys(rules) as (keyof T & string)[]) {
    const rule = rules[key];
    if (!rule) continue;
    const label = rule.label ?? humaniseKey(key);
    const raw = get(key);

    if (isBlank(raw)) {
      if (rule.required) errors[key] = `${label} is required`;
      continue;
    }

    const str = typeof raw === "string" ? raw.trim() : String(raw);
    let problem: string | null = null;

    switch (rule.kind) {
      case "email":
        if (!isValidEmail(str)) problem = "Enter a valid email address";
        break;
      case "phone":
        if (!isValidAuPhone(str)) problem = "Enter a valid Australian phone number (e.g. 0412 345 678)";
        break;
      case "postcode":
        if (!POSTCODE_RE.test(str)) problem = "Postcode must be 4 digits";
        break;
      case "ndis":
        if (!NDIS_RE.test(str.replace(/[\s-]/g, ""))) problem = "NDIS number must be 9 digits starting with 43";
        break;
      case "abn":
        if (!isValidAbn(str)) problem = "Enter a valid 11-digit ABN";
        break;
      case "url":
        try { new URL(str); } catch { problem = "Enter a valid URL (including https://)"; }
        break;
      case "time":
        if (!TIME_RE.test(str)) problem = "Enter a valid time (HH:MM)";
        break;
      case "date":
      case "datetime": {
        const t = parseDateValue(raw);
        if (t === null) {
          problem = rule.kind === "datetime" ? "Enter a valid date and time" : "Enter a valid date";
          break;
        }
        const now = Date.now();
        if (rule.past && t > now) problem = `${label} cannot be in the future`;
        else if (rule.future && t < now - 24 * 3600 * 1000) problem = `${label} cannot be in the past`;
        else if (rule.notBefore) {
          const other = parseDateValue(get(rule.notBefore));
          if (other !== null && t < other) {
            const otherLabel = rules[rule.notBefore]?.label ?? humaniseKey(rule.notBefore);
            problem = `${label} must be on or after ${otherLabel.toLowerCase()}`;
          }
        }
        if (!problem && rule.notAfter) {
          const other = parseDateValue(get(rule.notAfter));
          if (other !== null && t > other) {
            const otherLabel = rules[rule.notAfter]?.label ?? humaniseKey(rule.notAfter);
            problem = `${label} must be on or before ${otherLabel.toLowerCase()}`;
          }
        }
        break;
      }
      case "number":
      case "integer": {
        const n = toNumber(raw);
        if (n === null) { problem = "Enter a valid number"; break; }
        if (rule.kind === "integer" && !Number.isInteger(n)) { problem = `${label} must be a whole number`; break; }
        const min = rule.min ?? 0;
        if (n < min) problem = min === 0 ? `${label} cannot be negative` : `${label} must be at least ${min}`;
        else if (rule.max !== undefined && n > rule.max) problem = `${label} must be no more than ${rule.max}`;
        break;
      }
      default:
        break;
    }

    if (!problem && rule.kind !== "number" && rule.kind !== "integer") {
      if (rule.min !== undefined && toNumber(raw) !== null && (toNumber(raw) as number) < rule.min) {
        problem = `${label} must be at least ${rule.min}`;
      } else if (rule.max !== undefined && toNumber(raw) !== null && (toNumber(raw) as number) > rule.max) {
        problem = `${label} must be no more than ${rule.max}`;
      }
    }
    if (!problem && rule.minLength !== undefined && str.length < rule.minLength) {
      problem = `${label} must be at least ${rule.minLength} characters`;
    }
    if (!problem && rule.maxLength !== undefined && str.length > rule.maxLength) {
      problem = `${label} must be ${rule.maxLength} characters or fewer`;
    }
    if (!problem && rule.oneOf && !rule.oneOf.includes(str)) {
      problem = `Choose a valid ${decap(label)}`;
    }
    if (!problem && rule.pattern && !rule.pattern.test(str)) {
      problem = rule.patternMessage ?? `${label} is not in the right format`;
    }
    if (!problem && rule.validate) {
      const custom = rule.validate(raw, values);
      if (custom) problem = custom;
    }

    if (problem) errors[key] = problem;
  }
  return errors;
}

export function hasErrors(errors: FieldErrors | null | undefined): boolean {
  return !!errors && Object.keys(errors).length > 0;
}

export function firstError(errors: FieldErrors | null | undefined): string | undefined {
  if (!errors) return undefined;
  const k = Object.keys(errors)[0];
  return k ? errors[k] : undefined;
}

/** Collapse a zod SafeParse failure into FieldErrors (first issue per top-level path). */
export function fieldErrorsFromZod(issues: ReadonlyArray<{ path: ReadonlyArray<string | number>; message: string }>): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of issues) {
    const key = issue.path[0] !== undefined ? String(issue.path[0]) : "_form";
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

/**
 * Toast the validation outcome so a long dialog can't fail silently below the fold.
 * Returns the toasted message, or null when there was nothing to report.
 */
export function reportFieldErrors(errors: FieldErrors | null | undefined): string | null {
  if (!hasErrors(errors)) return null;
  const keys = Object.keys(errors!);
  const msg = keys.length === 1 ? errors![keys[0]] : `Please fix the ${keys.length} highlighted fields`;
  toast.error(msg);
  return msg;
}

// ---------------------------------------------------------------------------------------------
// a11y glue
// ---------------------------------------------------------------------------------------------

export function errorId(id: string): string {
  return `${id}-error`;
}

/**
 * Props to spread onto an Input / Textarea / SelectTrigger so screen readers announce the error
 * rendered under it. Works with our FieldErrors and with react-hook-form's `{ message }` objects.
 *
 *   <Input id="client-name" {...fieldA11y(errors, "name", "client-name")} />
 *   {errors.name && <p id={errorId("client-name")} className="text-xs text-destructive mt-1">{errors.name}</p>}
 */
export function fieldA11y(
  errors: Record<string, unknown> | null | undefined,
  key: string,
  id: string = key,
): { id: string; "aria-invalid": true | undefined; "aria-describedby": string | undefined } {
  const raw = errors?.[key];
  const message = typeof raw === "string" ? raw : (raw as { message?: unknown } | undefined)?.message;
  const invalid = !!message;
  return {
    id,
    "aria-invalid": invalid ? true : undefined,
    "aria-describedby": invalid ? errorId(id) : undefined,
  };
}

// ---------------------------------------------------------------------------------------------
// 2. Save-error mapping
// ---------------------------------------------------------------------------------------------

export interface SaveErrorOptions {
  /** Noun for messages — "client", "care plan". Defaults to "record". */
  entity?: string;
  /** Verb for permission / generic messages — "create", "save", "delete". Defaults to "save". */
  verb?: string;
  /** Replaces the generic fallback sentence when nothing more specific applies. */
  fallback?: string;
}

interface AnyError {
  name?: unknown;
  message?: unknown;
  code?: unknown;
  details?: unknown;
  hint?: unknown;
  status?: unknown;
  statusCode?: unknown;
  context?: unknown;
  body?: unknown;
  error?: unknown;
  error_description?: unknown;
  issues?: unknown;
  __isAuthError?: unknown;
}

const NETWORK_RE = /failed to fetch|network ?error|load failed|fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|network request failed|connection (?:refused|reset|closed)|the internet connection appears to be offline/i;
const SESSION_RE = /jwt expired|invalid jwt|jwt malformed|refresh_token_not_found|invalid refresh token|session (?:has )?expired|not authenticated|auth session missing/i;
// Messages that are clearly raw database / transport text, not something to show verbatim.
const RAW_TEXT_RE = /relation "|column "|violates|constraint|PGRST\d+|syntax error|\{"|schema cache|\bat\s+\S+\.(ts|js):\d+|invalid input syntax|type "[a-z_]+"/i;

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const cap = (s: string): string => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

function columnFromDetails(details: string): string | null {
  // Key (email)=(x@y.z) already exists.  |  Key (tenant_id, code)=(…) …
  const m = details.match(/Key \(([^)]+)\)=/);
  if (!m) return null;
  const cols = m[1].split(",").map((c) => c.trim()).filter((c) => c && c !== "tenant_id");
  return cols[cols.length - 1] ?? null;
}

function columnFromConstraint(msg: string): string | null {
  // duplicate key value violates unique constraint "clients_email_key" / "…_ndis_number_idx"
  const m = msg.match(/constraint "([^"]+)"/);
  if (!m) return null;
  const name = m[1].replace(/_(?:key|idx|unique|uq|uidx)$/i, "").replace(/^(?:idx|uq|uniq|unique)_/i, "");
  const parts = name.split("_");
  // Drop a leading table name when it looks like one ("clients_email" → "email"), keep the rest.
  return parts.length > 1 ? parts.slice(1).join("_") : parts[0] || null;
}

function tableFromMessage(msg: string, details: string): string | null {
  // 'Key (id)=(…) is still referenced from table "client_shifts".' names the dependant table directly;
  // otherwise it is the LAST 'on table "…"' in the message (the first is the table being deleted from).
  const ref = details.match(/from table "([^"]+)"/);
  if (ref) return ref[1];
  const all = [...msg.matchAll(/on table "([^"]+)"/g)];
  if (all.length) return all[all.length - 1][1];
  const rel = msg.match(/relation "([^"]+)"/);
  return rel ? rel[1] : null;
}

function nounFromTable(table: string): string {
  return decap(humaniseKey(table.replace(/^(?:ndis|public)\./, ""))).replace(/s$/, "");
}

function mapPostgresCode(code: string, msg: string, details: string, entity: string, verb: string): string | null {
  const entityCap = cap(entity);
  switch (code) {
    case "23505": { // unique_violation
      const col = columnFromDetails(details) ?? columnFromConstraint(msg);
      return col
        ? `A ${entity} with this ${decap(humaniseKey(col))} already exists.`
        : `A ${entity} like this already exists.`;
    }
    case "23503": { // foreign_key_violation
      if (/is still referenced|update or delete on table/i.test(msg + details)) {
        const tbl = tableFromMessage(msg, details);
        return tbl
          ? `This ${entity} is still used by ${decap(humaniseKey(tbl))} records and can't be removed.`
          : `This ${entity} is still in use elsewhere and can't be removed.`;
      }
      const col = columnFromDetails(details);
      const tbl = details.match(/in table "([^"]+)"/)?.[1];
      const what = col ? decap(humaniseKey(col)) : tbl ? nounFromTable(tbl) : "linked record";
      return `The selected ${what} no longer exists (or you can't access it). Refresh and choose again.`;
    }
    case "23502": { // not_null_violation
      const col = msg.match(/null value in column "([^"]+)"/)?.[1];
      return col ? `${humaniseKey(col)} is required.` : `A required field is missing.`;
    }
    case "23514": { // check_violation
      const c = msg.match(/check constraint "([^"]+)"/)?.[1];
      return c
        ? `A value is outside what's allowed (rule: ${humaniseKey(c).toLowerCase()}).`
        : `A value is outside what's allowed for this ${entity}.`;
    }
    case "23P01": // exclusion_violation
      return `This ${entity} overlaps with an existing one.`;
    case "23000":
      return `This ${entity} conflicts with an existing record.`;
    case "22P02": { // invalid_text_representation
      const type = msg.match(/for type ([a-z_ ]+)/i)?.[1]?.trim();
      if (type === "uuid") return `A required selection is missing — choose an option from every dropdown.`;
      if (type && /int|numeric|double|real|decimal/.test(type)) return `Enter a valid number.`;
      if (type && /date|time/.test(type)) return `Enter a valid date.`;
      if (type === "boolean") return `Enter yes or no.`;
      return `One of the values has the wrong format.`;
    }
    case "22001": { // string_data_right_truncation
      const n = msg.match(/\((\d+)\)/)?.[1];
      return n ? `One of the values is too long (max ${n} characters).` : `One of the values is too long.`;
    }
    case "22003":
      return `A number is too large to store.`;
    case "22007":
    case "22008":
      return `Enter a valid date.`;
    case "42501": // insufficient_privilege (RLS / GRANT)
      return `You don't have permission to ${verb} this ${entity}. Ask an administrator for access.`;
    case "42703": { // undefined_column
      const col = msg.match(/column "?([\w.]+)"?/)?.[1];
      return `This form is out of date${col ? ` (unknown field "${col}")` : ""}. Refresh the page; if it persists, contact support.`;
    }
    case "42P01": { // undefined_table
      const tbl = msg.match(/relation "([^"]+)"/)?.[1];
      return `This feature isn't set up yet${tbl ? ` (missing "${tbl}")` : ""} — contact support.`;
    }
    case "42883": // undefined_function
      return `This feature isn't set up yet (missing database function) — contact support.`;
    case "40001":
    case "40P01":
      return `Another change collided with yours — please try again.`;
    case "57014":
      return `The request took too long — please try again.`;
    case "53300":
      return `The server is busy — try again in a moment.`;
    case "P0001": // raise_exception from a trigger — those messages are written for people.
      return msg && !RAW_TEXT_RE.test(msg) ? cap(msg) : `${entityCap} was rejected by a business rule.`;
    case "PGRST116": // .single() with 0 or >1 rows
      return `That ${entity} was not found — it may have been deleted or you may not have access.`;
    case "PGRST204": {
      const col = msg.match(/'([^']+)' column/)?.[1] ?? msg.match(/column "?([\w.]+)"?/)?.[1];
      return `This form is out of date${col ? ` (unknown field "${col}")` : ""}. Refresh the page; if it persists, contact support.`;
    }
    case "PGRST301":
    case "PGRST302":
      return `Your session has expired — sign in again.`;
    case "PGRST100":
    case "PGRST102":
      return `The request was malformed — refresh the page and try again.`;
    default:
      if (/^08/.test(code)) return `We couldn't reach the database — check your connection and try again.`;
      return null;
  }
}

function mapHttpStatus(status: number, entity: string, verb: string): string | null {
  if (status === 401) return `Your session has expired — sign in again.`;
  if (status === 403) return `You don't have permission to ${verb} this ${entity}. Ask an administrator for access.`;
  if (status === 404) return `That ${entity} was not found — it may have been deleted.`;
  if (status === 409) return `A ${entity} like this already exists.`;
  if (status === 413) return `That's too large to upload — try a smaller file.`;
  if (status === 429) return `Too many requests — wait a moment and try again.`;
  if (status >= 500) return `The server hit an error — please try again in a moment.`;
  return null;
}

function mapStorageMessage(msg: string): string | null {
  if (/resource already exists/i.test(msg)) return `A file with that name already exists — rename it and try again.`;
  if (/mime type .* is not supported|invalid mime/i.test(msg)) return `That file type isn't allowed here.`;
  if (/exceeded the maximum allowed size|payload too large|too large/i.test(msg)) return `That file is too large to upload.`;
  if (/bucket not found/i.test(msg)) return `The file store isn't set up yet — contact support.`;
  if (/object not found/i.test(msg)) return `That file no longer exists.`;
  return null;
}

function mapAuthMessage(msg: string): string | null {
  if (/user already registered|already been registered|email.*already/i.test(msg)) return `An account with this email already exists.`;
  if (/invalid login credentials/i.test(msg)) return `The email or password is incorrect.`;
  if (/email not confirmed/i.test(msg)) return `Confirm your email address before continuing.`;
  if (/password should be|password is too weak|weak password/i.test(msg)) return `Choose a stronger password.`;
  if (/rate limit|too many requests/i.test(msg)) return `Too many attempts — wait a moment and try again.`;
  if (SESSION_RE.test(msg)) return `Your session has expired — sign in again.`;
  return null;
}

/** Best-effort read of an edge-function error body from the object we were handed (sync). */
function edgeBodyMessage(e: AnyError): { message: string | null; code: string | null } {
  const candidates: unknown[] = [e.body, e.context, e.error];
  for (const c of candidates) {
    if (!c || typeof c !== "object") continue;
    if (typeof (c as Response).json === "function" && typeof (c as Response).status === "number") continue; // a Response — async only
    const b = c as Record<string, unknown>;
    const m = str(b.error ?? b.message ?? b.msg ?? b.detail ?? b.error_description);
    const code = str(b.code) || null;
    if (m) return { message: m, code };
  }
  if (typeof e.error === "string" && e.error) return { message: e.error, code: null };
  return { message: null, code: null };
}

/**
 * Map an error thrown by a save to a sentence for people. Pure — no toast. Handles PostgrestError
 * ({ code, message, details, hint }), RLS / GRANT denials, unique / FK / check / not-null
 * violations, invalid UUID / number / date input, edge-function failures (FunctionsHttpError with a
 * JSON body already attached, FunctionsFetchError), Supabase Auth and Storage errors, plain network
 * failures, read-only mode, zod errors, and thrown Error/string messages.
 */
export function describeSaveError(error: unknown, opts: SaveErrorOptions = {}): string {
  const entity = (opts.entity ?? "record").trim() || "record";
  const verb = (opts.verb ?? "save").trim() || "save";
  const generic = opts.fallback ?? `Couldn't ${verb} the ${entity}. Please try again.`;

  if (error === null || error === undefined) return generic;
  if (typeof error === "string") return describeSaveError({ message: error }, opts);

  const e = error as AnyError;
  const name = str(e.name);
  const message = str(e.message);
  const details = str(e.details);
  const hint = str(e.hint);
  const code = str(e.code);
  const status = typeof e.status === "number" ? e.status : Number(e.statusCode ?? e.status) || 0;

  // Read-only (auditor) mode — this message is already the right one.
  if (message === READ_ONLY_MESSAGE) return message;

  // zod
  if (Array.isArray(e.issues) && e.issues.length) {
    const first = e.issues[0] as { message?: unknown };
    const m = str(first?.message);
    if (m) return m;
  }

  // Offline / transport
  if (typeof navigator !== "undefined" && navigator && navigator.onLine === false) {
    return `You're offline — reconnect and try again.`;
  }
  if (name === "FunctionsFetchError" || name === "AbortError" || NETWORK_RE.test(message)) {
    return `We couldn't reach the server — check your connection and try again.`;
  }

  // Edge functions: the real reason is in the response body, not `.message`.
  if (name === "FunctionsHttpError" || name === "FunctionsRelayError") {
    const body = edgeBodyMessage(e);
    if (body.message) {
      const nested = describeSaveError({ message: body.message, code: body.code ?? undefined }, opts);
      return nested === generic ? cap(body.message) : nested;
    }
    const ctxStatus = typeof (e.context as { status?: unknown } | undefined)?.status === "number"
      ? (e.context as { status: number }).status
      : status;
    return mapHttpStatus(ctxStatus, entity, verb) ?? `The server rejected the request. Please try again.`;
  }

  // Auth
  if (e.__isAuthError || /^Auth(?:Api|Retryable|Session|Weak|Unknown)?Error$/.test(name)) {
    return mapAuthMessage(message) ?? (message && !RAW_TEXT_RE.test(message) ? cap(message) : generic);
  }

  // Session
  if (SESSION_RE.test(message)) return `Your session has expired — sign in again.`;

  // Storage (its phrasing is distinctive, and "already exists" would otherwise read as a unique violation)
  const storage = mapStorageMessage(message || str(e.error));
  if (storage) return storage;

  // Postgres / PostgREST by code, then by message shape when no code was attached.
  if (code) {
    const mapped = mapPostgresCode(code, message, details, entity, verb);
    if (mapped) return mapped;
  }
  const inferred =
    /duplicate key value|already exists/i.test(message) ? "23505"
    : /violates foreign key constraint/i.test(message) ? "23503"
    : /violates not-null constraint|null value in column/i.test(message) ? "23502"
    : /violates check constraint/i.test(message) ? "23514"
    : /row-level security|permission denied/i.test(message) ? "42501"
    : /invalid input syntax/i.test(message) ? "22P02"
    : /value too long for type/i.test(message) ? "22001"
    : /does not exist/i.test(message) && /column/i.test(message) ? "42703"
    : /does not exist/i.test(message) && /relation/i.test(message) ? "42P01"
    : /schema cache/i.test(message) ? "PGRST204"
    : null;
  if (inferred) {
    const mapped = mapPostgresCode(inferred, message, details, entity, verb);
    if (mapped) return mapped;
  }

  // Module-action throttle
  if (/rate-limited|rate limited/i.test(message)) return `You're doing that too quickly — wait a moment and try again.`;

  // Plain HTTP status
  if (status) {
    const mapped = mapHttpStatus(status, entity, verb);
    if (mapped) return mapped;
  }

  // A thrown Error with a sentence written for people — show it (with the hint when Postgres gave one).
  const text = message || str(e.error_description) || str(e.error);
  if (text && !RAW_TEXT_RE.test(text)) {
    return hint && !RAW_TEXT_RE.test(hint) ? `${cap(text)} ${hint}` : cap(text);
  }
  return generic;
}

/** Reads the JSON/text body off a FunctionsHttpError's Response `context` (async; never throws). */
export async function readEdgeErrorBody(error: unknown): Promise<{ message: string | null; code: string | null }> {
  const ctx = (error as AnyError | null)?.context as Response | undefined;
  if (!ctx || typeof ctx !== "object" || typeof ctx.clone !== "function") return { message: null, code: null };
  try {
    const cloned = ctx.clone();
    const text = await cloned.text();
    if (!text) return { message: null, code: null };
    try {
      const j = JSON.parse(text) as Record<string, unknown>;
      const m = str(j.error ?? j.message ?? j.msg ?? j.detail ?? j.error_description);
      return { message: m || null, code: str(j.code) || null };
    } catch {
      return { message: text.length <= 300 ? text : null, code: null };
    }
  } catch {
    return { message: null, code: null };
  }
}

/**
 * Toast a friendly message for a failed create/save and return it. Sync — safe in `onError`.
 * When the error is an edge-function failure whose body hasn't been read yet, the toast is shown
 * immediately with the best available text and refined in place once the body arrives.
 */
export function reportSaveError(error: unknown, opts: SaveErrorOptions = {}): string {
  const message = describeSaveError(error, opts);
  const id = `save-error-${opts.entity ?? "record"}`;
  toast.error(message, { id });
  if (import.meta.env?.DEV) console.error("[form-feedback] save failed:", error);

  const e = error as AnyError | null;
  if (e && str(e.name) === "FunctionsHttpError" && !edgeBodyMessage(e).message) {
    void readEdgeErrorBody(e).then((body) => {
      if (!body.message) return;
      const refined = describeSaveError({ message: body.message, code: body.code ?? undefined }, opts);
      const fallback = opts.fallback ?? `Couldn't ${opts.verb ?? "save"} the ${opts.entity ?? "record"}. Please try again.`;
      toast.error(refined === fallback ? cap(body.message) : refined, { id });
    });
  }
  return message;
}

// ---------------------------------------------------------------------------------------------
// 3. Success
// ---------------------------------------------------------------------------------------------

export type SuccessVerb =
  | "created" | "saved" | "updated" | "deleted" | "removed" | "sent" | "submitted"
  | "approved" | "rejected" | "uploaded" | "archived" | "restored" | (string & {});

/** toast.success("Client created") — returns the message. */
export function reportSaveSuccess(entity: string, verb: SuccessVerb = "saved", opts?: { description?: string }): string {
  const message = `${cap(entity.trim())} ${verb}`;
  toast.success(message, opts?.description ? { description: opts.description } : undefined);
  return message;
}
