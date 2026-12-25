// Q06: a platform admin sees every organisation in Admin > Tenants (platform_list_tenants, 20261225094900) and sets
// an organisation's plan from its row through platform_set_tenant_plan, after a confirmation that says what else the
// change does. An organisation billed through Stripe is changed in its subscription instead. The server rules are
// pinned in supabase/tests/platform_tenants_regression.sql.
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { ReactNode } from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

type Result = { data?: unknown; error?: { message: string } | null; count?: number };
const { rpc, toastFns, writes, tables, auth } = vi.hoisted(() => ({
  rpc: vi.fn(),
  toastFns: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  writes: [] as Array<{ table: string; op: string }>,
  tables: {} as Record<string, Result>,
  auth: { roles: ["company_admin"] as string[] },
}));

/** A PostgREST-ish builder: chainable, thenable, records any write so the test can assert there is none. */
function builder(table: string) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "range", "limit", "is", "maybeSingle", "single"]) b[m] = () => b;
  for (const op of ["insert", "update", "upsert", "delete"]) b[op] = () => { writes.push({ table, op }); return b; };
  b.then = (res: (v: Result) => unknown, rej?: (e: unknown) => unknown) =>
    Promise.resolve(tables[table] ?? { data: [], error: null }).then(res, rej);
  return b;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (t: string) => builder(t), rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("sonner", () => ({ toast: toastFns }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    tenant: { id: "t1", plan: "professional" },
    user: { id: "me" },
    hasRole: (r: string) => auth.roles.includes(r),
  }),
}));
// Panels on other tabs: not under test here.
vi.mock("@/components/admin/AuditorAssignmentManager", () => ({ AuditorAssignmentManager: () => null }));
vi.mock("@/components/admin/FairnessOverviewPanel", () => ({ default: () => null }));
vi.mock("@/components/admin/DisclosureRegisterPanel", () => ({ default: () => null }));
vi.mock("@/components/admin/ScAuditQueuePanel", () => ({ default: () => null }));
vi.mock("@/components/admin/TenantRegistrationPanel", () => ({ TenantRegistrationPanel: () => null }));
vi.mock("@/components/subcontractor/SubcontractorRulePanels", () => ({
  ReferSubcontractorCard: () => null, SubcontractorTransitionPanel: () => null, SubcontractorTransitionsQueue: () => null,
}));
vi.mock("@/components/admin/RegistrationWorkflowPanel", () => ({ RegistrationWorkflowPanel: () => null }));
vi.mock("@/components/admin/ProdaSetupPanel", () => ({ ProdaSetupPanel: () => null }));
vi.mock("@/components/PermissionsMatrix", () => ({ PermissionsMatrix: () => null }));
// Radix Select needs layout APIs jsdom lacks; a native <select> keeps the same contract (value/onValueChange).
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, disabled, children }: { value?: string; onValueChange?: (v: string) => void; disabled?: boolean; children: ReactNode }) => (
    <select aria-label="Add role" value={value} disabled={disabled} onChange={(e) => onValueChange?.(e.target.value)}>
      <option value="">Add role...</option>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));

import Admin from "@/pages/Admin";

import { planChangeWarnings, planErrorMessage } from "@/lib/platform-tenants";

const ORGS = [
  { id: "t1", name: "PRTCAS", slug: "prtcas", plan: "enterprise", is_active: true, is_platform: true, org_status: "active", created_at: "2026-01-01T00:00:00Z", trial_ends_at: null, stripe_billed: false },
  { id: "t2", name: "QA Care Co", slug: "qa-care", plan: "starter", is_active: true, is_platform: false, org_status: "active", created_at: "2026-06-01T00:00:00Z", trial_ends_at: null, stripe_billed: false },
  { id: "t3", name: "Paying Co", slug: "paying", plan: "business", is_active: true, is_platform: false, org_status: "active", created_at: "2026-07-01T00:00:00Z", trial_ends_at: null, stripe_billed: true },
];

function renderAdmin(path = "/admin?tab=tenants") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}><Admin /></MemoryRouter>
    </QueryClientProvider>,
  );
}

type SetPlan = { data: unknown; error: { message: string } | null };
let setPlanAnswer: SetPlan | Promise<SetPlan>;
// platform_list_tenants pages by offset: listPages[from] is the page starting there (missing = empty).
let listPages: Record<number, unknown[]>;
let listLoads = 0;
const reload = vi.fn();
const realLocation = window.location;

beforeEach(() => {
  rpc.mockReset();
  reload.mockReset();
  Object.values(toastFns).forEach((f) => f.mockReset());
  writes.length = 0;
  for (const k of Object.keys(tables)) delete tables[k];
  tables.profiles = { data: [], error: null };
  tables.user_roles = { data: [], error: null };
  tables.tenant_modules = { data: [], error: null };
  tables.workflows = { data: null, error: null, count: 0 };
  auth.roles = ["platform_admin"];
  setPlanAnswer = { data: { changed: true, old_plan: "starter", plan: "enterprise" }, error: null };
  listPages = { 0: ORGS };
  listLoads = 0;
  rpc.mockImplementation((fn: string) =>
    fn === "platform_list_tenants"
      ? { range: (from: number) => { if (from === 0) listLoads += 1; return Promise.resolve({ data: listPages[from] ?? [], error: null }); } }
      : Promise.resolve(fn === "platform_set_tenant_plan" ? setPlanAnswer : { data: null, error: null }));
  Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
});
afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

const rowOf = async (name: string) => (await screen.findByText(name)).closest("tr") as HTMLElement;
const choose = (row: HTMLElement, name: string, plan: string) =>
  fireEvent.change(within(row).getByLabelText(`Plan for ${name}`), { target: { value: plan } });
const setPlanCalls = () => rpc.mock.calls.filter(([fn]) => fn === "platform_set_tenant_plan");

describe("Admin > Tenants for a platform admin", () => {
  it("lists every organisation from platform_list_tenants, not the tenants table", async () => {
    renderAdmin();
    expect(await screen.findByText("QA Care Co")).toBeTruthy();
    expect(screen.getByText("qa-care")).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith("platform_list_tenants");
  });

  it("reads past the first page until an empty one", async () => {
    listPages = { 0: ORGS, 3: [{ ...ORGS[1], id: "t9", name: "Late Page Co", slug: "late" }] };
    renderAdmin();
    expect(await screen.findByText("Late Page Co")).toBeTruthy();
  });

  it("sets another organisation's plan only after the confirmation, and says so when the server confirms it", async () => {
    renderAdmin();
    choose(await rowOf("QA Care Co"), "QA Care Co", "enterprise");
    expect(await screen.findByText("Set QA Care Co to Enterprise?")).toBeTruthy();
    expect(screen.getByText(/Enterprise has no trial end and is not billed through Stripe/)).toBeTruthy();
    expect(setPlanCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Set plan" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("platform_set_tenant_plan", { _tenant_id: "t2", _plan: "enterprise" }));
    await waitFor(() => expect(toastFns.success).toHaveBeenCalledWith("QA Care Co is now on Enterprise"));
    expect(reload).not.toHaveBeenCalled();
    expect(rpc.mock.calls.some(([fn]) => fn === "set_tenant_plan")).toBe(false);
  });

  it("changes nothing when the confirmation is cancelled", async () => {
    renderAdmin();
    choose(await rowOf("QA Care Co"), "QA Care Co", "business");
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("Set QA Care Co to Business?")).toBeNull());
    expect(setPlanCalls()).toHaveLength(0);
  });

  it("shows the server's refusal in words, and does not claim a change the server did not confirm", async () => {
    setPlanAnswer = { data: null, error: { message: "billed_through_stripe" } };
    renderAdmin();
    choose(await rowOf("QA Care Co"), "QA Care Co", "business");
    fireEvent.click(await screen.findByRole("button", { name: "Set plan" }));
    await waitFor(() => expect(toastFns.error).toHaveBeenCalledWith(expect.stringContaining("QA Care Co has a Stripe subscription on record")));
    await waitFor(() => expect(listLoads).toBe(2)); // the list may be stale: it is read again
    setPlanAnswer = { data: null, error: null };
    choose(await rowOf("QA Care Co"), "QA Care Co", "business");
    fireEvent.click(await screen.findByRole("button", { name: "Set plan" }));
    await waitFor(() => expect(toastFns.error).toHaveBeenCalledWith("The plan change was not confirmed. Reload and check."));
    expect(toastFns.success).not.toHaveBeenCalled();
  });

  it("refreshes the list after a change, and says so when the organisation was already on that plan", async () => {
    renderAdmin();
    choose(await rowOf("QA Care Co"), "QA Care Co", "enterprise");
    fireEvent.click(await screen.findByRole("button", { name: "Set plan" }));
    await waitFor(() => expect(toastFns.success).toHaveBeenCalled());
    await waitFor(() => expect(listLoads).toBe(2));
    setPlanAnswer = { data: { changed: false, plan: "business" }, error: null };
    choose(await rowOf("QA Care Co"), "QA Care Co", "business");
    fireEvent.click(await screen.findByRole("button", { name: "Set plan" }));
    await waitFor(() => expect(toastFns.info).toHaveBeenCalledWith("QA Care Co is already on Business"));
  });

  it("holds only that organisation's control while its change is being sent", async () => {
    let answer: (v: SetPlan) => void = () => undefined;
    setPlanAnswer = new Promise<SetPlan>((res) => { answer = res; });
    renderAdmin();
    choose(await rowOf("QA Care Co"), "QA Care Co", "enterprise");
    fireEvent.click(await screen.findByRole("button", { name: "Set plan" }));
    await waitFor(() => expect((screen.getByLabelText("Plan for QA Care Co") as HTMLSelectElement).disabled).toBe(true));
    expect((screen.getByLabelText("Plan for PRTCAS") as HTMLSelectElement).disabled).toBe(false);
    answer({ data: { changed: true, old_plan: "starter", plan: "enterprise" }, error: null });
    await waitFor(() => expect((screen.getByLabelText("Plan for QA Care Co") as HTMLSelectElement).disabled).toBe(false));
  });

  it("offers no plan control for an organisation billed through Stripe, and points to Tenant billing", async () => {
    renderAdmin();
    const row = await rowOf("Paying Co");
    expect(within(row).queryByLabelText("Plan for Paying Co")).toBeNull();
    expect(within(row).getByRole("link", { name: "Tenant billing" }).getAttribute("href")).toBe("/admin/tenant-billing");
  });

  it("reloads when the operator changes their own organisation's plan, so the app picks it up", async () => {
    setPlanAnswer = { data: { changed: true, old_plan: "enterprise", plan: "business" }, error: null };
    renderAdmin();
    choose(await rowOf("PRTCAS"), "PRTCAS", "business");
    fireEvent.click(await screen.findByRole("button", { name: "Set plan" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });

  it("is not asked for the list by anyone but a platform admin", async () => {
    auth.roles = ["company_admin"];
    renderAdmin("/admin");
    await screen.findByText("Users & Role Management");
    expect(rpc.mock.calls.some(([fn]) => fn === "platform_list_tenants")).toBe(false);
  });
});

describe("Admin > Plan for a platform admin", () => {
  it("sets the plan through platform_set_tenant_plan, not the old unaudited set_tenant_plan", async () => {
    setPlanAnswer = { data: { changed: true, old_plan: "professional", plan: "business" }, error: null };
    renderAdmin("/admin?tab=billing");
    fireEvent.click(await screen.findByRole("button", { name: /Set to Business/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("platform_set_tenant_plan", { _tenant_id: "t1", _plan: "business" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(rpc.mock.calls.some(([fn]) => fn === "set_tenant_plan")).toBe(false);
  });

  it("shows a refusal in words and does not reload, nor claim a change that did not happen", async () => {
    setPlanAnswer = { data: null, error: { message: "not_authorised" } };
    renderAdmin("/admin?tab=billing");
    fireEvent.click(await screen.findByRole("button", { name: /Set to Business/ }));
    await waitFor(() => expect(toastFns.error).toHaveBeenCalledWith("Only a platform admin can set an organisation's plan."));
    setPlanAnswer = { data: { changed: false, plan: "business" }, error: null };
    fireEvent.click(await screen.findByRole("button", { name: /Set to Business/ }));
    await waitFor(() => expect(toastFns.info).toHaveBeenCalledWith("Already on Business"));
    expect(reload).not.toHaveBeenCalled();
    expect(toastFns.success).not.toHaveBeenCalled();
  });
});

describe("planChangeWarnings and planErrorMessage", () => {
  const now = new Date("2026-12-25T00:00:00Z");
  it("warns that Enterprise has no trial end or Stripe billing", () => {
    expect(planChangeWarnings({ plan: "starter", is_platform: false, trial_ends_at: null }, "enterprise", now)[0])
      .toMatch(/no trial end and is not billed through Stripe/);
    expect(planChangeWarnings({ plan: "enterprise", is_platform: false, trial_ends_at: null }, "enterprise", now)).toEqual([]);
  });
  it("warns that a plan change does not reopen an ended trial, nor change the plan a running trial subscribes on", () => {
    const lapsed = { plan: "enterprise" as const, is_platform: false, trial_ends_at: "2026-11-01T00:00:00Z" };
    expect(planChangeWarnings(lapsed, "business", now).join(" ")).toMatch(/trial ended on .* does not reopen it.*move them to Free/);
    expect(planChangeWarnings({ ...lapsed, plan: "starter" }, "business", now).join(" ")).toMatch(/trial ended on/);
    expect(planChangeWarnings({ ...lapsed, trial_ends_at: "2027-02-01T00:00:00Z" }, "business", now).join(" ")).toMatch(/in a trial until .* the trial carries on with this plan.* the plan follows Stripe/);
    expect(planChangeWarnings({ ...lapsed, is_platform: true }, "business", now)).toEqual([]);
    expect(planChangeWarnings({ ...lapsed, plan: "starter" }, "enterprise", now)).toHaveLength(1);
  });
  it("puts each refusal in words", () => {
    expect(planErrorMessage("X", { message: "not_authorised" })).toBe("Only a platform admin can set an organisation's plan.");
    expect(planErrorMessage("X", { message: "pending_deletion" })).toBe("X is being deleted: its plan is not changed.");
    expect(planErrorMessage("X", { message: "something else" })).toBe("something else");
  });
});
