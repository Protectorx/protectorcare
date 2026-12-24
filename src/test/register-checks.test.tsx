// Banned-worker checks against the NDIS Commission's compliance and enforcement actions. The database rules are pinned
// by supabase/tests/register_checks_regression.sql; these pin the status rules, the form, and the panel.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ACTION_TYPES, DEFAULT_RECHECK_DAYS, REGISTER, addDays, checkState, currentChecks, validateCheckForm, type CheckForm,
} from "@/lib/register-checks";

const MIGRATION = readFileSync(join(process.cwd(), "supabase/migrations/20261223191700_ndis_register_checks.sql"), "utf8");

describe("register check rules", () => {
  it("the action types match the database's list", () => {
    const m = MIGRATION.match(/constraint rc_action_types check \(action_types <@ array\[([^\]]+)\]/);
    expect(m).toBeTruthy();
    expect([...m![1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1])).toEqual(ACTION_TYPES.map((t) => t.value));
  });
  it("links the Commission's own pages", () => {
    for (const u of [REGISTER.about, REGISTER.search, REGISTER.infringements]) expect(u).toMatch(/^https:\/\/www\.ndiscommission\.gov\.au\//);
  });
  it("where a worker stands", () => {
    const today = "2026-12-23";
    expect(checkState(undefined, today)).toBe("never");
    expect(checkState({ result: "record_found", next_check_due: "2027-06-01" }, today)).toBe("record_found");
    expect(checkState({ result: "no_record", next_check_due: "2026-12-22" }, today)).toBe("overdue");
    expect(checkState({ result: "no_record", next_check_due: "2026-12-23" }, today)).toBe("due_soon");
    expect(checkState({ result: "no_record", next_check_due: "2027-01-06" }, today)).toBe("due_soon");
    expect(checkState({ result: "no_record", next_check_due: "2027-01-07" }, today)).toBe("ok");
  });
  it("a corrected check no longer counts", () => {
    const rows = [
      { id: "a", supersedes: null, checked_on: "2026-12-01", recorded_at: "2026-12-01T00:00:00Z" },
      { id: "b", supersedes: "a", checked_on: "2026-11-30", recorded_at: "2026-12-02T00:00:00Z" },
      { id: "c", supersedes: null, checked_on: "2026-10-01", recorded_at: "2026-10-01T00:00:00Z" },
    ];
    expect(currentChecks(rows).map((r) => r.id)).toEqual(["b", "c"]);
  });
  it("adds days without time zone drift", () => {
    expect(addDays("2026-12-23", DEFAULT_RECHECK_DAYS)).toBe("2027-03-23");
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
  });
});

const form = (over: Partial<CheckForm> = {}): CheckForm => ({
  searched_name: "Olly Other", checked_on: "2026-12-20", result: "no_record", action_types: [], infringements_checked: true,
  details: "", next_check_due: "2027-03-20", register: "ndis_act", in_force: true, ...over,
});
describe("the form mirrors the database", () => {
  it("accepts a complete check and refuses what the database refuses", () => {
    const today = "2026-12-23";
    expect(validateCheckForm(form(), today)).toBeNull();
    expect(validateCheckForm(form({ searched_name: " x " }), today)).toMatch(/name you searched/);
    expect(validateCheckForm(form({ checked_on: "2026-12-24" }), today)).toMatch(/future/);
    expect(validateCheckForm(form({ checked_on: "2018-06-30", next_check_due: "2018-09-30" }), today)).toMatch(/July 2018/);
    expect(validateCheckForm(form({ result: "" }), today)).toMatch(/what the search found/);
    expect(validateCheckForm(form({ result: "record_found" }), today)).toMatch(/kind of action/);
    expect(validateCheckForm(form({ result: "record_found", action_types: ["banning_order"] }), today)).toMatch(/Say what you found/);
    expect(validateCheckForm(form({ result: "record_found", action_types: ["banning_order"], details: "Permanent ban" }), today)).toBeNull();
    expect(validateCheckForm(form({ action_types: ["banning_order"] }), today)).toMatch(/Clear the action types/);
    expect(validateCheckForm(form({ next_check_due: "2026-12-20" }), today)).toMatch(/after this one/);
    expect(validateCheckForm(form({ next_check_due: "2027-12-22" }), today)).toMatch(/within a year/);
    // A late entry may already be due again.
    expect(validateCheckForm(form({ checked_on: "2026-06-01", next_check_due: "2026-09-01" }), today)).toBeNull();
  });
});

// ── the panel ───────────────────────────────────────────────────────────────────────────────────────────────────────
const roles = new Set<string>();
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t1", name: "RC Care" }, user: { id: "me" }, hasRole: (r: string) => roles.has(r) }) }));
const tables: Record<string, unknown[]> = {};
const rpc = vi.fn();
const builder = (table: string) => {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "in", "not", "order"]) b[m] = () => b;
  b.range = (from: number, to: number) => Promise.resolve({ data: (tables[table] ?? []).slice(from, to + 1), error: null });
  return b;
};
vi.mock("@/integrations/supabase/db", () => ({ dbUntyped: { from: (t: string) => builder(t) }, dbRpc: (...a: unknown[]) => rpc(...a) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/coordination", () => ({ todayIso: () => "2026-12-23" }));

import RegisterChecksPanel from "@/components/RegisterChecksPanel";
import { toast } from "sonner";

const at = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RegisterChecksPanel /></QueryClientProvider>);
const check = (over: Record<string, unknown>) => ({
  id: "c", subject_kind: "worker", employee_id: null, business_entity_id: null, searched_name: "x", checked_on: "2026-10-01",
  result: "no_record", action_types: [], infringements_checked: true, details: null, next_check_due: "2027-01-01", supersedes: null,
  recorded_at: "2026-10-01T00:00:00Z", ...over,
});

beforeEach(() => {
  roles.clear();
  Object.keys(tables).forEach((k) => delete tables[k]);
  rpc.mockReset();
  rpc.mockResolvedValue({ data: "new", error: null });
  vi.mocked(toast.error).mockReset();
});

describe("register checks panel", () => {
  it("puts a record found and overdue checks first, and shows when each is due", async () => {
    roles.add("manager");
    tables.employees = [{ id: "e1", full_name: "Wendy Worker" }, { id: "e2", full_name: "Olly Other" }, { id: "e3", full_name: "Nina New" }];
    tables.business_entities = [{ id: "b1", legal_name: "Acme Supports Pty Ltd", trading_name: "Acme Supports", status: "active" }];
    tables.register_checks = [
      check({ id: "c1", employee_id: "e1", next_check_due: "2026-12-01" }),
      check({ id: "c2", employee_id: "e2", next_check_due: "2027-06-01" }),
      check({ id: "c3", subject_kind: "provider", business_entity_id: "b1", result: "record_found", action_types: ["banning_order"], details: "Banned" }),
    ];
    at();
    await waitFor(() => expect(screen.getByText("Acme Supports")).toBeTruthy());
    const items = screen.getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(items[0]).toMatch(/Acme Supports.*Record found/);
    expect(items[1]).toMatch(/Wendy Worker.*Recheck overdue/);
    expect(items[2]).toMatch(/Nina New.*Never checked/);
    expect(items[3]).toMatch(/Olly Other.*Checked/);
    expect(screen.getByText("Record found: 1")).toBeTruthy();
    expect(screen.getByText("Overdue or never checked: 2")).toBeTruthy();
  });
  it("records a check through the definer function, suggesting a recheck in 90 days", async () => {
    roles.add("company_admin");
    tables.employees = [{ id: "e1", full_name: "Wendy Worker" }];
    at();
    await waitFor(() => expect(screen.getByText("Wendy Worker")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Record a register check for Wendy Worker" }));
    expect((screen.getByLabelText("Check again by") as HTMLInputElement).value).toBe("2027-03-23");
    fireEvent.click(screen.getByRole("button", { name: /Save check/ }));
    expect(toast.error).toHaveBeenCalledWith("Choose what the search found.");
    fireEvent.click(screen.getByLabelText("No record"));
    fireEvent.click(screen.getByRole("button", { name: /Save check/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(rpc).toHaveBeenCalledWith("record_register_check", {
      _subject_kind: "worker", _subject_id: "e1", _searched_name: "Wendy Worker", _checked_on: "2026-12-23", _result: "no_record",
      _next_check_due: "2027-03-23", _action_types: [], _infringements_checked: false, _details: null, _supersedes: null, _register: "ndis_act", _banning_order_in_force: null,
    });
  });
  it("C18: a worker with an aged care banning order in force ranks with a record found", async () => {
    roles.add("manager");
    tables.employees = [{ id: "e1", full_name: "Abe Aged" }, { id: "e2", full_name: "Zed Clean" }];
    tables.register_checks = [
      check({ id: "c1", employee_id: "e1", next_check_due: "2027-06-01" }),
      check({ id: "c2", employee_id: "e1", register: "aged_care_act_2024", result: "record_found", action_types: ["banning_order"], details: "Banned", banning_order_in_force: true }),
      check({ id: "c3", employee_id: "e2", next_check_due: "2027-06-01" }),
    ];
    at();
    await waitFor(() => expect(screen.getByText("Abe Aged")).toBeTruthy());
    const items = screen.getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(items[0]).toMatch(/Abe Aged.*Record found.*Aged Care Act 2024: banning order in force/);
  });
  it("C18: records an aged care banning order in force, with only the banning order to choose", async () => {
    roles.add("company_admin");
    tables.employees = [{ id: "e1", full_name: "Wendy Worker" }];
    at();
    await waitFor(() => expect(screen.getByText("Wendy Worker")).toBeTruthy());
    expect(screen.getByText("Aged Care Act 2024: not checked")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Record a register check for Wendy Worker" }));
    fireEvent.click(screen.getByLabelText(/Aged Care Act 2024: aged care Register of banning orders/));
    expect(screen.getByText("Open the aged care Register of banning orders")).toBeTruthy();
    expect(screen.queryByLabelText("The infringement notice list was checked too")).toBeNull();
    fireEvent.click(screen.getByLabelText("A record was found"));
    expect(screen.queryByLabelText("Compliance notice")).toBeNull();
    fireEvent.click(screen.getByLabelText("Banning order"));
    expect((screen.getByLabelText("The banning order is in force") as HTMLButtonElement).getAttribute("data-state")).toBe("checked");
    fireEvent.change(screen.getByLabelText("What was found"), { target: { value: "Banned from 1 Nov 2026" } });
    fireEvent.click(screen.getByRole("button", { name: /Save check/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(rpc).toHaveBeenCalledWith("record_register_check", expect.objectContaining({
      _register: "aged_care_act_2024", _result: "record_found", _action_types: ["banning_order"], _infringements_checked: false,
      _banning_order_in_force: true,
    }));
  });
  it("never pre-ticks the infringement list, and never sends details hidden by choosing No record", async () => {
    roles.add("company_admin");
    tables.employees = [{ id: "e1", full_name: "Wendy Worker" }];
    at();
    await waitFor(() => expect(screen.getByText("Wendy Worker")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Record a register check for Wendy Worker" }));
    expect(screen.getByRole("checkbox", { name: "The infringement notice list was checked too" }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByLabelText("A record was found"));
    fireEvent.change(screen.getByLabelText("What was found"), { target: { value: "Banning order" } });
    fireEvent.click(screen.getByLabelText("No record"));
    fireEvent.click(screen.getByRole("button", { name: /Save check/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(rpc.mock.calls[0][1]).toMatchObject({ _result: "no_record", _details: null, _action_types: [] });
  });
  it("staff cannot check themselves", async () => {
    roles.add("manager");
    tables.employees = [{ id: "e9", full_name: "Mona Manager", user_id: "me" }];
    at();
    await waitFor(() => expect(screen.getByText("Mona Manager")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Record a register check for Mona Manager" })).toBeNull();
    expect(screen.getByText("Another staff member checks you")).toBeTruthy();
  });
  it("a record found needs its kind and what was found", async () => {
    roles.add("company_admin");
    tables.employees = [{ id: "e1", full_name: "Wendy Worker" }];
    at();
    await waitFor(() => expect(screen.getByText("Wendy Worker")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Record a register check for Wendy Worker" }));
    fireEvent.click(screen.getByLabelText("A record was found"));
    fireEvent.click(screen.getByRole("button", { name: /Save check/ }));
    expect(toast.error).toHaveBeenCalledWith("Choose the kind of action you found.");
    fireEvent.click(screen.getByRole("checkbox", { name: "Banning order" }));
    fireEvent.change(screen.getByLabelText("What was found"), { target: { value: "Permanent banning order, 3 Nov 2026" } });
    fireEvent.click(screen.getByRole("button", { name: /Save check/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(rpc.mock.calls[0][1]).toMatchObject({ _result: "record_found", _action_types: ["banning_order"], _details: "Permanent banning order, 3 Nov 2026" });
  });
  it("a viewer sees the list but cannot record", async () => {
    roles.add("viewer");
    tables.employees = [{ id: "e1", full_name: "Wendy Worker" }];
    at();
    await waitFor(() => expect(screen.getByText("Wendy Worker")).toBeTruthy());
    expect(screen.queryByRole("button", { name: /Record a register check/ })).toBeNull();
  });
});
