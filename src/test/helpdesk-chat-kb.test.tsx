// Helpdesk, Team Chat and Knowledge Base — pure helpers plus the requester-facing Support tab:
// a failed read is an ERROR (never "you haven't raised any"), a tenant without the Helpdesk says so
// and points to Messages, and raising goes through the helpdesk RPC.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { helpdeskError, raisedMessage, responseLine, REQUESTER_STATUS_LABEL, type MyTickets } from "@/lib/helpdesk";
import { channelSlug, chatError, sortPeople } from "@/lib/team-chat";
import { groupByCategory, kbError, needsMyAck } from "@/lib/knowledge-base";
import { applicationForm } from "@/lib/careers";

type Q<T> = { data: T | undefined; isLoading: boolean; error: unknown; refetch: () => void };
const q = <T,>(data: T | undefined, extra: Partial<Q<T>> = {}): Q<T> => ({ data, isLoading: false, error: null, refetch: vi.fn(), ...extra });

let mine: Q<MyTickets>;
const raise = vi.fn();
vi.mock("@/hooks/use-helpdesk", () => ({
  useMyTickets: () => mine,
  useRaiseTicket: () => ({ mutate: raise, isPending: false }),
  useReplyTicket: () => ({ mutate: vi.fn(), isPending: false }),
}));

import WorkerSupportTickets from "@/components/WorkerSupportTickets";

describe("helpdesk helpers", () => {
  it("maps server errors to plain words and never swallows unknown ones", () => {
    expect(helpdeskError("helpdesk_not_enabled")).toMatch(/hasn't switched on the Helpdesk/);
    expect(helpdeskError("ticket_closed")).toMatch(/closed/);
    expect(helpdeskError("something odd")).toBe("something odd");
    expect(helpdeskError(null)).toMatch(/try again/);
  });
  it("describes the first-reply target honestly", () => {
    const now = Date.parse("2026-09-30T00:00:00Z");
    expect(responseLine({ first_response_at: "2026-09-29T00:00:00Z", first_response_due: "2026-09-30T04:00:00Z", status: "in_progress" }, now)).toBe("Responded");
    expect(responseLine({ first_response_at: null, first_response_due: "2026-09-30T03:00:00Z", status: "open" }, now)).toBe("Reply due in 3 h");
    expect(responseLine({ first_response_at: null, first_response_due: "2026-09-29T22:00:00Z", status: "open" }, now)).toBe("Reply overdue by 2 h");
    expect(responseLine({ first_response_at: null, first_response_due: "2026-09-29T22:00:00Z", status: "closed" }, now)).toBe("No reply needed");
  });
  it("confirms who was actually notified", () => {
    expect(raisedMessage({ id: "1", ref: "HD-000001", routed_to: "managers", notified: 2 })).toBe("Request HD-000001 sent — 2 admins and managers notified. Their reply will appear here.");
    expect(raisedMessage({ id: "1", ref: "HD-000002", routed_to: "managers", notified: 1 })).toMatch(/1 admin or manager notified/);
    expect(raisedMessage({ id: "1", ref: "HD-000003", routed_to: "helpdesk", notified: 0 })).toBe("Request HD-000003 is in the helpdesk queue.");
    expect(helpdeskError("no_support_contacts")).toMatch(/wasn't sent/);
  });
  it("tells the requester when the team is waiting on them", () => {
    expect(REQUESTER_STATUS_LABEL.waiting).toBe("Waiting on you");
  });
});

describe("team chat helpers", () => {
  it("slugs channel names the way the server does", () => {
    expect(channelSlug("  Rostering  Leads ")).toBe("rostering-leads");
  });
  it("sorts recent conversations first", () => {
    const people = sortPeople([
      { user_id: "a", name: "Zed", unread: 0, last_at: null },
      { user_id: "b", name: "Amy", unread: 0, last_at: null },
      { user_id: "c", name: "Cal", unread: 1, last_at: "2026-09-30T01:00:00Z" },
      { user_id: "d", name: "Dee", unread: 0, last_at: "2026-09-30T02:00:00Z" },
    ]);
    expect(people.map((p) => p.name)).toEqual(["Dee", "Cal", "Amy", "Zed"]);
  });
  it("explains a missing module or role", () => {
    expect(chatError("chat_not_enabled")).toMatch(/isn't switched on/);
    expect(chatError("not_authorised")).toMatch(/staff and workers/);
  });
});

describe("knowledge base helpers", () => {
  it("asks for confirmation only on published articles not yet confirmed", () => {
    expect(needsMyAck({ requires_ack: true, status: "published", my_ack_at: null })).toBe(true);
    expect(needsMyAck({ requires_ack: true, status: "published", my_ack_at: "2026-09-30" })).toBe(false);
    expect(needsMyAck({ requires_ack: true, status: "draft", my_ack_at: null })).toBe(false);
    expect(needsMyAck({ requires_ack: false, status: "published", my_ack_at: null })).toBe(false);
  });
  it("groups by category with General first", () => {
    const g = groupByCategory([{ category: "Medication" }, { category: "General" }, { category: "HR" }, { category: "Medication" }]);
    expect(g.map(([k, v]) => `${k}:${v.length}`)).toEqual(["General:1", "HR:1", "Medication:2"]);
  });
  it("explains a missing module", () => {
    expect(kbError("knowledge_not_enabled")).toMatch(/isn't switched on/);
  });
});

describe("careers application", () => {
  it("carries the role with the submission instead of dropping it", () => {
    const f = applicationForm("Quality Officer");
    const role = f.fields.find((x) => x.name === "applying_for");
    expect(role).toMatchObject({ defaultValue: "Quality Officer", hidden: true });
    expect(f.successMessage).toMatch(/Quality Officer/);
  });
});

describe("worker Support tab", () => {
  beforeEach(() => { raise.mockReset(); });

  it("shows a failed read as an error with retry, not as 'no requests'", () => {
    mine = q<MyTickets>(undefined, { error: new Error("permission denied for function helpdesk_my_tickets") });
    render(<WorkerSupportTickets />);
    expect(screen.getByText(/Couldn't load your support requests/)).toBeTruthy();
    expect(screen.queryByText(/haven’t raised any/)).toBeNull();
  });

  it("without the Helpdesk, a worker's request goes to the admins and managers — and says how many", () => {
    mine = q<MyTickets>({ enabled: false, route: "managers", can_raise: true, support_contacts: 3, tickets: [] });
    render(<WorkerSupportTickets />);
    fireEvent.click(screen.getByRole("button", { name: /new request/i }));
    expect(screen.getByText(/doesn't use the Helpdesk, so this goes to its admins and managers \(3\)/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Subject/), { target: { value: "Roster clash" } });
    fireEvent.click(screen.getByRole("button", { name: /send request/i }));
    expect(raise).toHaveBeenCalledWith(expect.objectContaining({ subject: "Roster clash" }));
  });

  it("with nobody to notify, says so and offers no form that reaches no one", () => {
    mine = q<MyTickets>({ enabled: false, route: "managers", can_raise: true, support_contacts: 0, tickets: [] });
    render(<WorkerSupportTickets />);
    expect(screen.getByRole("alert").textContent).toMatch(/no admin or manager/);
    expect(screen.queryByRole("button", { name: /new request/i })).toBeNull();
  });

  it("when the account can't raise at all, offers Messages instead", () => {
    const onMessage = vi.fn();
    mine = q<MyTickets>({ enabled: false, route: null, can_raise: false, tickets: [] });
    render(<WorkerSupportTickets onMessageManager={onMessage} />);
    expect(screen.queryByRole("button", { name: /new request/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /open messages/i }));
    expect(onMessage).toHaveBeenCalled();
  });

  it("raises a request through the helpdesk", () => {
    mine = q<MyTickets>({ enabled: true, can_raise: true, tickets: [] });
    render(<WorkerSupportTickets />);
    expect(screen.getByText(/haven’t raised any support requests/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /new request/i }));
    fireEvent.change(screen.getByLabelText(/Subject/), { target: { value: "Payslip missing" } });
    fireEvent.click(screen.getByRole("button", { name: /send request/i }));
    expect(raise).toHaveBeenCalledWith(expect.objectContaining({ subject: "Payslip missing", category: "general", priority: "medium" }));
  });
});
