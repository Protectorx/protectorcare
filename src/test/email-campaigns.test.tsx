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
  campaignError, deliveryReadiness, deliverySummary, isEditable, localInputToIso, sendBlockedReason, sendNowMessage, testSendMessage,
  type DeliveryCounts, type EmailCampaign,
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
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
// Settings → Email domain's configuration check (tenant-email-domain `config`): is Amazon SES set up?
type ConfigQ = { data?: { ses_configured: boolean; region: string; feedback_configured: boolean }; isError: boolean; error: Error | null; isFetching: boolean; refetch: () => void };
const READY: ConfigQ = { data: { ses_configured: true, region: "ap-southeast-2", feedback_configured: true }, isError: false, error: null, isFetching: false, refetch: vi.fn() };
let emailConfig: ConfigQ = READY;
vi.mock("@/hooks/use-email-domain", () => ({ useEmailDomainConfig: () => emailConfig }));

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
    expect(campaignError("app_url_not_configured: the app's address is not set")).toMatch(/web address isn't set up/);
    // Q51: the database's plain refusal (PT409, no hint) gets the same words
    expect(campaignError("app_url_not_configured: email links can't be built yet because the app's address isn't set up")).toMatch(/web address isn't set up/);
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
    // The unsubscribe link is the app's own page, from the database's one app-address setting, never the
    // marketing site (board task CFG2; supabase/tests/app_url_setting_regression.sql).
    const now = readFileSync(resolve(__dirname, "../../supabase/migrations/20261225022500_app_url_setting.sql"), "utf8");
    expect(now).toContain("create or replace function public._email_campaign_html");
    expect(now).toContain("v_url || '/unsubscribe?token=' || p_token");
    // read first, for every message: no setting, no mail
    expect(now).toContain("declare v_url text := public.app_url();");
    expect(now.split("create or replace function public._email_campaign_html")[1].split("$$;")[0]).not.toMatch(/prtcas\.com\.au/);
  });
});

describe("Email Campaigns page", () => {
  beforeEach(() => { rpc.mockReset(); roles = ["manager"]; emailConfig = READY; Object.values(toast).forEach((f) => f.mockReset()); });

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
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/^Queued 3 emails · 1 skipped .*Delivery updates as the queue sends\.$/)));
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

// E2E #11: with Amazon SES not configured, "Send now" said "Queued 7 emails…" and nothing on the page
// said that none of it would be delivered (queued mail is dropped after the queue's one-hour limit).
describe("honest delivery when outbound email isn't set up", () => {
  const ZEROD: DeliveryCounts = { ...ZERO };
  it("deliveryReadiness follows the configuration check", () => {
    expect(deliveryReadiness({ data: { ses_configured: true } })).toBe("ready");
    expect(deliveryReadiness({ data: { ses_configured: false } })).toBe("not_configured");
    expect(deliveryReadiness({ isError: true })).toBe("unknown");
    expect(deliveryReadiness({})).toBe("checking");
  });
  it("only a known-good setup reports success; otherwise the toast says what will happen", () => {
    expect(sendNowMessage({ queued: 7, suppressed: 0 }, "ready")).toEqual({ tone: "success", text: "Queued 7 emails. Delivery updates as the queue sends." });
    expect(sendNowMessage({ queued: 7, suppressed: 0 }, "not_configured")).toMatchObject({ tone: "warning", text: expect.stringMatching(/None of it will be delivered/) });
    expect(sendNowMessage({ queued: 1, suppressed: 2 }, "unknown")).toMatchObject({ tone: "warning", text: expect.stringMatching(/^Queued 1 email · 2 skipped.*Couldn't confirm/) });
    expect(testSendMessage("me@x.test", "ready").tone).toBe("success");
    expect(testSendMessage("me@x.test", "not_configured")).toMatchObject({ tone: "warning", text: expect.stringMatching(/won't arrive/) });
    expect(sendBlockedReason("not_configured")).toMatch(/Amazon SES/);
    expect(sendBlockedReason("ready")).toBeNull();
    expect(sendBlockedReason("unknown")).toBeNull();
  });
  it("a campaign's waiting mail says it is not being sent", () => {
    expect(deliverySummary({ ...ZEROD, queued: 7, pending: 7 }, "not_configured")).toBe("7 waiting in queue — not being sent (email isn't set up)");
    expect(deliverySummary({ ...ZEROD, queued: 7, pending: 7 })).toBe("7 waiting in queue");
  });

  beforeEach(() => { rpc.mockReset(); roles = ["manager"]; Object.values(toast).forEach((f) => f.mockReset()); });

  it("SES not configured: the page says so and Send now / Test to me are off", async () => {
    emailConfig = { ...READY, data: { ses_configured: false, region: "ap-southeast-2", feedback_configured: false } };
    rpc.mockImplementation(async (fn: string) => (fn === "email_campaign_list" ? { data: [draft, { ...sent, delivery: { ...ZEROD, queued: 7, pending: 7 } }], error: null } : { data: null, error: { message: "unexpected" } }));
    render(ui());
    expect(await screen.findByText("Email isn't being delivered")).toBeTruthy();
    expect(screen.getByTestId("campaign-email-not-set-up").textContent).toMatch(/Amazon SES is not configured/);
    const sendNow = await screen.findByRole("button", { name: /send now/i });
    const test = screen.getByRole("button", { name: /test to me/i });
    expect(sendNow).toBeDisabled();
    expect(test).toBeDisabled();
    expect(sendNow.getAttribute("title")).toMatch(/nothing would be delivered/);
    fireEvent.click(sendNow);
    fireEvent.click(test);
    expect(rpc).not.toHaveBeenCalledWith("email_campaign_send_now", expect.anything());
    expect(rpc).not.toHaveBeenCalledWith("email_campaign_send_test", expect.anything());
    expect(screen.getByText("7 waiting in queue — not being sent (email isn't set up)")).toBeTruthy();
  });

  it("SES not configured: scheduling is allowed but warns", async () => {
    emailConfig = { ...READY, data: { ses_configured: false, region: "ap-southeast-2", feedback_configured: false } };
    rpc.mockResolvedValue({ data: [draft], error: null });
    render(ui());
    fireEvent.click(await screen.findByRole("button", { name: /schedule/i }));
    expect(await screen.findByTestId("schedule-email-not-set-up")).toBeTruthy();
  });

  it("configuration check failed: says it couldn't check, sending stays possible, and the result is a warning not a success", async () => {
    emailConfig = { data: undefined, isError: true, error: new Error("Only company admins and managers can check the email configuration"), isFetching: false, refetch: vi.fn() };
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "email_campaign_list") return { data: [draft], error: null };
      if (fn === "email_campaign_audience") return { data: { clients: 7, partners: 0, leads: 0, unique: 7, suppressed: 0, deliverable: 7 }, error: null };
      if (fn === "email_campaign_send_now") return { data: { queued: 7, suppressed: 0 }, error: null };
      return { data: null, error: { message: "unexpected" } };
    });
    render(ui());
    expect(await screen.findByText("Couldn't check whether email is being delivered")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /send now/i }));
    await screen.findByText(/Couldn't confirm that outbound email is set up — the mail may not be delivered/);
    await waitFor(() => expect(screen.getByText(/This queues/)).toBeTruthy());
    fireEvent.click(screen.getAllByRole("button", { name: /send now/i }).at(-1)!);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("email_campaign_send_now", { p_id: "c1" }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(expect.stringMatching(/^Queued 7 emails\. Couldn't confirm/), expect.anything()));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("while the check is still answering, Test to me (no confirm step) waits; so does the Send now confirm", async () => {
    // Reviewer follow-up: a test could be queued in the moment before the check said SES isn't set up.
    emailConfig = { data: undefined, isError: false, error: null, isFetching: true, refetch: vi.fn() };
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "email_campaign_list") return { data: [draft], error: null };
      if (fn === "email_campaign_audience") return { data: { clients: 7, partners: 0, leads: 0, unique: 7, suppressed: 0, deliverable: 7 }, error: null };
      return { data: null, error: { message: "unexpected" } };
    });
    render(ui());
    const test = await screen.findByRole("button", { name: /test to me/i });
    expect(test).toBeDisabled();
    expect(test.getAttribute("title")).toMatch(/Checking that outbound email is set up/);
    fireEvent.click(test);
    expect(rpc).not.toHaveBeenCalledWith("email_campaign_send_test", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: /send now/i }));
    await screen.findByText(/Checking that outbound email is set up…/);
    await waitFor(() => expect(screen.getByText(/This queues/)).toBeTruthy());
    expect(screen.getAllByRole("button", { name: /send now/i }).at(-1)).toBeDisabled();
  });

  it("the configuration check is open to campaign senders, the domain actions stay admin-only", () => {
    const fn = readFileSync(resolve(__dirname, "../../supabase/functions/tenant-email-domain/index.ts"), "utf8");
    const config = fn.indexOf('if (action === "config") {');
    const canSend = fn.indexOf('db.rpc("_email_campaign_can_manage"');
    const adminGate = fn.indexOf('if (isAdmin !== true) return json({ error: "Only a company admin can manage the email domain" }, 403);');
    const actions = fn.indexOf('if (!["add", "check", "remove"].includes(action))');
    expect(config).toBeGreaterThan(0);
    expect(canSend).toBeGreaterThan(config);
    expect(adminGate).toBeGreaterThan(canSend);
    expect(actions).toBeGreaterThan(adminGate);
  });
});
