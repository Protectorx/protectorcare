// Email Campaigns send (G11): truthful page states (load failure is an error, not "no campaigns";
// non-admins see why), the stub banner is gone, send-now / test / schedule go through the RPCs, and
// the delivery summary never claims mail it can't see.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  campaignError, deliverySummary, isEditable, localInputToIso, type DeliveryCounts, type EmailCampaign,
} from "@/lib/email-campaigns";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (fn: string, args?: unknown) => rpc(fn, args) }));
let roles: string[] = ["manager"];
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ tenantId: "t1", hasRole: (r: string) => roles.includes(r) }),
}));
vi.mock("@/components/ModuleHeader", () => ({
  ModuleHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => <div><h1>{title}</h1>{actions}</div>,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import EmailMarketing from "@/pages/EmailMarketing";

const ZERO: DeliveryCounts = {
  queued: 0, skipped_suppressed: 0, pending: 0, sent: 0, held: 0, failed: 0, bounced: 0, complained: 0, suppressed_at_send: 0, duplicate: 0,
};
const draft: EmailCampaign = {
  id: "c1", name: "Spring update", subject: "Spring news", body_html: "<p>Hi</p>", status: "draft", audiences: ["clients"],
  scheduled_at: null, sent_at: null, recipient_count: 0, suppressed_count: 0, last_error: null, test_sent_at: null,
  test_sent_to: null, created_at: "2026-10-01T00:00:00Z", delivery: null,
};
const sent: EmailCampaign = {
  ...draft, id: "c2", name: "Winter update", status: "sent", sent_at: "2026-10-01T02:00:00Z", recipient_count: 3,
  delivery: { ...ZERO, queued: 3, sent: 2, pending: 1, skipped_suppressed: 1 },
};

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}><MemoryRouter><EmailMarketing /></MemoryRouter></QueryClientProvider>
  );
}

describe("email campaign helpers", () => {
  it("maps server errors to plain words and passes unknown ones through", () => {
    expect(campaignError("not_authorised: only …")).toMatch(/admins and managers/);
    expect(campaignError("audience_empty: nobody")).toMatch(/Nobody in the chosen audiences/);
    expect(campaignError("schedule_too_soon: x")).toMatch(/5 minutes/);
    expect(campaignError("boom")).toBe("boom");
    expect(campaignError(null)).toMatch(/try again/);
  });
  it("summarises delivery without claiming what it can't see", () => {
    expect(deliverySummary(null)).toBe("Not sent");
    expect(deliverySummary({ ...ZERO, queued: 3, sent: 1, pending: 1, bounced: 1, skipped_suppressed: 2 }))
      .toBe("1 delivered · 1 waiting in queue · 1 not delivered · 2 skipped (unsubscribed)");
    expect(deliverySummary({ ...ZERO, held: 4 })).toBe("4 held");
    expect(deliverySummary(ZERO)).toBe("Nothing queued");
  });
  it("only drafts, failed and cancelled campaigns can be edited or sent", () => {
    expect(isEditable("draft")).toBe(true);
    expect(isEditable("failed")).toBe(true);
    expect(isEditable("scheduled")).toBe(false);
    expect(isEditable("sent")).toBe(false);
  });
  it("converts the schedule input", () => {
    expect(localInputToIso("")).toBeNull();
    expect(localInputToIso("nonsense")).toBeNull();
    expect(localInputToIso("2026-10-03T09:30")).toMatch(/^2026-10-0\dT/);
  });
  it("sends through the queue as crm mail with an unsubscribe link (server contract)", () => {
    const sql = readFileSync(resolve(__dirname, "../../supabase/migrations/20261002060100_email_campaign_sending.sql"), "utf8");
    expect(sql).toContain("public.enqueue_email('transactional_emails'");
    expect(sql).toContain("'email_category', 'crm'");
    expect(sql).toContain("'unsubscribe_token', p_token");
    expect(sql).toContain("https://prtcas.com.au/unsubscribe?token=");
  });
});

describe("Email Campaigns page", () => {
  beforeEach(() => { rpc.mockReset(); roles = ["manager"]; });

  it("no longer shows the 'Not sending yet' stub", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    render(ui());
    await screen.findByText(/No campaigns yet/);
    expect(screen.queryByText(/Not sending yet/)).toBeNull();
  });

  it("shows a failed load as an error, not as an empty list", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "not_authorised: x" } });
    render(ui());
    await screen.findByText(/Couldn't load campaigns/);
    expect(screen.queryByText(/No campaigns yet/)).toBeNull();
  });

  it("tells a non-admin why they cannot send, without calling the server", () => {
    roles = ["employee"];
    render(ui());
    expect(screen.getByText(/Admins and managers only/)).toBeTruthy();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("lists campaigns with honest delivery state", async () => {
    rpc.mockResolvedValue({ data: [draft, sent], error: null });
    render(ui());
    await screen.findByText("Winter update");
    expect(screen.getByText("2 delivered · 1 waiting in queue · 1 skipped (unsubscribed)")).toBeTruthy();
    expect(screen.getByText("Not sent")).toBeTruthy();
  });

  it("send now confirms the audience count and calls email_campaign_send_now", async () => {
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "email_campaign_list") return { data: [draft], error: null };
      if (fn === "email_campaign_audience") return { data: { clients: 4, partners: 0, leads: 0, unique: 4, suppressed: 1, deliverable: 3 }, error: null };
      if (fn === "email_campaign_send_now") return { data: { queued: 3, suppressed: 1 }, error: null };
      return { data: null, error: { message: "unexpected" } };
    });
    render(ui());
    fireEvent.click(await screen.findByRole("button", { name: /send now/i }));
    await screen.findByText(/haven't sent yourself a test/);
    await waitFor(() => expect(screen.getByText(/This queues/)).toBeTruthy());
    const confirm = screen.getAllByRole("button", { name: /send now/i }).at(-1)!;
    fireEvent.click(confirm);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("email_campaign_send_now", { p_id: "c1" }));
  });

  it("test send goes to the caller via email_campaign_send_test", async () => {
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "email_campaign_list") return { data: [draft], error: null };
      if (fn === "email_campaign_send_test") return { data: { to: "me@example.test" }, error: null };
      return { data: null, error: { message: "unexpected" } };
    });
    render(ui());
    fireEvent.click(await screen.findByRole("button", { name: /test to me/i }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("email_campaign_send_test", { p_id: "c1" }));
  });
});
