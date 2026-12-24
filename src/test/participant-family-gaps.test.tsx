// Participant & family gaps: plan & goals, updates inbox, withdrawing family access, change requests.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { PortalContext } from "@/lib/mobile-portal";
import { agreementCopy, changeRequestTag, changeRequestTitle, goalTag, goalTarget, statementHtml, unreadCount, validateChange } from "@/lib/portal-plan";

describe("portal-plan rules", () => {
  it("goal tags", () => {
    expect(goalTag("achieved").tag).toBe("Achieved");
    expect(goalTag("at_risk").tag).toBe("Needs attention");
    expect(goalTag(null).tag).toBe("Working on it");
  });
  it("goal target: passed targets are flagged, achieved ones aren't", () => {
    expect(goalTarget({ target_date: "2026-01-02", status: "in_progress" }, "2026-08-12")).toMatch(/has passed/);
    expect(goalTarget({ target_date: "2026-01-02", status: "achieved" }, "2026-08-12")).toBe("Target 2 Jan 2026");
    expect(goalTarget({ target_date: null, status: "active" }, "2026-08-12")).toBeNull();
  });
  it("agreement copy: signed vs sent, no invented dates", () => {
    expect(agreementCopy(null, "Harbour Care")).toBeNull();
    const signed = agreementCopy({ status: "signed", version: 2, start: "2026-03-01", end: null, sent_at: null, signed_at: "2026-03-02T01:00:00Z", services: [] }, "Harbour Care")!;
    expect(signed.head).toBe("Service agreement · version 2 · 1 Mar");
    expect(signed.body).toMatch(/^Signed 2 Mar\./);
    const sent = agreementCopy({ status: "sent", version: 1, start: null, end: null, sent_at: null, signed_at: null, services: [] }, "Harbour Care")!;
    expect(sent.head).toBe("Service agreement · version 1");
    expect(sent.body).toMatch(/^Sent and waiting for a signature/);
  });
  it("change requests: validation and wording", () => {
    expect(validateChange("update_details", "  ", "")).toMatch(/what should change/);
    expect(validateChange("additional_hours", "", "0")).toMatch(/1–80/);
    expect(validateChange("additional_hours", "", "81")).toMatch(/1–80/);
    expect(validateChange("additional_hours", "", "4")).toBeNull();
    expect(changeRequestTitle({ kind: "additional_hours", hours: "4" })).toBe("4 more hours a week");
    expect(changeRequestTag({ status: "pending" }).tag).toBe("With the team");
    expect(changeRequestTag({ status: "rejected" }).tag).toBe("Not approved");
  });
  it("statement page: escaped, totals only where money is shown", () => {
    const rows = [{ date: "2026-07-03", service: "<b>Community</b>", worker: "Alice", hours: 3, amount: 150 }, { date: "2026-07-10", service: "Daily", worker: null, hours: 2, amount: null }];
    const self = statementHtml({ rows, withAmounts: true, monthLabel: "July 2026", provider: "Harbour Care", person: "Sarah Mitchell", kindLabel: "Services and charges by date" });
    expect(self).toContain("&lt;b&gt;Community&lt;/b&gt;");
    expect(self).toContain("$150.00");
    expect(self).toContain("not yet invoiced");
    const pm = statementHtml({ rows, withAmounts: false, monthLabel: "July 2026", provider: "Harbour Care", person: "Sarah Mitchell", kindLabel: "Services by date" });
    expect(pm).not.toContain("$");
    expect(pm).toContain("go to your plan manager");
    const aged = statementHtml({ rows, withAmounts: true, monthLabel: "July 2026", provider: "Harbour Care", person: "Sarah Mitchell", kindLabel: "Itemised services", agedCare: true });
    expect(aged).not.toMatch(/invoice/i);
    expect(aged).toContain("Total charged");
  });
  it("unread count", () => {
    expect(unreadCount([{ is_read: false }, { is_read: true }, { is_read: false }])).toBe(2);
    expect(unreadCount(undefined)).toBe(0);
  });
});

let ctx: PortalContext;
vi.mock("@/components/mobile/PortalLayout", () => ({ usePortal: () => ctx }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", email: "sarah@example.test" }, signOut: vi.fn() }) }));
const ok = <T,>(data: T) => ({ data, isLoading: false, isError: false, refetch: vi.fn() });
const actions: Record<string, { mutate: ReturnType<typeof vi.fn>; isPending: boolean }> = {};
const markRead = { mutate: vi.fn() };
let plan: unknown;
// P11's calendar link card and video-call list fetch on their own (tested in calendar-feed.test.tsx); stubbed here
vi.mock("@/components/calendar/TelehealthLinks", () => ({ TelehealthLinks: () => null }));
vi.mock("@/components/calendar/CalendarFeedCard", () => ({ CalendarFeedCard: () => null }));
vi.mock("@/hooks/use-mobile-portal", () => ({
  usePortalHome: () => ok({ today: "2026-08-12" }),
  usePortalPlan: () => ok(plan),
  useChangeRequests: () => ok([{ id: "cr1", kind: "additional_hours", status: "pending", message: "Weekend support", hours: "4", decision_note: null, created_at: "2026-08-10T00:00:00Z", reviewed_at: null, mine: true }]),
  usePortalNotifications: () => ok([
    { id: "n1", title: "Incident reported — Sarah", message: "An incident involving Sarah was reported on Tue 12 Aug.", type: "warning", is_read: false, created_at: "2026-08-12T01:00:00Z" },
    { id: "n2", title: "Your request was approved", message: null, type: "success", is_read: true, created_at: "2026-08-10T01:00:00Z" },
  ]),
  useMarkNotificationsRead: () => markRead,
  useFamilyNominations: () => ok([]),
  usePortalAction: (fn: string) => (actions[fn] ??= { mutate: vi.fn(), isPending: false }),
}));

import Plan from "@/pages/mobile/portal/Plan";
import Inbox from "@/pages/mobile/portal/Inbox";
import Settings from "@/pages/mobile/portal/Settings";
import SpeakUp from "@/pages/mobile/portal/SpeakUp";
import { validateSpeakUp } from "@/lib/portal-plan";

const participant: PortalContext = {
  role: "participant", name: "Sarah Mitchell", scope: "full", client: { id: "c1", name: "Sarah Mitchell", first_name: "Sarah" },
  funding: "self_managed", coordinator: "Grace Kim", brand: { provider_name: "Harbour Care", logo_url: null, brand_color: null },
  family: [{ id: "f1", name: "Karen Mitchell", relationship: "Mother", email: "karen@example.test", scope: "full", decided: true }], consent_pending: [],
};
const careFamily: PortalContext = { ...participant, role: "family", name: "Karen Mitchell", scope: "care", notes_shared: true, family: [] };
const at = (el: React.ReactNode) => render(<MemoryRouter>{el}</MemoryRouter>);

beforeEach(() => { Object.keys(actions).forEach((k) => delete actions[k]); markRead.mutate.mockClear(); });

describe("plan & goals screen", () => {
  it("shows approved goals and the agreement with its value", () => {
    ctx = participant;
    plan = { shared: true, funding: "self_managed", plan: { type: "ndis", segment: "ndis", start: "2026-03-01", end: "2027-02-28", level: null },
      goals: [{ id: "g1", goal: "Catch the bus to TAFE independently", category: "community", status: "in_progress", target_date: "2026-12-01", progress_pct: 40 }],
      agreement: { status: "signed", version: 1, start: "2026-03-01", end: "2027-02-28", sent_at: null, signed_at: "2026-03-02T00:00:00Z", value: 12000, services: ["Community access"] } };
    at(<Plan />);
    expect(screen.getByText("Catch the bus to TAFE independently")).toBeTruthy();
    expect(screen.getByText("In progress")).toBeTruthy();
    expect(screen.getByText("Agreed value $12,000.00")).toBeTruthy();
    expect(screen.getByText("Covers: Community access")).toBeTruthy();
    expect(screen.queryByText(/AI/)).toBeNull();
  });
  it("before sharing is chosen, family see nothing of the plan", () => {
    ctx = { ...careFamily, notes_shared: false };
    plan = { shared: false };
    at(<Plan />);
    expect(screen.getByText(/The plan is shared once Sarah has chosen/)).toBeTruthy();
    expect(screen.queryByText("Goals")).toBeNull();
  });
});

describe("updates inbox", () => {
  it("lists updates and marks the unread ones read", () => {
    ctx = careFamily; at(<Inbox />);
    expect(screen.getByText("Incident reported — Sarah")).toBeTruthy();
    expect(screen.getAllByText("New").length).toBe(1);
    expect(markRead.mutate).toHaveBeenCalledWith(["n1"]);
  });
});

describe("settings", () => {
  it("participant can stop sharing with a contact, with a confirm step", () => {
    ctx = participant; at(<Settings />);
    fireEvent.click(screen.getByText("Stop sharing with Karen"));
    expect(screen.getByText("Stop sharing with Karen Mitchell?")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Moved away" } });
    fireEvent.click(screen.getByRole("button", { name: "Stop sharing" }));
    expect(actions.mportal_revoke_family_access.mutate).toHaveBeenCalledWith({ _family_id: "f1", _reason: "Moved away" });
  });
  it("participant can ask for a change and sees where it's up to", () => {
    ctx = participant; at(<Settings />);
    expect(screen.getByText("4 more hours a week")).toBeTruthy();
    fireEvent.click(screen.getByText("Update my details or ask for more hours"));
    fireEvent.change(screen.getByLabelText("What should change?"), { target: { value: "New phone 0400 000 000" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(actions.mportal_request_change.mutate).toHaveBeenCalledWith({ _kind: "update_details", _details: "New phone 0400 000 000", _hours: null });
  });
  it("care-updates-only family can't ask for changes but can raise feedback", () => {
    ctx = careFamily; at(<Settings />);
    expect(screen.queryByText(/ask for more hours/)).toBeNull();
    const link = screen.getByText("Feedback, complaints or an incident").closest("a")!;
    // Filed with the participant's own provider — never the platform's public /complaints form.
    expect(link.getAttribute("href")).toBe("/m/f/speak");
    expect(screen.queryByText(/Stop sharing/)).toBeNull();
  });
});

describe("feedback & complaints (to the participant's own provider)", () => {
  it("validation", () => {
    expect(validateSpeakUp("feedback", "   ", "", "2026-08-12")).toMatch(/what happened/);
    expect(validateSpeakUp("incident", "Fell", "2026-08-13", "2026-08-12")).toMatch(/future/);
    expect(validateSpeakUp("incident", "Fell", "2026-08-12", "2026-08-12")).toBeNull();
    expect(validateSpeakUp("complaint", "x".repeat(4001), "", "2026-08-12")).toMatch(/4,000/);
  });
  it("files an anonymous confidential complaint through mportal_speak_up, naming the provider", () => {
    ctx = careFamily; at(<SpeakUp />);
    expect(screen.getByText(/Goes straight to Harbour Care/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Complaint" }));
    fireEvent.change(screen.getByLabelText(/What happened, when/), { target: { value: "Worker late three times" } });
    fireEvent.click(screen.getByLabelText(/Send without my name/));
    fireEvent.click(screen.getByLabelText(/Keep it confidential/));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(actions.mportal_speak_up.mutate).toHaveBeenCalledWith({ _kind: "complaint", _body: "Worker late three times", _anonymous: true, _confidential: true, _incident_date: null });
  });
  it("incident report carries the day and warns to call 000; empty text is not sent", () => {
    ctx = participant; at(<SpeakUp />);
    fireEvent.click(screen.getByRole("radio", { name: "Report an incident" }));
    expect(screen.getByText(/call 000 first/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(actions.mportal_speak_up?.mutate ?? vi.fn()).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Day it happened/), { target: { value: "2026-08-11" } });
    fireEvent.change(screen.getByLabelText(/What happened, where/), { target: { value: "Bruise on arm" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(actions.mportal_speak_up.mutate).toHaveBeenCalledWith({ _kind: "incident", _body: "Bruise on arm", _anonymous: false, _confidential: false, _incident_date: "2026-08-11" });
  });
});
