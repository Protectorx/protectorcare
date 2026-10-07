// Worker support inbox for organisations without the Helpdesk (owner decision 1 Oct): a failed read is
// an error (never "no requests"), requests are listed, and reply / resolve go through the RPC.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import type { SupportRequestsData } from "@/hooks/use-helpdesk";

type Q = { data: SupportRequestsData | undefined; isLoading: boolean; error: unknown; refetch: () => void };
let state: Q;
const respond = vi.fn();
vi.mock("@/hooks/use-helpdesk", () => ({
  useSupportRequests: () => state,
  useRespondSupportRequest: () => ({ mutate: respond, isPending: false }),
}));
vi.mock("@/components/ModuleHeader", () => ({ ModuleHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));

import SupportRequests from "@/pages/SupportRequests";

const ui = (path = "/support-requests") => (
  <HelmetProvider><MemoryRouter initialEntries={[path]}><SupportRequests /></MemoryRouter></HelmetProvider>
);

const req = {
  id: "t1", ref: "HD-000007", subject: "Payslip missing", description: "Not in the app", category: "pay", priority: "high",
  status: "open", requester_kind: "worker", requester_name: "Wendy Worker", channel: "portal", created_at: "2026-10-01T01:00:00Z",
  last_activity_at: "2026-10-01T01:00:00Z", first_response_at: null, resolved_at: null, closed_at: null, target_hours: 8,
  first_response_due: "2026-10-01T09:00:00Z", response_overdue: false, has_login: true, routed_to: "managers", messages: [],
} as unknown as SupportRequestsData["requests"][number];

describe("worker support inbox", () => {
  beforeEach(() => respond.mockReset());

  it("shows a failed load as an error with retry", () => {
    state = { data: undefined, isLoading: false, error: new Error("not_authorised"), refetch: vi.fn() };
    render(ui());
    expect(screen.getByText(/Couldn't load worker support requests/)).toBeTruthy();
    expect(screen.queryByText(/need attention/)).toBeNull();
  });

  it("lists requests and replies / resolves through the RPC", () => {
    state = { data: { helpdesk_enabled: false, counts: { active: 1, resolved: 0 }, requests: [req] }, isLoading: false, error: null, refetch: vi.fn() };
    render(ui("/support-requests?ticket=t1"));
    expect(screen.getByText("Payslip missing")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Reply to the worker/), { target: { value: "Re-sent it" } });
    fireEvent.click(screen.getByRole("button", { name: /send reply/i }));
    expect(respond).toHaveBeenCalledWith({ ticketId: "t1", body: "Re-sent it" }, expect.anything());
    fireEvent.click(screen.getByRole("button", { name: /mark resolved/i }));
    expect(respond).toHaveBeenLastCalledWith(expect.objectContaining({ ticketId: "t1", resolve: true }), expect.anything());
  });

  it("says when nothing needs attention", () => {
    state = { data: { helpdesk_enabled: false, counts: { active: 0, resolved: 0 }, requests: [] }, isLoading: false, error: null, refetch: vi.fn() };
    render(ui());
    expect(screen.getByText(/No worker requests need attention/)).toBeTruthy();
  });
});
