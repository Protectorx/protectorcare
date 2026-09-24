import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

import { toast } from "sonner";
import { READ_ONLY_MESSAGE } from "@/lib/readonly-mode";
import {
  validateRequired,
  describeSaveError,
  reportSaveError,
  reportSaveSuccess,
  reportFieldErrors,
  fieldA11y,
  errorId,
  humaniseKey,
  hasErrors,
  firstError,
  fieldErrorsFromZod,
  isValidAuPhone,
  isValidAbn,
  parseDateValue,
} from "@/lib/form-feedback";

const toastError = toast.error as unknown as ReturnType<typeof vi.fn>;
const toastSuccess = toast.success as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  toastError.mockClear();
  toastSuccess.mockClear();
});

// ─────────────────────────────────────────────────────────────────────────────
// validateRequired
// ─────────────────────────────────────────────────────────────────────────────

describe("validateRequired", () => {
  it("flags blank required fields with a humanised label", () => {
    const errs = validateRequired(
      { client_id: "", name: "   ", plan_start_date: undefined as unknown as string },
      { client_id: { required: true }, name: { required: true }, plan_start_date: { required: true } },
    );
    expect(errs).toEqual({
      client_id: "Client is required",
      name: "Name is required",
      plan_start_date: "Plan start date is required",
    });
  });

  it("uses an explicit label when given", () => {
    expect(validateRequired({ client_id: "" }, { client_id: { required: true, label: "Participant" } }))
      .toEqual({ client_id: "Participant is required" });
  });

  it("lets optional fields stay blank and returns an empty map when valid", () => {
    const errs = validateRequired(
      { email: "", phone: null, amount: undefined },
      { email: { kind: "email" }, phone: { kind: "phone" }, amount: { kind: "number" } },
    );
    expect(errs).toEqual({});
    expect(hasErrors(errs)).toBe(false);
    expect(firstError(errs)).toBeUndefined();
  });

  it("validates email addresses", () => {
    expect(validateRequired({ email: "bob" }, { email: { kind: "email" } })).toEqual({ email: "Enter a valid email address" });
    expect(validateRequired({ email: "bob@example.com" }, { email: { kind: "email" } })).toEqual({});
  });

  it("validates Australian phone numbers in the shapes people actually type", () => {
    for (const ok of ["0412 345 678", "+61 412 345 678", "(02) 9876 5432", "0298765432", "1300 123 456", "13 11 14"]) {
      expect(isValidAuPhone(ok), ok).toBe(true);
    }
    for (const bad of ["12345", "0912345678", "041234567", "phone"]) {
      expect(isValidAuPhone(bad), bad).toBe(false);
    }
    expect(validateRequired({ phone: "12345" }, { phone: { kind: "phone" } }))
      .toEqual({ phone: "Enter a valid Australian phone number (e.g. 0412 345 678)" });
  });

  it("rejects impossible calendar dates and unparseable strings", () => {
    expect(parseDateValue("2024-02-29")).not.toBeNull();
    expect(parseDateValue("2024-02-30")).toBeNull();
    expect(parseDateValue("2024-13-01")).toBeNull();
    expect(validateRequired({ d: "2024-02-30" }, { d: { kind: "date" } })).toEqual({ d: "Enter a valid date" });
    expect(validateRequired({ d: "not a date" }, { d: { kind: "date" } })).toEqual({ d: "Enter a valid date" });
    expect(validateRequired({ d: "2024-02-29" }, { d: { kind: "date" } })).toEqual({});
    expect(validateRequired({ d: "2024-02-29T25:00" }, { d: { kind: "datetime" } })).toEqual({ d: "Enter a valid date and time" });
  });

  it("orders date ranges with notBefore / notAfter", () => {
    const rules = { start_date: { required: true, kind: "date" }, end_date: { required: true, kind: "date", notBefore: "start_date" } } as const;
    expect(validateRequired({ start_date: "2026-03-10", end_date: "2026-03-01" }, rules))
      .toEqual({ end_date: "End date must be on or after start date" });
    expect(validateRequired({ start_date: "2026-03-01", end_date: "2026-03-01" }, rules)).toEqual({});
    expect(validateRequired(
      { start: "2026-03-10", end: "2026-03-01" },
      { start: { kind: "date", notAfter: "end", label: "From" }, end: { kind: "date", label: "To" } },
    )).toEqual({ start: "From must be on or before to" });
  });

  it("enforces past / future dates", () => {
    expect(validateRequired({ date_of_birth: "2999-01-01" }, { date_of_birth: { kind: "date", past: true } }))
      .toEqual({ date_of_birth: "Date of birth cannot be in the future" });
    expect(validateRequired({ plan_end_date: "2000-01-01" }, { plan_end_date: { kind: "date", future: true } }))
      .toEqual({ plan_end_date: "Plan end date cannot be in the past" });
  });

  it("validates numbers, including currency-formatted strings and bounds", () => {
    expect(validateRequired({ amount: "-5" }, { amount: { kind: "number" } })).toEqual({ amount: "Amount cannot be negative" });
    expect(validateRequired({ amount: "abc" }, { amount: { kind: "number" } })).toEqual({ amount: "Enter a valid number" });
    expect(validateRequired({ amount: "$1,200.50" }, { amount: { kind: "number" } })).toEqual({});
    expect(validateRequired({ amount: "0" }, { amount: { kind: "number", min: 0.01 } })).toEqual({ amount: "Amount must be at least 0.01" });
    expect(validateRequired({ pct: "101" }, { pct: { kind: "number", max: 100 } })).toEqual({ pct: "Pct must be no more than 100" });
    expect(validateRequired({ duration: "1.5" }, { duration: { kind: "integer" } })).toEqual({ duration: "Duration must be a whole number" });
    expect(validateRequired({ duration: 30 }, { duration: { kind: "integer", min: 1 } })).toEqual({});
  });

  it("validates postcode, NDIS number, ABN, URL and time", () => {
    expect(validateRequired({ zip: "20000" }, { zip: { kind: "postcode" } })).toEqual({ zip: "Postcode must be 4 digits" });
    expect(validateRequired({ zip: "2000" }, { zip: { kind: "postcode" } })).toEqual({});
    expect(validateRequired({ n: "1234567890" }, { n: { kind: "ndis" } })).toEqual({ n: "NDIS number must be 9 digits starting with 43" });
    expect(validateRequired({ n: "431234567" }, { n: { kind: "ndis" } })).toEqual({});
    expect(isValidAbn("51 824 753 556")).toBe(true);
    expect(isValidAbn("51 824 753 557")).toBe(false);
    expect(validateRequired({ abn: "123" }, { abn: { kind: "abn" } })).toEqual({ abn: "Enter a valid 11-digit ABN" });
    expect(validateRequired({ u: "example" }, { u: { kind: "url" } })).toEqual({ u: "Enter a valid URL (including https://)" });
    expect(validateRequired({ u: "https://example.com" }, { u: { kind: "url" } })).toEqual({});
    expect(validateRequired({ t: "25:00" }, { t: { kind: "time" } })).toEqual({ t: "Enter a valid time (HH:MM)" });
    expect(validateRequired({ t: "09:30" }, { t: { kind: "time" } })).toEqual({});
  });

  it("supports length, oneOf, pattern and custom validators", () => {
    expect(validateRequired({ description: "ab" }, { description: { minLength: 3 } }))
      .toEqual({ description: "Description must be at least 3 characters" });
    expect(validateRequired({ code: "toolong" }, { code: { maxLength: 4 } }))
      .toEqual({ code: "Code must be 4 characters or fewer" });
    expect(validateRequired({ status: "bogus" }, { status: { oneOf: ["active", "inactive"] } }))
      .toEqual({ status: "Choose a valid status" });
    expect(validateRequired({ code: "ab1" }, { code: { pattern: /^[A-Z]+$/, patternMessage: "Letters only" } }))
      .toEqual({ code: "Letters only" });
    expect(validateRequired(
      { end: "10:00", start: "11:00" },
      { end: { validate: (v, all) => (String(v) <= String(all.start) ? "End must be after start" : null) } },
    )).toEqual({ end: "End must be after start" });
  });

  it("reports only the first problem per field", () => {
    const errs = validateRequired({ email: "x" }, { email: { kind: "email", minLength: 5 } });
    expect(Object.keys(errs)).toEqual(["email"]);
    expect(errs.email).toBe("Enter a valid email address");
  });
});

describe("helpers", () => {
  it("humanises keys and keeps acronyms", () => {
    expect(humaniseKey("plan_start_date")).toBe("Plan start date");
    expect(humaniseKey("client_id")).toBe("Client");
    expect(humaniseKey("ndis_number")).toBe("NDIS number");
    expect(humaniseKey("planStartDate")).toBe("Plan start date");
    expect(humaniseKey("id")).toBe("ID");
    expect(humaniseKey("")).toBe("This field");
  });

  it("builds a11y props that point at the error element", () => {
    expect(fieldA11y({ name: "Name is required" }, "name", "client-name")).toEqual({
      id: "client-name", "aria-invalid": true, "aria-describedby": "client-name-error",
    });
    // react-hook-form shape
    expect(fieldA11y({ name: { message: "Required" } }, "name")).toEqual({
      id: "name", "aria-invalid": true, "aria-describedby": "name-error",
    });
    expect(fieldA11y({}, "name", "client-name")).toEqual({
      id: "client-name", "aria-invalid": undefined, "aria-describedby": undefined,
    });
    expect(errorId("x")).toBe("x-error");
  });

  it("collapses zod issues to the first message per field", () => {
    expect(fieldErrorsFromZod([
      { path: ["name"], message: "A" },
      { path: ["name"], message: "B" },
      { path: [], message: "C" },
    ])).toEqual({ name: "A", _form: "C" });
  });

  it("toasts validation outcomes", () => {
    expect(reportFieldErrors({})).toBeNull();
    expect(toastError).not.toHaveBeenCalled();
    expect(reportFieldErrors({ name: "Name is required" })).toBe("Name is required");
    expect(toastError).toHaveBeenLastCalledWith("Name is required");
    expect(reportFieldErrors({ a: "x", b: "y" })).toBe("Please fix the 2 highlighted fields");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// describeSaveError / reportSaveError
// ─────────────────────────────────────────────────────────────────────────────

describe("describeSaveError", () => {
  it("names the duplicated column on a unique violation", () => {
    expect(describeSaveError({
      code: "23505",
      message: 'duplicate key value violates unique constraint "clients_email_key"',
      details: "Key (email)=(a@b.c) already exists.",
    }, { entity: "client" })).toBe("A client with this email already exists.");
  });

  it("derives the column from the constraint name and keeps acronyms", () => {
    expect(describeSaveError({
      code: "23505",
      message: 'duplicate key value violates unique constraint "clients_ndis_number_key"',
    }, { entity: "client" })).toBe("A client with this NDIS number already exists.");
  });

  it("ignores tenant_id in composite unique keys", () => {
    expect(describeSaveError({
      code: "23505",
      message: 'duplicate key value violates unique constraint "locations_tenant_id_code_key"',
      details: "Key (tenant_id, code)=(t1, SYD-N) already exists.",
    }, { entity: "site" })).toBe("A site with this code already exists.");
  });

  it("explains RLS / GRANT denials in terms of the action", () => {
    const msg = "You don't have permission to create this client. Ask an administrator for access.";
    expect(describeSaveError({ code: "42501", message: 'new row violates row-level security policy for table "clients"' }, { entity: "client", verb: "create" })).toBe(msg);
    // no code attached — message shape alone
    expect(describeSaveError(new Error('new row violates row-level security policy for table "clients"'), { entity: "client", verb: "create" })).toBe(msg);
    expect(describeSaveError({ code: "42501", message: 'permission denied for table clients' }, { entity: "client" }))
      .toBe("You don't have permission to save this client. Ask an administrator for access.");
  });

  it("distinguishes a missing parent from a still-referenced child on FK violations", () => {
    expect(describeSaveError({
      code: "23503",
      message: 'insert or update on table "care_plans" violates foreign key constraint "care_plans_client_id_fkey"',
      details: 'Key (client_id)=(abc) is not present in table "clients".',
    }, { entity: "care plan" })).toBe("The selected client no longer exists (or you can't access it). Refresh and choose again.");

    expect(describeSaveError({
      code: "23503",
      message: 'update or delete on table "clients" violates foreign key constraint "client_shifts_client_id_fkey" on table "client_shifts"',
      details: 'Key (id)=(abc) is still referenced from table "client_shifts".',
    }, { entity: "client", verb: "delete" })).toBe("This client is still used by client shifts records and can't be removed.");
  });

  it("maps not-null and check violations", () => {
    expect(describeSaveError({ code: "23502", message: 'null value in column "start_date" of relation "leave_requests" violates not-null constraint' }))
      .toBe("Start date is required.");
    expect(describeSaveError({ code: "23514", message: 'new row for relation "expenses" violates check constraint "expenses_amount_positive"' }))
      .toBe("A value is outside what's allowed (rule: expenses amount positive).");
    expect(describeSaveError({ code: "23P01", message: "conflicting key value violates exclusion constraint" }, { entity: "shift" }))
      .toBe("This shift overlaps with an existing one.");
  });

  it("turns invalid-input-syntax into a field hint", () => {
    expect(describeSaveError({ code: "22P02", message: 'invalid input syntax for type uuid: ""' }))
      .toBe("A required selection is missing — choose an option from every dropdown.");
    expect(describeSaveError({ code: "22P02", message: 'invalid input syntax for type numeric: "abc"' })).toBe("Enter a valid number.");
    expect(describeSaveError({ code: "22P02", message: 'invalid input syntax for type date: "x"' })).toBe("Enter a valid date.");
    expect(describeSaveError({ code: "22001", message: "value too long for type character varying(50)" }))
      .toBe("One of the values is too long (max 50 characters).");
  });

  it("recognises schema drift and missing objects", () => {
    expect(describeSaveError({ code: "PGRST204", message: "Could not find the 'foo' column of 'clients' in the schema cache" }))
      .toBe('This form is out of date (unknown field "foo"). Refresh the page; if it persists, contact support.');
    expect(describeSaveError(new Error('relation "public.foo" does not exist')))
      .toBe('This feature isn\'t set up yet (missing "public.foo") — contact support.');
    expect(describeSaveError({ code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" }, { entity: "client" }))
      .toBe("That client was not found — it may have been deleted or you may not have access.");
  });

  it("treats fetch failures and FunctionsFetchError as network problems", () => {
    const net = "We couldn't reach the server — check your connection and try again.";
    expect(describeSaveError({ name: "FunctionsFetchError", message: "Failed to send a request to the Edge Function" })).toBe(net);
    expect(describeSaveError(new TypeError("Failed to fetch"))).toBe(net);
    expect(describeSaveError(new Error("NetworkError when attempting to fetch resource."))).toBe(net);
  });

  it("reads the real reason out of an edge-function error body", () => {
    expect(describeSaveError({
      name: "FunctionsHttpError",
      message: "Edge Function returned a non-2xx status code",
      context: { error: "Worker already invited" },
    })).toBe("Worker already invited");
    // a body carrying a Postgres code gets the Postgres mapping
    expect(describeSaveError({
      name: "FunctionsHttpError",
      message: "Edge Function returned a non-2xx status code",
      context: { error: 'duplicate key value violates unique constraint "x_email_key"', code: "23505" },
    }, { entity: "worker" })).toBe("A worker with this email already exists.");
  });

  it("falls back to the HTTP status when an edge-function body is not yet readable", () => {
    const res = new Response(JSON.stringify({ error: "nope" }), { status: 403 });
    expect(describeSaveError({ name: "FunctionsHttpError", message: "non-2xx", context: res }, { entity: "invite", verb: "send" }))
      .toBe("You don't have permission to send this invite. Ask an administrator for access.");
    const res2 = new Response("", { status: 500 });
    expect(describeSaveError({ name: "FunctionsHttpError", message: "non-2xx", context: res2 }))
      .toBe("The server hit an error — please try again in a moment.");
  });

  it("maps auth, storage, throttling and session errors", () => {
    expect(describeSaveError({ name: "AuthApiError", message: "User already registered", status: 422 }))
      .toBe("An account with this email already exists.");
    expect(describeSaveError({ name: "StorageApiError", message: "The resource already exists", status: 409 }))
      .toBe("A file with that name already exists — rename it and try again.");
    expect(describeSaveError({ name: "StorageApiError", message: "mime type text/html is not supported" }))
      .toBe("That file type isn't allowed here.");
    expect(describeSaveError(new Error("Action rate-limited: hr.create")))
      .toBe("You're doing that too quickly — wait a moment and try again.");
    expect(describeSaveError({ status: 429, message: "Too Many Requests" }))
      .toBe("Too many requests — wait a moment and try again.");
    expect(describeSaveError(new Error("Not authenticated"))).toBe("Your session has expired — sign in again.");
    expect(describeSaveError({ code: "PGRST301", message: "JWT expired" })).toBe("Your session has expired — sign in again.");
  });

  it("passes through messages written for people, capitalised", () => {
    expect(describeSaveError(new Error("Please select a client"))).toBe("Please select a client");
    expect(describeSaveError("boom")).toBe("Boom");
    expect(describeSaveError(new Error(READ_ONLY_MESSAGE))).toBe(READ_ONLY_MESSAGE);
    expect(describeSaveError({ code: "P0001", message: "Shift overlaps an existing roster entry" })).toBe("Shift overlaps an existing roster entry");
    expect(describeSaveError({ issues: [{ path: ["name"], message: "Name is required" }] })).toBe("Name is required");
    expect(describeSaveError({ message: "Budget exceeded", hint: "Reduce the quantity or pick another bucket." }))
      .toBe("Budget exceeded Reduce the quantity or pick another bucket.");
  });

  it("uses the generic fallback for empty or raw errors", () => {
    expect(describeSaveError(null)).toBe("Couldn't save the record. Please try again.");
    expect(describeSaveError(undefined, { entity: "care plan", verb: "create" })).toBe("Couldn't create the care plan. Please try again.");
    expect(describeSaveError(new Error('syntax error at or near "("'), { fallback: "Custom fallback" })).toBe("Custom fallback");
  });
});

describe("reportSaveError / reportSaveSuccess", () => {
  it("toasts the mapped message with a stable id and returns it", () => {
    const msg = reportSaveError({ code: "42501", message: "permission denied" }, { entity: "client", verb: "delete" });
    expect(msg).toBe("You don't have permission to delete this client. Ask an administrator for access.");
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith(msg, { id: "save-error-client" });
  });

  it("refines an edge-function toast in place once the response body is read", async () => {
    const res = new Response(JSON.stringify({ error: "Only registered provider admins can do this" }), { status: 403 });
    const first = reportSaveError({ name: "FunctionsHttpError", message: "non-2xx", context: res }, { entity: "invite", verb: "send" });
    expect(first).toBe("You don't have permission to send this invite. Ask an administrator for access.");
    await vi.waitFor(() => expect(toastError).toHaveBeenCalledTimes(2));
    expect(toastError).toHaveBeenLastCalledWith("Only registered provider admins can do this", { id: "save-error-invite" });
  });

  it("toasts success", () => {
    expect(reportSaveSuccess("client", "created")).toBe("Client created");
    expect(toastSuccess).toHaveBeenCalledWith("Client created", undefined);
    expect(reportSaveSuccess("care plan")).toBe("Care plan saved");
    reportSaveSuccess("Invite", "sent", { description: "They'll get an email." });
    expect(toastSuccess).toHaveBeenLastCalledWith("Invite sent", { description: "They'll get an email." });
  });
});
