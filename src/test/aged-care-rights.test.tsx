// Aged Care Act 2024: the Statement of Rights (shown, recorded, acknowledged) and the organisation's registration
// categories. The database rules are pinned by supabase/tests/aged_care_rights_regression.sql; these pin the text,
// that the app and the migration agree, and the screens.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PortalContext } from "@/lib/mobile-portal";
import {
  REGISTRATION_CATEGORIES, RIGHTS, STATEMENT_VERSION, categoryName, currentRecords, describeRecord,
  registrationPeriodState, rightsStatus, validateRightsForm, type RightsForm,
} from "@/lib/aged-care-rights";

const MIGRATION = readFileSync(join(process.cwd(), "supabase/migrations/20261223140400_aged_care_statement_of_rights.sql"), "utf8");

describe("the Statement of Rights text", () => {
  it("has one plain-language line for each of the 13 subsections of s 23, in order, under six headings", () => {
    expect(RIGHTS).toHaveLength(6);
    const refs = RIGHTS.flatMap((g) => g.rights.map((r) => r.ref));
    expect(refs).toEqual(Array.from({ length: 13 }, (_, i) => `23(${i + 1})`));
    for (const g of RIGHTS) for (const r of g.rights) {
      expect(r.text.length).toBeGreaterThan(40);
      // Written to the person, in plain language.
      expect(r.text).toMatch(/\byour?\b/i);
    }
  });
  it("carries no emoji", () => {
    const all = RIGHTS.flatMap((g) => [g.heading, ...g.rights.map((r) => r.text)]).join(" ");
    expect(all).not.toMatch(/\p{Extended_Pictographic}/u);
  });
  it("names the version the migration seeds, which is the newest", () => {
    expect(MIGRATION).toContain(`values ('${STATEMENT_VERSION}', 'Statement of Rights (Aged Care Act 2024, section 23)', date '2025-11-01'`);
  });
});

describe("registration categories", () => {
  it("match the database's key list, in order", () => {
    const m = MIGRATION.match(/_aged_care_registration_category_keys\(\)\s*returns text\[\][^$]*\$\$\s*select array\[([^\]]+)\]/);
    expect(m).toBeTruthy();
    const keys = [...m![1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    expect(keys).toEqual(REGISTRATION_CATEGORIES.map((c) => c.key));
  });
  it("are the Commission's categories 1 to 6 plus the subscription trial, with the Rules' audit categories", () => {
    expect(REGISTRATION_CATEGORIES.map((c) => c.number)).toEqual([1, 2, 3, 4, 5, 6, null]);
    expect(REGISTRATION_CATEGORIES.filter((c) => c.auditRequired).map((c) => c.key))
      .toEqual(["personal_and_care_support", "nursing_and_transition", "residential_care"]);
    expect(categoryName("residential_care")).toBe("Category 6: Residential care");
    expect(categoryName("subscription_trial")).toBe("Subscription trial");
    expect(categoryName("something_else")).toBe("something_else");
  });
  it("registration period state", () => {
    expect(registrationPeriodState(null, "2026-12-23")).toBeNull();
    expect(registrationPeriodState("2026-12-22", "2026-12-23")).toBe("ended");
    expect(registrationPeriodState("2026-12-23", "2026-12-23")).toBe("due");
    expect(registrationPeriodState("2027-03-23", "2026-12-23")).toBe("due");
    expect(registrationPeriodState("2027-03-24", "2026-12-23")).toBe("ok");
  });
});

const rec = (over: Partial<Parameters<typeof rightsStatus>[0][number]> & { id: string }) => ({
  supersedes: null, given_on: "2026-12-01", recorded_at: "2026-12-01T01:00:00Z", copy_given: false, explained: false,
  acknowledgement: "none" as const, statement_version: STATEMENT_VERSION, ...over,
});

describe("what the records add up to", () => {
  it("a copy and an explanation are both needed (Rules s 155-15)", () => {
    expect(rightsStatus([]).met).toBe(false);
    expect(rightsStatus([rec({ id: "a", copy_given: true })]).met).toBe(false);
    const s = rightsStatus([rec({ id: "a", copy_given: true, given_on: "2026-12-03" }), rec({ id: "b", explained: true, given_on: "2026-12-05", acknowledgement: "verbal" })]);
    expect(s).toMatchObject({ met: true, copyGivenOn: "2026-12-03", explainedOn: "2026-12-05", acknowledgedOn: "2026-12-05", count: 2 });
  });
  it("a corrected record no longer counts", () => {
    const rows = [rec({ id: "a", copy_given: true, explained: true }), rec({ id: "b", copy_given: true, supersedes: "a", given_on: "2026-12-02" })];
    expect(currentRecords(rows).map((r) => r.id)).toEqual(["b"]);
    expect(rightsStatus(rows)).toMatchObject({ met: false, explainedOn: null, copyGivenOn: "2026-12-02" });
  });
  it("records for an earlier version only are flagged, not counted", () => {
    const s = rightsStatus([rec({ id: "a", copy_given: true, explained: true, statement_version: "older" })]);
    expect(s).toMatchObject({ met: false, olderVersionOnly: true });
  });
  it("declined is not an acknowledgement; in the app is", () => {
    expect(rightsStatus([rec({ id: "a", copy_given: true, acknowledgement: "declined" })]).acknowledgedOn).toBeNull();
    expect(rightsStatus([rec({ id: "a", copy_given: true, acknowledgement: "in_app" })]).acknowledgedOn).toBe("2026-12-01");
  });
  it("describes a record in one line", () => {
    expect(describeRecord({ copy_given: true, copy_format: "easy_read", explained: true, explained_how: "with_interpreter", acknowledgement: "signed", received_by: "self", received_by_name: null, relationship: null }))
      .toBe("Copy given (easy read copy), explained with an interpreter, signed a copy; received by the older person.");
    expect(describeRecord({ copy_given: true, copy_format: "in_app", explained: false, explained_how: null, acknowledgement: "in_app", received_by: "legal_decision_maker", received_by_name: "Gail Guardian", relationship: "guardian" }))
      .toBe("Copy given (read in the app), acknowledged in the app; received by Gail Guardian (guardian).");
  });
});

const form = (over: Partial<RightsForm> = {}): RightsForm => ({
  given_on: "2026-12-20", copy_given: true, copy_format: "printed", explained: true, explained_how: "in_person",
  acknowledgement: "signed", received_by: "self", received_by_name: "", relationship: "", language: "", notes: "", ...over,
});

describe("the staff form mirrors the database's rules", () => {
  it("accepts a complete record and refuses the cases the database refuses", () => {
    expect(validateRightsForm(form(), "2026-12-23")).toBeNull();
    expect(validateRightsForm(form({ given_on: "2026-12-24" }), "2026-12-23")).toMatch(/future/);
    expect(validateRightsForm(form({ given_on: "2025-10-31" }), "2026-12-23")).toMatch(/1 November 2025/);
    expect(validateRightsForm(form({ copy_given: false, explained: false }), "2026-12-23")).toMatch(/copy was given, that it was explained/);
    expect(validateRightsForm(form({ copy_format: "in_app" }), "2026-12-23")).toMatch(/how the copy/);
    expect(validateRightsForm(form({ acknowledgement: "in_app" }), "2026-12-23")).toMatch(/acknowledged/);
    expect(validateRightsForm(form({ received_by: "supporter", received_by_name: " S " }), "2026-12-23")).toMatch(/name of the person/);
    expect(validateRightsForm(form({ received_by: "supporter", received_by_name: "Sam Supporter" }), "2026-12-23")).toBeNull();
    expect(validateRightsForm(form({ copy_given: false, copy_format: "" }), "2026-12-23")).toBeNull();
    expect(validateRightsForm(form({ notes: "x".repeat(2001) }), "2026-12-23")).toMatch(/2,000/);
  });
});

// ── screens ─────────────────────────────────────────────────────────────────────────────────────────────────────────
let ctx: PortalContext;
let rights: unknown;
const actions: Record<string, { mutate: ReturnType<typeof vi.fn>; isPending: boolean }> = {};
vi.mock("@/components/mobile/PortalLayout", () => ({ usePortal: () => ctx }));
vi.mock("@/hooks/use-mobile-portal", () => ({
  usePortalRights: () => ({ data: rights, isLoading: false, isError: false, refetch: vi.fn() }),
  usePortalAction: (fn: string) => (actions[fn] ??= { mutate: vi.fn(), isPending: false }),
}));

const roles = new Set<string>();
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1" }, tenantId: "t1", tenant: { id: "t1", name: "Harbour Care" }, hasRole: (r: string) => roles.has(r) }),
}));
const tables: Record<string, unknown> = {};
const pages: Array<[string, number, number]> = [];
const rpc = vi.fn();
const builder = (table: string) => {
  const result = () => Promise.resolve({ data: tables[table] ?? null, error: null });
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "order", "limit"]) b[m] = () => b;
  // Paged reads: hand back the slice asked for, so a read past the data API's 1,000-row cap is exercised.
  b.range = (from: number, to: number) => {
    const rows = tables[table];
    pages.push([table, from, to]);
    return Promise.resolve({ data: Array.isArray(rows) ? rows.slice(from, to + 1) : rows ?? null, error: null });
  };
  b.maybeSingle = result;
  b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => result().then(ok, bad);
  return b;
};
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: (t: string) => builder(t) } }));
vi.mock("@/integrations/supabase/db", () => ({
  dbUntyped: { from: (t: string) => builder(t) },
  dbRpc: (...a: unknown[]) => rpc(...a),
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import Rights from "@/pages/mobile/portal/Rights";
import AgedCareRightsTab from "@/components/client-management/AgedCareRightsTab";
import { AgedCareRegistrationCategories } from "@/components/admin/AgedCareRegistrationCategories";
import { toast } from "sonner";

const participant: PortalContext = {
  role: "participant", name: "Alma Aged", scope: "full", client: { id: "c1", name: "Alma Aged", first_name: "Alma" },
  funding: "aged_care", brand: { provider_name: "Harbour Care", logo_url: null, brand_color: null }, family: [], consent_pending: [],
};
const withClient = (el: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{el}</MemoryRouter></QueryClientProvider>);

beforeEach(() => {
  Object.keys(actions).forEach((k) => delete actions[k]);
  Object.keys(tables).forEach((k) => delete tables[k]);
  pages.length = 0;
  roles.clear();
  rpc.mockReset();
  rpc.mockResolvedValue({ data: null, error: null });
  vi.mocked(toast.error).mockReset();
});

describe("portal: your rights", () => {
  const base = { allowed: true, applies: true, version: STATEMENT_VERSION, client_name: "Alma Aged", provider: "Harbour Care", records: [] };
  it("shows every right and lets the participant confirm the version they were shown", () => {
    ctx = participant;
    rights = { ...base, signer: { role: "participant" }, can_acknowledge: true, acknowledged_by_me: false };
    withClient(<Rights />);
    for (const g of RIGHTS) expect(screen.getByText(g.heading)).toBeTruthy();
    expect(screen.getByText(RIGHTS[5].rights[3].text)).toBeTruthy();
    const confirm = screen.getByRole("button", { name: "Confirm" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("I have read the Statement of Rights."));
    fireEvent.click(confirm);
    expect(actions.mportal_acknowledge_rights.mutate).toHaveBeenCalledWith({ _statement_version: STATEMENT_VERSION, _confirm: true });
  });
  it("never confirms a version other than the text it shows", () => {
    ctx = participant;
    rights = { ...base, version: "aca2030-s23", signer: { role: "participant" }, can_acknowledge: true, acknowledged_by_me: false };
    withClient(<Rights />);
    expect(screen.getByText(/has been updated. Refresh the app/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  });
  it("a recorded guardian confirms on the person's behalf", () => {
    ctx = { ...participant, role: "family" };
    rights = { ...base, signer: { role: "nominee", legal_name: "Gail Guardian", nominee_label: "guardian" }, can_acknowledge: true, acknowledged_by_me: false };
    withClient(<Rights />);
    expect(screen.getByText(/recorded you as Alma Aged’s guardian/)).toBeTruthy();
    expect(screen.getByLabelText("I have read the Statement of Rights on behalf of Alma Aged.")).toBeTruthy();
  });
  it("family who may not confirm can still read it, and see why", () => {
    ctx = { ...participant, role: "family" };
    rights = { ...base, signer: null, can_acknowledge: false, acknowledged_by_me: false,
      records: [{ given_on: "2026-12-01", copy_given: true, copy_format: "printed", explained: true, explained_how: "in_person", acknowledgement: "signed", received_by: "self", received_by_name: null, relationship: null, source: "staff", statement_version: STATEMENT_VERSION }] };
    withClient(<Rights />);
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(screen.getByText(/recorded legal decision-maker, can confirm/)).toBeTruthy();
    expect(screen.getByText(/Copy given \(printed copy\), explained in person/)).toBeTruthy();
  });
  it("care-only family read the Statement but not what was recorded", () => {
    ctx = { ...participant, role: "family", scope: "care" };
    rights = { allowed: false, applies: true, version: STATEMENT_VERSION };
    withClient(<Rights />);
    expect(screen.getByText(RIGHTS[0].heading)).toBeTruthy();
    expect(screen.queryByText(/has recorded/)).toBeNull();
  });
  it("an NDIS participant is told it does not apply", () => {
    ctx = { ...participant, funding: "self_managed" };
    rights = { allowed: true, applies: false, version: STATEMENT_VERSION, can_acknowledge: false };
    withClient(<Rights />);
    expect(screen.getByText(/doesn’t apply to this plan/)).toBeTruthy();
    expect(screen.queryByText(RIGHTS[0].heading)).toBeNull();
  });
});

describe("staff: Statement of Rights tab", () => {
  it("lists aged care clients who need it and records it through the definer function", async () => {
    roles.add("manager");
    tables.clients = [{ id: "c1", name: "Alma Aged", status: "active" }, { id: "c2", name: "Bert Aged", status: "active" }];
    tables.aged_care_rights_records = [{
      id: "r1", client_id: "c2", statement_version: STATEMENT_VERSION, given_on: "2026-12-01", copy_given: true, copy_format: "printed",
      explained: true, explained_how: "in_person", language: null, acknowledgement: "signed", received_by: "self", received_by_name: null,
      relationship: null, source: "staff", notes: null, supersedes: null, recorded_by: "u1", recorded_at: "2026-12-01T00:00:00Z",
    }];
    withClient(<AgedCareRightsTab />);
    await waitFor(() => expect(screen.getByText("Alma Aged")).toBeTruthy());
    // Bert has been given it and had it explained: not in "needs action".
    expect(screen.queryByText("Bert Aged")).toBeNull();
    expect(screen.getByText("Given and explained: 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Record the Statement of Rights for Alma Aged" }));
    fireEvent.click(screen.getByRole("button", { name: /Save record/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    const [fn, args] = rpc.mock.calls[0];
    expect(fn).toBe("record_aged_care_rights");
    expect(args).toMatchObject({ _client_id: "c1", _copy_given: true, _copy_format: "printed", _explained: true, _explained_how: "in_person",
      _acknowledgement: "signed", _received_by: "self", _received_by_name: null, _supersedes: null, _statement_version: STATEMENT_VERSION });
  });
  it("reads every page of records, past the data API's 1,000-row cap", async () => {
    roles.add("manager");
    tables.clients = [{ id: "c1", name: "Alma Aged", status: "active" }];
    const filler = Array.from({ length: 1000 }, (_, i) => ({
      id: `f${i}`, client_id: `other${i}`, statement_version: STATEMENT_VERSION, given_on: "2026-12-01", copy_given: true, copy_format: "printed",
      explained: true, explained_how: "in_person", language: null, acknowledgement: "signed", received_by: "self", received_by_name: null,
      relationship: null, source: "staff", notes: null, supersedes: null, recorded_by: "u1", recorded_at: "2026-12-01T00:00:00Z",
    }));
    tables.aged_care_rights_records = [...filler, { ...filler[0], id: "alma", client_id: "c1" }];
    withClient(<AgedCareRightsTab />);
    // Alma's record is the 1,001st row: she must not show as "needs action".
    await waitFor(() => expect(screen.getByText(/Every aged care client has been given the Statement/)).toBeTruthy());
    expect(pages.filter(([t]) => t === "aged_care_rights_records").map(([, f]) => f)).toEqual([0, 1000]);
  });
  it("offers only staff records to correct, never the person's in-app acknowledgement", async () => {
    roles.add("manager");
    tables.clients = [{ id: "c1", name: "Alma Aged", status: "active" }];
    tables.aged_care_rights_records = [{
      id: "p1", client_id: "c1", statement_version: STATEMENT_VERSION, given_on: "2026-12-01", copy_given: true, copy_format: "in_app",
      explained: false, explained_how: null, language: null, acknowledgement: "in_app", received_by: "self", received_by_name: null,
      relationship: null, source: "portal", notes: null, supersedes: null, recorded_by: "pu", recorded_at: "2026-12-01T00:00:00Z",
    }];
    withClient(<AgedCareRightsTab />);
    await waitFor(() => expect(screen.getByText("Alma Aged")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Record the Statement of Rights for Alma Aged" }));
    expect(screen.queryByText("Does this correct an earlier record?")).toBeNull();
  });
  it("a worker or viewer sees the list but no Record button", async () => {
    roles.add("viewer");
    tables.clients = [{ id: "c1", name: "Alma Aged", status: "active" }];
    tables.aged_care_rights_records = [];
    withClient(<AgedCareRightsTab />);
    await waitFor(() => expect(screen.getByText("Alma Aged")).toBeTruthy());
    expect(screen.queryByRole("button", { name: /Record the Statement of Rights/ })).toBeNull();
  });
  it("does not send a record the database would refuse", async () => {
    roles.add("company_admin");
    tables.clients = [{ id: "c1", name: "Alma Aged", status: "active" }];
    tables.aged_care_rights_records = [];
    withClient(<AgedCareRightsTab />);
    await waitFor(() => expect(screen.getByText("Alma Aged")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Record the Statement of Rights for Alma Aged" }));
    fireEvent.click(screen.getByLabelText("A copy of the Statement was given"));
    fireEvent.click(screen.getByLabelText("It was explained, to help them understand it"));
    fireEvent.click(screen.getByRole("button", { name: /Save record/ }));
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/copy was given, that it was explained/));
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("admin: registration categories", () => {
  it("asks for the aged care registration first", () => {
    roles.add("company_admin");
    withClient(<AgedCareRegistrationCategories registered={false} />);
    expect(screen.getByText(/Declare your organisation registered for Aged Care above first/)).toBeTruthy();
  });
  it("shows the saved categories and saves a change through the definer function", async () => {
    roles.add("company_admin");
    tables.tenant_aged_care_registration = { tenant_id: "t1", categories: ["home_and_community"], registered_from: "2025-11-01", registered_until: "2028-10-31", updated_at: "x" };
    withClient(<AgedCareRegistrationCategories registered />);
    await waitFor(() => expect(screen.getByText("Category 1: Home and community services")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Edit categories" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Category 6: Residential care" }));
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(rpc).toHaveBeenCalledWith("set_aged_care_registration_categories", {
      _categories: ["home_and_community", "residential_care"], _registered_from: "2025-11-01", _registered_until: "2028-10-31",
    });
  });
  it("a manager can read them but not edit", async () => {
    roles.add("manager");
    tables.tenant_aged_care_registration = { tenant_id: "t1", categories: ["residential_care"], registered_from: null, registered_until: null, updated_at: "x" };
    withClient(<AgedCareRegistrationCategories registered />);
    await waitFor(() => expect(screen.getByText("Category 6: Residential care")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Edit categories" })).toBeNull();
  });
});
