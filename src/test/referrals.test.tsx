// R03: the referral register and its first-contact timer. The database rules are pinned by
// supabase/tests/referral_first_contact_regression.sql; these pin the lists to the migration, the timer's words, and
// the Referrals tab.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  CONTACT_METHODS, DECLINE_REASONS, REFERRAL_SOURCES, REFERRAL_STATUSES, LOGGED_SOURCES, STAFF_DECLINE_REASONS, pct, referralProblems, reportPeriod,
  sortReferrals, timerState, type Referral,
} from "@/lib/referrals";

const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261225094100_referral_first_contact_timer.sql"), "utf8");
const list = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(", ");
const flat = (s: string) => s.replace(/\s+/g, " ");

describe("lists match the migration", () => {
  it("sources, statuses, contact methods and decline reasons", () => {
    expect(flat(sql)).toContain(`check (source in ( ${list(REFERRAL_SOURCES)}))`);
    expect(flat(sql)).toContain(`check (status in (${list(REFERRAL_STATUSES)}))`);
    expect(flat(sql)).toContain(`check (first_contact_method in (${list(CONTACT_METHODS)}))`);
    expect(flat(sql)).toContain(`check (decline_reason in ( ${list(DECLINE_REASONS)}))`);
  });
  it("staff decline for any reason but the inbox's own", () => {
    expect(STAFF_DECLINE_REASONS).not.toContain("rejected_in_inbox");
    expect(STAFF_DECLINE_REASONS).toHaveLength(DECLINE_REASONS.length - 1);
  });
  it("staff log every source but the web form, which arrives by itself", () => {
    expect(LOGGED_SOURCES).not.toContain("web_form");
    expect(LOGGED_SOURCES).toHaveLength(REFERRAL_SOURCES.length - 1);
  });
});

describe("the timer in words", () => {
  const today = "2026-12-29";
  it("waiting: due later, due today, overdue", () => {
    expect(timerState({ status: "new", due_on: "2026-12-31", responded_on: null }, today)).toEqual({ tone: "waiting", label: "Due Thu, 31 Dec" });
    expect(timerState({ status: "new", due_on: today, responded_on: null }, today)).toEqual({ tone: "due", label: "Due today" });
    expect(timerState({ status: "new", due_on: "2026-12-24", responded_on: null }, today)).toEqual({ tone: "overdue", label: "Overdue: was due Thu, 24 Dec" });
  });
  it("answered on the due day is on time; the day after is late", () => {
    expect(timerState({ status: "contacted", due_on: "2026-12-24", responded_on: "2026-12-24" }, today).tone).toBe("on_time");
    expect(timerState({ status: "declined", due_on: "2026-12-24", responded_on: "2026-12-29" }, today)).toEqual({ tone: "late", label: "Answered late" });
  });
  it("withdrawn before contact is neither; withdrawn after the due day with no contact is a miss", () => {
    expect(timerState({ status: "withdrawn", due_on: "2026-12-24", responded_on: null, decided_at: "2026-12-23T01:00:00Z" }, today))
      .toEqual({ tone: "none", label: "Withdrawn before contact" });
    expect(timerState({ status: "withdrawn", due_on: "2026-12-24", responded_on: null, decided_at: "2026-12-28T01:00:00Z" }, today))
      .toEqual({ tone: "late", label: "Withdrawn after it was due" });
  });
  it("a rejection in the inbox is outside the timer", () => {
    expect(timerState({ status: "declined", due_on: "2026-12-24", responded_on: null, decided_at: "2026-12-23T01:00:00Z", decline_reason: "rejected_in_inbox" }, today))
      .toEqual({ tone: "none", label: "Rejected in the inbox" });
  });
});

describe("helpers", () => {
  it("order: waiting first by due day, then contacted, then decided, newest first", () => {
    const rows = [
      { id: "d", status: "declined" as const, due_on: "2026-12-01", received_at: "2026-11-28T00:00:00Z" },
      { id: "n2", status: "new" as const, due_on: "2026-12-31", received_at: "2026-12-24T00:00:00Z" },
      { id: "c", status: "contacted" as const, due_on: "2026-12-20", received_at: "2026-12-15T00:00:00Z" },
      { id: "n1", status: "new" as const, due_on: "2026-12-22", received_at: "2026-12-17T00:00:00Z" },
      { id: "a", status: "accepted" as const, due_on: "2026-12-10", received_at: "2026-12-05T00:00:00Z" },
    ];
    expect(sortReferrals(rows).map((r) => r.id)).toEqual(["n1", "n2", "c", "a", "d"]);
  });
  it("form problems", () => {
    const now = new Date("2026-12-29T03:00:00Z");
    const f = { id: null, source: "", person_name: " ", person_email: "x", referrer_email: "y@", postcode: "12", received_at: "2026-12-30T10:00" };
    expect(referralProblems(f, now)).toEqual([
      "Choose who referred the person.", "Enter the person's name.", "The person's email address is not valid.",
      "The referrer's email address is not valid.", "A postcode is four digits.", "A referral cannot arrive in the future.",
    ]);
    expect(referralProblems({ ...f, source: "self", person_name: "Lou", person_email: "", referrer_email: "", postcode: "", received_at: "2026-08-01T10:00" }, now))
      .toEqual(["Log referrals that arrived in the last 90 days."]);
    // an edit keeps the source and arrival, so they are not asked for
    expect(referralProblems({ ...f, id: "r1", person_name: "Lou", person_email: "", referrer_email: "", postcode: "" }, now)).toEqual([]);
  });
  it("percentages and periods", () => {
    expect(pct(0.5)).toBe("50%");
    expect(pct(null)).toBe("-");
    expect(reportPeriod("this_month", "2026-12-29")).toEqual({ from: "2026-12-01", to: "2026-12-29" });
    expect(reportPeriod("last_month", "2027-01-05")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(reportPeriod("last_90", "2026-12-29")).toEqual({ from: "2026-10-01", to: "2026-12-29" });
  });
});

// ---- the Referrals tab ---------------------------------------------------------------------------------------------
const roles = new Set<string>();
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1" }, tenantId: "t1", hasRole: (r: string) => roles.has(r) }),
}));
const tables: Record<string, unknown> = {};
const failing = new Set<string>();
const rpc = vi.fn();
const builder = (table: string) => {
  const filters: Record<string, unknown[]> = {};
  const rows = () => {
    const all = (tables[table] ?? []) as Record<string, unknown>[];
    return Array.isArray(all) ? all.filter((r) => Object.entries(filters).every(([k, vs]) => vs.includes(r[k]))
      && (!after || String(r[after[0]]) > after[1])) : all;
  };
  const result = () => Promise.resolve(failing.has(table) ? { data: null, error: { message: "down" } } : { data: rows(), error: null });
  const b: Record<string, unknown> = {};
  let after: [string, string] | null = null;
  for (const m of ["select", "eq", "is", "order", "limit"]) b[m] = () => b;
  b.in = (k: string, vs: unknown[]) => { filters[k] = vs; return b; };
  // keyset paging (fetchAllById): the rows after the last id seen
  b.gt = (k: string, v: string) => { after = [k, v]; return b; };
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
Element.prototype.scrollIntoView = vi.fn();
Element.prototype.hasPointerCapture = vi.fn(() => false);
Element.prototype.releasePointerCapture = vi.fn();

import ReferralsTab from "@/components/client-management/ReferralsTab";

const today = new Date().toLocaleDateString("en-CA");
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00`); x.setDate(x.getDate() + n); return x.toLocaleDateString("en-CA"); };
const referral = (over: Partial<Referral>): Referral => ({
  id: "r1", source: "support_coordinator", submission_id: null, received_at: `${addDays(today, -5)}T01:00:00Z`, received_on: addDays(today, -5),
  due_on: addDays(today, -1), referrer_name: "Coord C", referrer_org: "Coord Co", referrer_phone: null, referrer_email: null,
  person_name: "Sam Late", person_phone: "0400 000 001", person_email: null, contact_preferences: "Text first, calls after 3pm",
  funding: "ndis", services: [], suburb: null, postcode: null, notes: null, status: "new", first_contact_at: null,
  first_contact_method: null, responded_at: null, responded_on: null, decided_at: null, decline_reason: null, decision_note: null,
  client_id: null, waitlist_id: null, created_at: `${addDays(today, -5)}T01:00:00Z`, ...over,
});
const report = {
  from: addDays(today, -20), to: today, today,
  totals: { received: 4, contacted_on_time: 2, contacted_late: 1, declined_on_time: 0, declined_late: 0, withdrawn_before_contact: 0,
            withdrawn_after_due: 0, rejected_in_inbox: 0, open_in_time: 0, open_overdue: 1, median_business_days: 2, on_time_rate: 0.5 },
  by_source: [{ source: "support_coordinator", received: 4, contacted_on_time: 2, contacted_late: 1, declined_on_time: 0, declined_late: 0,
                withdrawn_before_contact: 0, withdrawn_after_due: 0, rejected_in_inbox: 0, open_in_time: 0, open_overdue: 1, median_business_days: 2, on_time_rate: 0.5 }],
};
const renderTab = (path = "/client-management?tab=referrals") =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[path]}><ReferralsTab /></MemoryRouter></QueryClientProvider>);

beforeEach(() => {
  Object.keys(tables).forEach((k) => delete tables[k]);
  failing.clear();
  roles.clear();
  rpc.mockReset();
  rpc.mockImplementation((fn: string) => Promise.resolve({ data: fn === "referral_first_contact_report" ? report : null, error: null }));
});

describe("the Referrals tab", () => {
  it("shows the waiting referrals with their timer and contact preferences, and the report", async () => {
    tables.client_referrals = [
      referral({}),
      referral({ id: "r2", person_name: "Ada Soon", due_on: addDays(today, 2), received_on: today, received_at: `${today}T01:00:00Z` }),
      referral({ id: "r3", person_name: "Cy Done", status: "contacted", first_contact_at: `${addDays(today, -4)}T02:00:00Z`, first_contact_method: "phone",
                 responded_at: `${addDays(today, -4)}T02:00:00Z`, responded_on: addDays(today, -4) }),
    ];
    renderTab();
    expect(await screen.findByText("Sam Late")).toBeTruthy();
    expect(screen.getByText(/^Overdue: was due/)).toBeTruthy();
    expect(screen.getAllByText("Contact: Text first, calls after 3pm")).toHaveLength(2);
    expect(screen.getByText("Ada Soon")).toBeTruthy();
    // the contacted one is not among those awaiting first contact
    expect(screen.queryByText("Cy Done")).toBeNull();
    expect(screen.getByText("1 overdue")).toBeTruthy();
    const totals = await screen.findByLabelText("Referral totals");
    expect(within(totals).getByText("50%")).toBeTruthy();
    expect(within(totals).getByText("4")).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith("referral_first_contact_report", expect.objectContaining({ _to: today }));
  });

  it("offers no writes to an office reader", async () => {
    roles.add("viewer");
    tables.client_referrals = [referral({})];
    renderTab();
    expect(await screen.findByText("Sam Late")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Log a referral" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Record the first contact with Sam Late" })).toBeNull();
  });

  it("records the first contact through referral_record_contact", async () => {
    roles.add("manager");
    tables.client_referrals = [referral({})];
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: "Record the first contact with Sam Late" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/They asked: Text first, calls after 3pm/)).toBeTruthy();
    const record = within(dialog).getByRole("button", { name: "Record" });
    expect((record as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(within(dialog).getByRole("combobox", { name: "How" }), { key: "Enter" });
    fireEvent.keyDown(await screen.findByRole("option", { name: "Text message" }), { key: "Enter" });
    fireEvent.change(within(dialog).getByLabelText("What happened"), { target: { value: "Texted, she called back at 4pm" } });
    fireEvent.click(record);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("referral_record_contact",
      expect.objectContaining({ _id: "r1", _method: "sms", _note: "Texted, she called back at 4pm" })));
  });

  it("declines with a reason through referral_decide", async () => {
    roles.add("manager");
    tables.client_referrals = [referral({})];
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: "Decline the referral of Sam Late" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(within(dialog).getByRole("combobox", { name: "Why" }), { key: "Enter" });
    fireEvent.keyDown(await screen.findByRole("option", { name: "No capacity" }), { key: "Enter" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("referral_decide",
      expect.objectContaining({ _id: "r1", _outcome: "declined", _decline_reason: "no_capacity", _client_id: null, _waitlist_id: null })));
  });

  it("an alert's link opens that referral's history", async () => {
    tables.client_referrals = [referral({ id: "r9", person_name: "Linked Person", status: "accepted", first_contact_at: `${today}T01:00:00Z`,
      first_contact_method: "phone", responded_at: `${today}T01:00:00Z`, responded_on: addDays(today, -1), decided_at: `${today}T02:00:00Z`, client_id: "c1" })];
    tables.client_referral_events = [{ id: "e1", kind: "received", note: null, contact_method: null, contacted_at: null, decline_reason: null,
      client_id: null, waitlist_id: null, created_by: null, created_at: `${addDays(today, -5)}T01:00:00Z` }];
    renderTab("/client-management?tab=referrals&referral=r9");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Linked Person")).toBeTruthy();
    expect(within(dialog).getByText(/Answered on time/)).toBeTruthy();
    expect(await within(dialog).findByText("Received")).toBeTruthy();
    expect(within(dialog).getByText(/Web form/)).toBeTruthy();
  });

  it("says so when the report cannot be loaded", async () => {
    rpc.mockImplementation(() => Promise.resolve({ data: null, error: { message: "boom" } }));
    tables.client_referrals = [];
    renderTab();
    expect((await screen.findByRole("alert")).textContent).toMatch(/report could not be loaded/);
    expect(screen.getByText("No referrals here.")).toBeTruthy();
  });

  it("says so when the list cannot be loaded, rather than showing none", async () => {
    failing.add("client_referrals");
    renderTab();
    // (a failed list is retried once, as the paged reads are, before it says so)
    expect((await screen.findByText(/The referrals could not be loaded/, undefined, { timeout: 5000 })).getAttribute("role")).toBe("alert");
    expect(screen.queryByText("No referrals here.")).toBeNull();
    // no count that pretends there are none
    expect(screen.queryByText("Awaiting first contact (0)")).toBeNull();
  });

  it("uses the organisation's today from the report, not the browser's", async () => {
    // the browser says one day; the organisation is already a day ahead, so a referral due today there is due today
    const orgDay = addDays(today, 1);
    rpc.mockImplementation((fn: string) => Promise.resolve({ data: fn === "referral_first_contact_report" ? { ...report, today: orgDay } : null, error: null }));
    tables.client_referrals = [referral({ id: "r5", person_name: "Org Day", due_on: orgDay, received_on: addDays(orgDay, -3) })];
    renderTab();
    expect(await screen.findByText("Org Day")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Due today")).toBeTruthy());
  });

  it("links a web-form referral to the Submissions Inbox, and accepting preselects its linked client", async () => {
    roles.add("manager");
    tables.client_referrals = [referral({ id: "r6", person_name: "Web Person", source: "web_form", submission_id: "s1", status: "contacted", client_id: "c1",
      first_contact_at: `${today}T01:00:00Z`, first_contact_method: "phone", responded_at: `${today}T01:00:00Z`, responded_on: today })];
    tables.clients = [{ id: "c1", name: "Web Person" }];
    renderTab("/client-management?tab=referrals");
    fireEvent.keyDown(await screen.findByRole("combobox", { name: "Show" }), { key: "Enter" });
    fireEvent.keyDown(await screen.findByRole("option", { name: "Contacted, not decided" }), { key: "Enter" });
    expect((await screen.findByRole("link", { name: "In the Submissions Inbox" })).getAttribute("href")).toBe("/admin/submissions");
    fireEvent.click(screen.getByRole("button", { name: "Accept the referral of Web Person" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("referral_decide",
      expect.objectContaining({ _id: "r6", _outcome: "accepted", _client_id: "c1", _waitlist_id: null })));
  });
});
