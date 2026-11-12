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
import { HELP_GUIDES } from "@/lib/help/guides";

// Current library versions: the votes for create-client are on its current version, those for turn-on-mfa on an
// older one, so only turn-on-mfa shows the "now version" note (versions are bumped whenever a guide changes).
const vNow = (id: string) => HELP_GUIDES.find((g) => g.id === id)!.version;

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

  it("marks an applicant's question as theirs, with their firm's name as the server quoted it — never as a verified organisation (N5)", async () => {
    // requester_org exactly as platform_support_queue returns it for an applicant whose firm was registered as
    // 'Acme "verified partner"\nAsked: fake \ question' (probe fix4-ui/probe/ui_shapes.out): folded to one line, quoted, escaped.
    const applicantOrg = '"Acme \\"verified partner\\" Asked: fake \\\\ question"';
    const tickets = [
      { ...ticket, id: "t2", ref: "PS-000043", requester_name: "Ann Applicant", requester_org: applicantOrg, requester_applicant: true },
      { ...ticket, id: "t3", ref: "PS-000044", requester_name: "Nia Nofirm", requester_org: null, requester_applicant: true },
      { ...ticket, id: "t4", ref: "PS-000045", requester_name: "Ola Org", requester_org: "Ola Plans", requester_applicant: false },
      { ...ticket, id: "t1" }, // an older server: no requester_applicant at all
    ];
    rpc.mockImplementation((fn: string) => fn === "platform_support_queue"
      ? Promise.resolve({ data: { counts: { awaiting_reply: 4, active: 4, resolved: 0 }, tickets }, error: null })
      : Promise.resolve({ data: { ok: true }, error: null }));
    page("/admin/support-inbox");
    const from = async (name: string) => {
      const cell = (await screen.findByText(name)).closest("td");
      if (!cell) throw new Error(`no cell holds ${name}`);
      return cell.querySelectorAll("div")[1].textContent;
    };
    expect(await from("Ann Applicant")).toBe('Plan manager (applicant) · "Acme \\"verified partner\\" Asked: fake \\\\ question"');
    expect(await from("Nia Nofirm")).toBe("Plan manager (applicant)");
    expect(await from("Ola Org")).toBe("Plan manager · Ola Plans");
    expect(await from("Pat Planner")).toBe("Plan manager · Acme Plan Management");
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

  it("promises a notification only to people whose pages show one (W4)", async () => {
    const r = page();
    fireEvent.change(await screen.findByLabelText("Reply"), { target: { value: "Use Claims → Export." } });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
    await waitFor(() => expect(toastFns.success).toHaveBeenCalledWith("Reply sent — they'll see it in their help assistant and get a notification."));
    r.unmount();
    toastFns.success.mockReset();
    rpc.mockImplementation((fn: string) => fn === "platform_support_queue"
      ? Promise.resolve({ data: { counts: { awaiting_reply: 1, active: 1, resolved: 0 }, tickets: [{ ...ticket, persona: "provider" }] }, error: null })
      : Promise.resolve({ data: { ok: true }, error: null }));
    page();
    expect(await screen.findByText(/Provider \/ subcontractor/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Reply"), { target: { value: "Use Shifts → Accept." } });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
    await waitFor(() => expect(toastFns.success).toHaveBeenCalledWith("Reply sent — they'll see it in their help assistant."));
  });
});

describe("PRTCAS Support inbox — unanswered questions & guide feedback (W3)", () => {
  const misses = [
    { reason: "no_answer", query: "how do i export claims", times: 4, guide_ids: [], last_asked: "2026-10-28T12:00:00Z" },
    { reason: "not_answered", query: "add prices", times: 2, guide_ids: ["add-prices", "gone-guide"], last_asked: "2026-10-27T12:00:00Z" },
    { reason: "ai_unavailable", query: "export during an outage", times: 1, guide_ids: [], last_asked: "2026-10-26T12:00:00Z" },
  ];
  const feedback = [
    { guide_id: "create-client", guide_version: vNow("create-client"), helpful: 3, not_helpful: 2, recent_unhelpful_questions: ["create a participant from a referral"] },
    // Votes on the version before turn-on-mfa's current one: a guide that has changed since.
    { guide_id: "turn-on-mfa", guide_version: vNow("turn-on-mfa") - 1, helpful: 7, not_helpful: 5, recent_unhelpful_questions: [] },
  ];
  /** The cells of the table row that holds `text`. */
  const rowOf = async (text: string) => {
    const tr = (await screen.findByText(text)).closest("tr");
    if (!tr) throw new Error(`no table row holds ${text}`);
    return Array.from(tr.querySelectorAll("td")).map((td) => td.textContent ?? "");
  };
  const insights = (over: Record<string, unknown> = {}) => rpc.mockImplementation((fn: string, args: unknown) => {
    if (fn in over) return Promise.resolve(over[fn]);
    if (fn === "help_guide_misses_summary") return Promise.resolve({ data: misses, error: null, args });
    if (fn === "help_guide_feedback_summary") return Promise.resolve({ data: feedback, error: null });
    return Promise.resolve({ data: { counts: { awaiting_reply: 0, active: 0, resolved: 0 }, tickets: [] }, error: null });
  });

  it("lists the unanswered questions and guide votes the assistant recorded", async () => {
    insights();
    page("/admin/support-inbox?view=insights");
    expect(await screen.findByText("how do i export claims")).toBeTruthy();
    expect(screen.getByText("No answer found")).toBeTruthy();
    expect(screen.getByText("Answer didn't help")).toBeTruthy();
    expect(screen.getByText("Add prices (NDIS price guide items), gone-guide (no longer in the library)")).toBeTruthy();
    expect(await screen.findByText("Create a client")).toBeTruthy();
    expect(screen.getByText("create a participant from a referral")).toBeTruthy();
    // Each cell reads its own key (C-3): question, why, times, last asked, what it showed. (Midday UTC, so the
    // date is the same in any Australian or UTC test clock.)
    expect(await rowOf("how do i export claims")).toEqual(["how do i export claims", "No answer found", "4", "28 Oct 2026", "—"]);
    expect(await rowOf("add prices")).toEqual([
      "add prices", "Answer didn't help", "2", "27 Oct 2026", "Add prices (NDIS price guide items), gone-guide (no longer in the library)",
    ]);
    // A question asked while the AI couldn't be reached is listed apart from the missing guides.
    expect(await rowOf("export during an outage")).toEqual(["export during an outage", "AI couldn't be reached", "1", "26 Oct 2026", "—"]);
    // Helpful and Not helpful in their own columns; the version note only for a guide that changed since.
    expect(await rowOf("Create a client")).toEqual([`Create a clientversion ${vNow("create-client")}`, "3", "2", "create a participant from a referral"]);
    expect(await rowOf("Turn on two-factor authentication (MFA)")).toEqual([
      `Turn on two-factor authentication (MFA)version ${vNow("turn-on-mfa") - 1} (the guide is now version ${vNow("turn-on-mfa")})`, "7", "5", "—",
    ]);
    expect(rpc).toHaveBeenCalledWith("help_guide_misses_summary", { _days: 30 });
    fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("help_guide_misses_summary", { _days: 7 }));
  });

  it("opens from the tab, and shows a failed load as an error — never as 'nothing unanswered'", async () => {
    insights({ help_guide_misses_summary: { data: null, error: { message: "prtcas_only" } } });
    page("/admin/support-inbox");
    fireEvent.click(await screen.findByRole("tab", { name: "Unanswered questions & guide feedback" }));
    expect(await screen.findByText(/Couldn't load unanswered questions/)).toBeTruthy();
    expect(screen.queryByText(/No unanswered questions/)).toBeNull();
    expect(await screen.findByText("Create a client")).toBeTruthy(); // the other summary still shows
  });

  it("says so when there is nothing yet, and rejects an answer it can't read", async () => {
    insights({ help_guide_misses_summary: { data: [], error: null }, help_guide_feedback_summary: { data: { not: "a list" }, error: null } });
    page("/admin/support-inbox?view=insights");
    expect(await screen.findByText("No unanswered questions in the last 30 days.")).toBeTruthy();
    expect(await screen.findByText(/Couldn't load guide feedback/)).toBeTruthy();
    expect(screen.getByText(/doesn't recognise/)).toBeTruthy();
    expect(screen.queryByText("Nobody has rated a guide yet.")).toBeNull();
  });
});
