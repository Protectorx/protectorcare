// Smoke render of the participant / family / coordinator phone screens against fixed data: every
// screen mounts, shows the design's copy, and gates money behind full family access.
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { PortalContext } from "@/lib/mobile-portal";

let ctx: PortalContext;
vi.mock("@/components/mobile/PortalLayout", () => ({ usePortal: () => ctx }));
// The banning order line on a visit card (C18) has its own tests (platform-banning-orders.test.tsx).
vi.mock("@/components/WorkerBanningChecks", () => ({ default: ({ shiftId }: { shiftId: string }) => <span data-testid="banning">{shiftId}</span> }));
// The credentials line (C19) has its own tests (platform-worker-credentials.test.tsx).
vi.mock("@/components/WorkerCredentials", () => ({ default: ({ shiftId }: { shiftId: string }) => <span data-testid="credentials">{shiftId}</span> }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { email: "sarah@example.test" }, tenantId: "t1", signOut: vi.fn() }) }));

const today = "2026-08-12";
const home = {
  today, window_hours: 48,
  visits: [
    { id: "v1", date: today, start: "10:00:00", end: "13:00:00", service: "Community access", status: "scheduled", worker: "Alice Johnson", worker_photo: null, offered_to: null, checked_in_at: null, checked_out_at: null, has_note: false, notice_hours: 20, fee: 150, cancel: null, from_request: false },
    { id: "v2", date: "2026-08-16", start: "10:00:00", end: "12:00:00", service: "Social support", status: "scheduled", worker: null, worker_photo: null, offered_to: null, checked_in_at: null, checked_out_at: null, has_note: false, notice_hours: 96, fee: null, cancel: null, from_request: false },
  ],
  requests: [{ id: "r1", service: "Community access", date: "2026-08-16", start: "10:00", end: "12:00", note: null, stage: "matched", worker: "Alice Johnson", declines: 0, requested_by: "client", decision_note: null, created_at: today, shift_id: "s1" }],
  buckets: [{ name: "Daily activities", category: "core_daily_activities", total: 26200, used: 12400, pct: 47, from: "2026-03-01", until: "2027-02-28" }],
  services: ["Community access", "Daily activities"],
  wellbeing: { visits: 5, mood_good: 4, mood_recorded: 5, meals_well: 5, meals_recorded: 5, incidents_30d: 0 },
};
const budget = {
  funding: "self_managed", buckets: home.buckets, month: "2026-08-01", statement_months: ["2026-07-01"],
  invoices: [{ id: "i1", number: "INV-2026-081", total: 485.6, status: "sent", issued: "2026-08-11", approved_at: null, service: "Community access", date: "2026-08-04", lines: 3 }],
  plan_managed: null, ndia: null, charges: [], activity: [{ what: "Community access · 3h", at: "2026-08-08T00:00:00Z", amt: 129.24, new: false }],
};
// The budget screen's data, swapped per test (self-managed by default; aged care for the statements test).
let budgetNow: unknown = budget;
let sahNow: unknown[] = [];
const ok = <T,>(data: T) => ({ data, isLoading: false, isError: false, refetch: vi.fn() });
const action = { mutate: vi.fn(), isPending: false };
// P11's calendar link card and video-call list fetch on their own (tested in calendar-feed.test.tsx); stubbed here
vi.mock("@/components/calendar/TelehealthLinks", () => ({ TelehealthLinks: () => null }));
vi.mock("@/components/calendar/CalendarFeedCard", () => ({ CalendarFeedCard: () => null }));
vi.mock("@/hooks/use-mobile-portal", () => ({
  usePortalHome: () => ok(home),
  usePortalNotes: () => ok([{ id: "n1", created_at: "2026-08-08T03:00:00Z", date: "2026-08-08", start: "13:00:00", end: "16:00:00", checked_in_at: null, checked_out_at: null, service: "Daily activities", worker: "Alice Johnson", text: "Practised the bus route." }]),
  usePortalBudget: () => ok(budgetNow),
  usePortalSahStatements: () => ok(sahNow),
  usePortalMessages: () => ok({ thread_id: null, coordinator: "Grace Kim", messages: [] }),
  usePortalAction: () => action,
  usePortalForms: () => ok({ open: [], answered: [] }),
  mcall: vi.fn(),
  useCoordHome: () => ok({ today, window_hours: 48, stats: { participants: 12, shifts_today: 9, open_items: 3 }, requests: [], attention: [{ kind: "reviews", title: "Visits waiting for sign-off", sub: "2 completed visits to review", tag: "Review", accent: true }], today_rows: [{ id: "s1", client: "Sarah Mitchell", worker: "Alice Johnson", service: "Community access", start: "10:00:00", end: "13:00:00", status: "scheduled", checked_in: false, notice_hours: 3 }] }),
  useCaseload: () => ok([{ id: "c1", name: "Sarah Mitchell", segment: "ndis", funding: "self_managed", next_date: today, next_start: "10:00:00", next_worker: "Alice Johnson", plan_end: "2027-02-28", onboarding: false, has_update: true }]),
  useCoordApprovals: () => ok({ reviews: [], requests: [{ id: "r1", service: "Community access", date: "2026-08-16", start: "10:00", end: "12:00", note: null, stage: "sent", worker: null, declines: 0, requested_by: "family", decision_note: null, created_at: today, shift_id: null, client: "Sarah Mitchell", funds_left: 13800 }], invoices: [], leave: [], done: [] }),
}));

import ClientHome from "@/pages/mobile/portal/ClientHome";
import ClientBudget from "@/pages/mobile/portal/ClientBudget";
import ClientNotes from "@/pages/mobile/portal/ClientNotes";
import ClientMessages from "@/pages/mobile/portal/ClientMessages";
import Consent from "@/pages/mobile/portal/Consent";
import CoordHome from "@/pages/mobile/portal/CoordHome";
import CoordCaseload from "@/pages/mobile/portal/CoordCaseload";
import CoordApprovals from "@/pages/mobile/portal/CoordApprovals";

const participant: PortalContext = { role: "participant", name: "Sarah Mitchell", scope: "full", client: { id: "c1", name: "Sarah Mitchell", first_name: "Sarah" }, funding: "self_managed", plan: { start: "2026-03-01", end: "2027-02-28", level: null }, coordinator: "Grace Kim", family: [], consent_pending: [{ id: "f1", name: "Karen Mitchell", relationship: "Mother", email: "karen@example.test", scope: "care", decided: false }] };
const at = (el: React.ReactNode) => render(<MemoryRouter>{el}</MemoryRouter>);

describe("participant screens", () => {
  it("home: visit, request status and plan", () => {
    ctx = participant; at(<ClientHome />);
    expect(screen.getByText("Hi, Sarah")).toBeTruthy();
    expect(screen.getByText("Worker matched")).toBeTruthy();
    expect(screen.getByText("Plan at a glance")).toBeTruthy();
    expect(screen.getAllByText("Cancel visit").length).toBe(2);
    expect(screen.queryByText(/AI/)).toBeNull();
    // C18: the banning order results are shown with the worker on the visits
    expect(screen.getAllByTestId("banning").length).toBeGreaterThan(0);
    // C19: and the worker's clearance and credentials
    expect(screen.getAllByTestId("credentials").length).toBe(screen.getAllByTestId("banning").length);
  });
  it("budget: invoice to approve", () => {
    budgetNow = budget; sahNow = [];
    ctx = participant; at(<ClientBudget />);
    expect(screen.getByText("Awaiting your approval")).toBeTruthy();
    expect(screen.getByText("Invoice INV-2026-081 · $485.60")).toBeTruthy();
    expect(screen.getByText("July 2026 statement")).toBeTruthy();
  });
  it("aged care budget: the provider's issued Support at Home statements, with their contribution invoices", () => {
    budgetNow = { ...budget, funding: "aged_care", charges: [], statement_months: [], invoices: [] };
    sahNow = [
      { id: "s2", period_month: "2026-11-01", is_final: false, contribution_total: 17.5, adjustments_total: -5,
        invoice_number: "SAHC-0001", invoice_total: 12.5, invoice_status: "sent", invoice_due: "2027-01-06" },
      { id: "s1", period_month: "2026-10-01", is_final: false, contribution_total: 0, adjustments_total: 0,
        invoice_number: null, invoice_total: null, invoice_status: null, invoice_due: null },
      { id: "s3", period_month: "2026-11-01", is_final: true, contribution_total: 7, adjustments_total: 0,
        invoice_number: "SAHCR-0001", invoice_total: -21, invoice_type: "credit_note", invoice_status: "sent", invoice_due: null },
    ];
    ctx = participant; at(<ClientBudget />);
    expect(screen.getByText("Support at Home statements")).toBeTruthy();
    expect(screen.getByText("November 2026 statement")).toBeTruthy();
    expect(screen.getByText(/Contribution invoice SAHC-0001: \$12\.50/)).toBeTruthy();
    expect(screen.getByText("No contribution to pay")).toBeTruthy();
    expect(screen.getByText("Credit SAHCR-0001: $21.00 due to you")).toBeTruthy();
    expect(screen.getByRole("button", { name: "View the November 2026 Support at Home statement" })).toBeTruthy();
    // The old promise that no invoice is ever sent is gone.
    expect(screen.queryByText(/never receive an invoice/)).toBeNull();
    budgetNow = budget; sahNow = [];
  });
  it("notes and messages", () => {
    ctx = participant; at(<><ClientNotes /><ClientMessages /></>);
    expect(screen.getByText("Practised the bus route.")).toBeTruthy();
    expect(screen.getByText("Grace Kim · Your coordinator")).toBeTruthy();
  });
  it("consent: the nominated contact and the two choices", () => {
    ctx = participant; at(<Consent />);
    expect(screen.getByText("Karen Mitchell")).toBeTruthy();
    expect(screen.getByText("I consent — full access")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Care updates only" })).toBeTruthy();
  });
});

describe("family screens", () => {
  it("care-updates-only family can't request, cancel or see money", () => {
    ctx = { ...participant, role: "family", name: "Karen Mitchell", scope: "care" }; at(<ClientHome />);
    expect(screen.getByText("Hi, Karen")).toBeTruthy();
    expect(screen.queryByText(/Request extra support/)).toBeNull();
    expect(screen.queryByText("Cancel visit")).toBeNull();
    expect(screen.queryByText("Plan at a glance")).toBeNull();
    expect(screen.getByText(/has shared care updates with you/)).toBeTruthy();
    expect(screen.getByText("Good on 4 of 5 visits")).toBeTruthy();
  });
  it("full-access family can request and cancel", () => {
    ctx = { ...participant, role: "family", name: "Karen Mitchell", scope: "full" }; at(<ClientHome />);
    expect(screen.getAllByText("Cancel visit").length).toBe(2);
  });
});

describe("coordinator screens", () => {
  it("home, caseload and approvals", () => {
    ctx = { role: "coordinator", name: "Grace Kim" }; at(<><CoordHome /><CoordCaseload /><CoordApprovals /></>);
    expect(screen.getByText("Participants")).toBeTruthy();
    expect(screen.getByText("Visits waiting for sign-off")).toBeTruthy();
    expect(screen.getByText("Update to review")).toBeTruthy();
    expect(screen.getByText("Sarah Mitchell — Community access")).toBeTruthy();
  });
});
