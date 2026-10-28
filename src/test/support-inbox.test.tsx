// The PRTCAS support inbox (help assistant upgrade PR D): questions handed over from the help assistant are
// listed with what was sent, a reply or an internal note goes through platform_support_post, status
// changes through platform_support_set_status, and a failed load is shown as an error, not "no questions".
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const { rpc, toastFns } = vi.hoisted(() => ({ rpc: vi.fn(), toastFns: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a), dbUntyped: {} }));
vi.mock("sonner", () => ({ toast: toastFns }));
vi.mock("@/components/ModuleHeader", () => ({ ModuleHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));

import SupportInbox from "@/pages/admin/SupportInbox";

const ticket = {
  id: "t1", ref: "PS-000042", subject: "Help assistant: how do I export claims", status: "open", persona: "plan_manager",
  description: "Message: the export button is greyed out\n\nFrom the help assistant:\nAsked: how do I export claims\nNo answer found",
  requester_name: "Pat Planner", requester_org: "Acme Plan Management", requester_email: "pat@acme.example",
  assignee_name: null, created_at: "2026-10-28T00:00:00Z", last_activity_at: "2026-10-28T01:00:00Z", awaiting_reply: true,
  messages: [{ id: "m1", author_kind: "support", author_name: "Sam", body: "Checked their plan", is_internal: true, created_at: "2026-10-28T00:30:00Z" }],
};
const page = (path = "/admin/support-inbox?ticket=t1") => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<HelmetProvider><QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><SupportInbox /></MemoryRouter></QueryClientProvider></HelmetProvider>);
};

beforeEach(() => {
  rpc.mockReset();
  Object.values(toastFns).forEach((f) => f.mockReset());
  rpc.mockImplementation((fn: string) => fn === "platform_support_queue"
    ? Promise.resolve({ data: { counts: { awaiting_reply: 1, active: 1, resolved: 0 }, tickets: [ticket] }, error: null })
    : Promise.resolve({ data: { ok: true }, error: null }));
});

describe("PRTCAS Support inbox", () => {
  it("shows a failed load as an error, not 'no open questions'", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "prtcas_only" } });
    page();
    expect(await screen.findByText(/Couldn't load support questions/)).toBeTruthy();
    expect(screen.queryByText("No open questions.")).toBeNull();
  });

  it("lists a handed-over question with who sent it and what the assistant sent", async () => {
    page();
    expect(await screen.findByText("Help assistant: how do I export claims")).toBeTruthy();
    expect(screen.getByText("Plan manager · Acme Plan Management")).toBeTruthy();
    expect(screen.getByText(/the export button is greyed out/)).toBeTruthy(); // opened from ?ticket=
    expect(screen.getByText("Internal")).toBeTruthy();
    expect(screen.getByRole("link", { name: "pat@acme.example" }).getAttribute("href")).toBe("mailto:pat@acme.example");
  });

  it("sends a reply, or an internal note, through the RPC", async () => {
    page();
    fireEvent.change(await screen.findByLabelText("Reply"), { target: { value: "Turn on Claims export in Settings." } });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("platform_support_post", { _ticket_id: "t1", _body: "Turn on Claims export in Settings.", _internal: false }));
    await waitFor(() => expect(toastFns.success).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText("Reply"), { target: { value: "Their plan has no export module" } });
    fireEvent.click(screen.getByLabelText("Internal note (not sent to them)"));
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("platform_support_post", { _ticket_id: "t1", _body: "Their plan has no export module", _internal: true }));
  });

  it("marks a question resolved and explains a refusal", async () => {
    page();
    fireEvent.click(await screen.findByRole("button", { name: "Mark resolved" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("platform_support_set_status", { _ticket_id: "t1", _status: "resolved" }));
    rpc.mockImplementation((fn: string) => fn === "platform_support_queue"
      ? Promise.resolve({ data: { counts: { awaiting_reply: 1, active: 1, resolved: 0 }, tickets: [ticket] }, error: null })
      : Promise.resolve({ data: null, error: { message: "ticket_closed" } }));
    fireEvent.click(screen.getByRole("button", { name: "Mark resolved" }));
    await waitFor(() => expect(toastFns.error).toHaveBeenCalledWith("This question is closed."));
  });
});
