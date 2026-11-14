// The floating help assistant: role/module filtering in the panel, keyword answers with numbered
// steps and "Take me there" links, honest "no guide" answers, AI only when the AI module is on (and
// only guide ids come back — steps are always the library's), feedback stored via the RPC.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";

let auth: { user: { id: string } | null; roles: string[]; isReadOnly: boolean; tenant: { id: string } | null };
let enabled: string[];
let modulesError: unknown = null;
const invoke = vi.fn();
const rpc = vi.fn();

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ ...auth, hasRole: (r: string) => auth.roles.includes(r) }) }));
vi.mock("@/hooks/use-tenant-modules", () => ({
  useTenantModules: () => ({ isModuleEnabled: (id: string) => enabled.includes(id), isLoading: false, error: modulesError }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a) }));

import { HelpAssistant } from "@/components/help/HelpAssistant";
import { HELP_GUIDES } from "@/lib/help/guides";
import { ALL_GUIDES } from "@/lib/help/library";

const renderAt = (path = "/dashboard") => render(<MemoryRouter initialEntries={[path]}><HelpAssistant /></MemoryRouter>);
const openPanel = () => fireEvent.click(screen.getByRole("button", { name: "Open the help assistant" }));
const ask = (text: string) => {
  fireEvent.change(screen.getByLabelText("Your question"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
};
/** What supabase-js returns for a non-2xx answer: its context is the Response with the contract's body. */
const aiError = (status: number, body: Record<string, unknown>) => ({
  data: null,
  error: Object.assign(new Error("Edge Function returned a non-2xx status code"), {
    name: "FunctionsHttpError", context: new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }),
  }),
});
const missCalls = () => rpc.mock.calls.filter((c) => c[0] === "submit_help_guide_miss");
const callsFor = (mode: string) => invoke.mock.calls.filter((c) => (c[1] as { body?: { mode?: string } })?.body?.mode === mode);
const guideCalls = () => callsFor("help_guide");
/** ai-assistant's help_status for staff whose organisation has the guide picker. */
const PICKER_ON = {
  configured: true, provider: "anthropic", model: "claude-haiku-4-5-20251001",
  written_answers_available: true, guide_picker_available: true, reason: null,
};
/**
 * ai-assistant by mode: help_status answers `status` (the picker available, by default); each help_guide
 * call takes the next of `guide` (the last one repeats).
 */
const aiReplies = (guide: unknown[], status: unknown = { data: PICKER_ON, error: null }) => {
  let n = 0;
  invoke.mockImplementation(async (_fn: string, opts: { body?: { mode?: string } }) =>
    opts?.body?.mode === "help_status" ? status : guide[Math.min(n++, guide.length - 1)]);
};
const description = () => {
  const dialog = screen.getByRole("dialog");
  return document.getElementById(dialog.getAttribute("aria-describedby") ?? "")?.textContent ?? "";
};
const AI_SENTENCE = /If no guide matches your words, AI looks for the closest guide/;

beforeEach(() => {
  auth = { user: { id: "u1" }, roles: ["manager"], isReadOnly: false, tenant: { id: "t1" } };
  enabled = ["client-management"];
  modulesError = null;
  invoke.mockReset();
  rpc.mockReset();
  // Conversation history (PR C) is saved through the same RPC helper; answer it like the server would.
  let seq = 0;
  rpc.mockImplementation(async (fn: string) =>
    fn === "help_conversation_start" ? { data: "conv-1", error: null }
    : fn === "help_conversation_add_turn" ? { data: { id: `turn-${++seq}`, seq }, error: null }
    : { data: null, error: null });
});

describe("HelpAssistant", () => {
  it("is not shown signed out, on public pages, or in the phone app", () => {
    auth.user = null;
    const { unmount } = renderAt();
    expect(screen.queryByRole("button", { name: "Open the help assistant" })).toBeNull();
    unmount();
    auth.user = { id: "u1" };
    for (const p of ["/login", "/careers", "/m/today"]) {
      const r = renderAt(p);
      expect(screen.queryByRole("button", { name: "Open the help assistant" })).toBeNull();
      r.unmount();
    }
  });

  it("is not shown to a signed-in account with no organisation (onboarding, tenant-less partner)", () => {
    auth.roles = ["company_admin"];
    auth.tenant = null;
    renderAt("/entity");
    expect(screen.queryByRole("button", { name: "Open the help assistant" })).toBeNull();
  });

  it("opens as an accessible dialog and answers 'how do I add prices' with numbered steps and links", () => {
    renderAt();
    openPanel();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Help assistant")).toBeTruthy();
    ask("How do I add prices?");
    const section = screen.getByRole("region", { name: "Add prices (NDIS price guide items)" });
    const steps = within(section).getAllByRole("listitem");
    expect(steps.length).toBeGreaterThanOrEqual(5);
    const links = within(section).getAllByRole("link", { name: /Take me there/ });
    expect(links.some((a) => a.getAttribute("href") === "/client-management?tab=pricing")).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("hides guides for roles and modules the user doesn't have", () => {
    auth.roles = ["employee"];
    renderAt();
    openPanel();
    ask("how do I add prices");
    expect(screen.queryByRole("region", { name: "Add prices (NDIS price guide items)" })).toBeNull();
    expect(screen.getByText("I don't have a guide for that.")).toBeTruthy();
  });

  it("says it has no guide, without calling AI, when the AI module is off", () => {
    renderAt();
    openPanel();
    ask("what's the weather tomorrow");
    expect(screen.getByText("I don't have a guide for that.")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("asks AI for guide ids when the AI module is on, and shows only library steps for real visible guides", async () => {
    enabled = ["client-management", "ai"];
    aiReplies([{ data: { guide_ids: ["create-client", "add-employee"] }, error: null }]);
    renderAt();
    openPanel();
    ask("onboarding somebody fresh 430123456");
    await waitFor(() => expect(screen.getByRole("region", { name: "Create a client" })).toBeTruthy());
    // hr is off for this tenant, so the AI's second pick is not shown.
    expect(screen.queryByRole("region", { name: "Add an employee" })).toBeNull();
    const body = guideCalls()[0][1].body;
    expect(body.mode).toBe("help_guide");
    expect(body.question).not.toContain("430123456");
    expect(body.catalogue.map((c: { id: string }) => c.id)).not.toContain("add-employee");
    expect(Object.keys(body.catalogue[0]).sort()).toEqual(["id", "keywords", "summary", "title"]);
  });

  it("an AI failure is reported, not shown as a silent empty answer", async () => {
    enabled = ["client-management", "ai"];
    aiReplies([{ data: null, error: new Error("503") }]);
    renderAt();
    openPanel();
    ask("zzz qqq");
    expect(await screen.findByText("I couldn't get an answer from the AI.")).toBeTruthy();
    expect(screen.getByText(/Something went wrong getting an AI answer\. No guide matched your words — try other words/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Talk to a person/ })).toBeTruthy();
  });

  it("stores helpful / not helpful feedback per guide version and reports failures", async () => {
    const base = rpc.getMockImplementation()!;
    let feedbackCalls = 0;
    rpc.mockImplementation(async (fn: string, args: unknown) =>
      fn === "submit_help_guide_feedback"
        ? (++feedbackCalls === 1 ? { data: null, error: { message: "boom" } } : { data: {}, error: null })
        : base(fn, args));
    renderAt();
    openPanel();
    ask("create a client");
    fireEvent.click(screen.getByRole("button", { name: "Not helpful: Create a client" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Couldn't save your feedback/));
    fireEvent.click(screen.getByRole("button", { name: "Not helpful: Create a client" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/improve this guide/));
    expect(rpc.mock.calls.filter((c) => c[0] === "submit_help_guide_feedback").at(-1)?.[1]).toEqual(expect.objectContaining({
      _guide_id: "create-client", _guide_version: HELP_GUIDES.find((g) => g.id === "create-client")!.version, _helpful: false, _surface: "desktop",
    }));
  });

  it("says when the module list couldn't be read instead of silently hiding guides", () => {
    modulesError = new Error("x");
    renderAt();
    openPanel();
    expect(screen.getByText(/Couldn't check which modules/)).toBeTruthy();
  });
});

describe("HelpAssistant — AI failures by error code (guide picker)", () => {
  beforeEach(() => { enabled = ["client-management", "ai"]; });

  it("AI not set up: says so, never 'try again', keeps a person on offer, and counts the question as unanswered", async () => {
    aiReplies([aiError(503, { error: "ai_not_configured", detail: "AI answers aren't set up on ProtectorCare yet." })]);
    renderAt();
    openPanel();
    ask("zzz qqq");
    const note = await screen.findByText(/AI search isn't set up yet, so the AI wasn't asked\./);
    expect(note.textContent).not.toMatch(/just now|in a minute|ask again|try again/i);
    expect(screen.getByRole("button", { name: /Talk to a person/ })).toBeTruthy();
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect(missCalls()[0][1]).toMatchObject({ _reason: "no_answer" });
    // The call carries a client deadline, so a hung provider can't keep "Looking for an answer…" up forever.
    expect(guideCalls()[0][1]).toMatchObject({ timeout: 30_000 });
  });

  it("a rate limit says when to ask again; a used-up allowance says when it resets, then the picker stops", async () => {
    aiReplies([
      aiError(429, { error: "rate_limited", retry_after_seconds: 60 }),
      aiError(429, { error: "usage_limit", retry_after_seconds: 5 * 3600 }),
    ]);
    renderAt();
    openPanel();
    ask("zzz qqq");
    expect(await screen.findByText(/AI search is paused for now — too many questions went to the AI in a short time\. You can ask again in about a minute\./)).toBeTruthy();
    // A passing limit: the picker is still offered.
    expect(description()).toMatch(AI_SENTENCE);
    ask("qqq zzz");
    expect(await screen.findByText(/Your organisation's monthly AI allowance is used up\. It resets in about 5 hours\./)).toBeTruthy();
    // The limit is an outage, not a missing guide; the used-up allowance is a question no guide answered.
    await waitFor(() => expect(missCalls().map((c) => c[1]._reason)).toEqual(["ai_unavailable", "no_answer"]));
    // Asking again can't fix the allowance: the picker isn't promised or called again this session (UX-R6).
    expect(description()).not.toMatch(AI_SENTENCE);
    ask("zzq qzz");
    expect(await screen.findByText("I don't have a guide for that.")).toBeTruthy();
    expect(guideCalls()).toHaveLength(2);
  });

  it("a transient provider error or our own timeout says asking again may work, and is counted as an outage", async () => {
    aiReplies([
      aiError(503, { error: "ai_provider_error" }),
      { data: null, error: Object.assign(new Error("x"), { name: "FunctionsFetchError", context: { name: "AbortError" } }) },
    ]);
    renderAt();
    openPanel();
    ask("zzz qqq");
    expect(await screen.findByText(/The AI service had a problem just now\. Asking again in a little while may work\./)).toBeTruthy();
    ask("qqq zzz");
    expect(await screen.findByText(/The AI didn't answer in time\. Asking again may work\./)).toBeTruthy();
    // Not a missing guide (UX-R5): counted apart, as 'ai_unavailable'.
    await waitFor(() => expect(missCalls().map((c) => c[1]._reason)).toEqual(["ai_unavailable", "ai_unavailable"]));
    expect(description()).toMatch(AI_SENTENCE);
  });

  it("failures that never reached the AI (a gateway page, an expired session) aren't counted as missing guides", async () => {
    aiReplies([
      aiError(502, { message: "Bad gateway" }),
      { data: null, error: Object.assign(new Error("x"), { name: "FunctionsHttpError", context: new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }) }) },
    ]);
    renderAt();
    openPanel();
    ask("zzz qqq");
    expect(await screen.findByText(/Something went wrong getting an AI answer\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Talk to a person/ })).toBeTruthy();
    await waitFor(() => expect(missCalls().map((c) => c[1]._reason)).toEqual(["ai_unavailable"]));
    // A gateway page isn't known to last: the picker stays on offer (worded without a retry promise).
    expect(description()).toMatch(AI_SENTENCE);
    ask("qqq zzz");
    expect(await screen.findByText(/Your session has expired — sign in again/)).toBeTruthy();
    await waitFor(() => expect(missCalls().map((c) => c[1]._reason)).toEqual(["ai_unavailable", "ai_unavailable"]));
    // An expired session lasts until they sign in again: no more AI promise this session.
    expect(description()).not.toMatch(AI_SENTENCE);
    expect(guideCalls()).toHaveLength(2);
  });

  it("ProtectorCare's own AI account refusing is said plainly, never as the organisation's allowance or 'try again'", async () => {
    aiReplies([aiError(503, { error: "platform_ai_unavailable", detail: "ProtectorCare's AI provider account has no credit left." })]);
    renderAt();
    openPanel();
    ask("zzz qqq");
    const note = await screen.findByText(/AI search isn't working on ProtectorCare at the moment — ProtectorCare's AI provider is refusing its requests/);
    expect(note.textContent).not.toMatch(/allowance|again|in a minute|just now/i);
    expect(screen.getByRole("button", { name: /Talk to a person/ })).toBeTruthy();
    await waitFor(() => expect(missCalls().map((c) => c[1]._reason)).toEqual(["ai_unavailable"]));
    expect(description()).not.toMatch(AI_SENTENCE);
  });
});

describe("HelpAssistant — the guide picker follows help_status (UX-R6)", () => {
  beforeEach(() => { enabled = ["client-management", "ai"]; });

  it("asks help_status when opened, and promises and calls the picker only when it says the picker runs", async () => {
    aiReplies([{ data: { guide_ids: [] }, error: null }]);
    renderAt();
    expect(callsFor("help_status")).toHaveLength(0); // not on every page load: only when the panel opens
    openPanel();
    await waitFor(() => expect(description()).toMatch(AI_SENTENCE));
    expect(callsFor("help_status")).toHaveLength(1);
    expect(callsFor("help_status")[0][1]).toMatchObject({ body: { mode: "help_status" }, timeout: 30_000 });
  });

  it("AI not set up per help_status: no AI promise and no AI call — a plain 'no guide', counted as unanswered", async () => {
    aiReplies([{ data: { guide_ids: ["create-client"] }, error: null }], {
      data: { configured: false, provider: null, model: null, written_answers_available: false, guide_picker_available: false, reason: "ai_not_configured" },
      error: null,
    });
    renderAt();
    openPanel();
    await waitFor(() => expect(callsFor("help_status")).toHaveLength(1));
    ask("zzz qqq");
    expect(await screen.findByText("I don't have a guide for that.")).toBeTruthy();
    expect(screen.queryByText(/I couldn't get an answer from the AI/)).toBeNull();
    expect(description()).toBe("Step-by-step guides for this app.");
    expect(guideCalls()).toHaveLength(0);
    await waitFor(() => expect(missCalls().map((c) => c[1]._reason)).toEqual(["no_answer"]));
  });

  it("help_status refusing the account is a 'no', not a failed check: no AI promise, no AI call, no error", async () => {
    aiReplies([{ data: { guide_ids: ["create-client"] }, error: null }], aiError(403, { error: "forbidden" }));
    renderAt();
    openPanel();
    await waitFor(() => expect(callsFor("help_status")).toHaveLength(1));
    ask("zzz qqq");
    expect(await screen.findByText("I don't have a guide for that.")).toBeTruthy();
    expect(screen.queryByText(/Couldn't check whether AI search is available/)).toBeNull();
    expect(description()).toBe("Step-by-step guides for this app.");
    expect(guideCalls()).toHaveLength(0);
    ask("qqq zzz");
    await waitFor(() => expect(screen.getAllByText("I don't have a guide for that.")).toHaveLength(2));
    expect(callsFor("help_status")).toHaveLength(1); // an answer, so not asked again
  });

  it("a help_status check that fails is said, the AI isn't asked, and the next question checks again", async () => {
    let checks = 0;
    invoke.mockImplementation(async (_fn: string, opts: { body?: { mode?: string } }) => {
      if (opts?.body?.mode !== "help_status") return { data: { guide_ids: ["create-client"] }, error: null };
      return ++checks <= 2 ? aiError(503, { error: "ai_provider_error" }) : { data: PICKER_ON, error: null };
    });
    renderAt();
    openPanel();
    await waitFor(() => expect(checks).toBe(1));
    expect(description()).not.toMatch(AI_SENTENCE); // not known, so not promised
    ask("zzz qqq");
    expect(await screen.findByText(/Couldn't check whether AI search is available \(the check couldn't run just now\), so the AI wasn't asked\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Talk to a person/ })).toBeTruthy();
    expect(guideCalls()).toHaveLength(0);
    await waitFor(() => expect(missCalls().map((c) => c[1]._reason)).toEqual(["ai_unavailable"]));
    ask("qqq zzz");
    expect(await screen.findByRole("region", { name: "Create a client" })).toBeTruthy();
    expect(checks).toBe(3);
    expect(guideCalls()).toHaveLength(1);
  });
});

describe("HelpAssistant — a worker on /worker gets the guides written for workers (docs programme WP1b)", () => {
  it("guide cards from keyword search, the worker's own examples, never an admin's — and no AI call", async () => {
    auth = { user: { id: "w1" }, roles: ["employee"], isReadOnly: false, tenant: { id: "t1" } };
    renderAt("/worker");
    openPanel();
    const dialog = screen.getByRole("dialog");
    expect(description()).toBe("Step-by-step guides for this app.");
    expect(within(dialog).queryByText(/Nothing has been written|can't answer questions/)).toBeNull();
    // The worker's own examples (HELP_EXAMPLES.worker), answered by the worker guides (docs WP9).
    expect(within(dialog).getByText("Ask how to do something — for example “submit my timesheet” or “request leave”.")).toBeTruthy();
    expect(within(dialog).queryByText(/add prices|turn on MFA/)).toBeNull();
    // Only guides written for workers: the account guides marked personas: ["worker"] and the generated worker
    // guides (docs WP9), none of the staff guides.
    const workerGuides = ALL_GUIDES.filter((g) => g.surface === "desktop" && g.personas?.includes("worker"));
    expect(workerGuides.length).toBeGreaterThan(0);
    expect(within(dialog).getByText(`All guides (${workerGuides.length})`)).toBeTruthy();
    ask("change my password");
    expect(await screen.findByRole("region", { name: "Change your password" })).toBeTruthy();
    ask("how do I add prices");
    expect(await screen.findByText("I don't have a guide for that.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Add prices (NDIS price guide items)" })).toBeNull();
    expect(screen.getByText("Try other words, or browse all guides below.")).toBeTruthy();
    // The AI guide picker stays staff-only (owner decision D4): not even help_status is asked.
    expect(invoke).not.toHaveBeenCalled();
    await waitFor(() => expect(missCalls().map((c) => c[1]._reason)).toEqual(["no_answer"]));
  });

  it("an unanswered question can go to a person; no notification bell is promised on /worker (W4)", async () => {
    auth = { user: { id: "w1" }, roles: ["employee"], isReadOnly: false, tenant: { id: "t1" } };
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_conversation_start" ? { data: "conv-w", error: null }
      : fn === "help_conversation_add_turn" ? { data: { id: "turn-1", seq: 1 }, error: null }
      : fn === "help_handover_route" ? { data: { to: "organisation", desk: "managers" }, error: null }
      : fn === "help_handover" ? { data: { to: "organisation", desk: "managers", ref: "HD-000007" }, error: null }
      : { data: null, error: null });
    renderAt("/worker");
    openPanel();
    // Guides to answer from: a person is offered once something has been asked, not before.
    expect(screen.queryByRole("button", { name: /Talk to a person/ })).toBeNull();
    // A question no worker guide answers (pay slips have a worker guide since docs WP9).
    ask("how do I add prices");
    fireEvent.click(await screen.findByRole("button", { name: /Talk to a person/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Send to a person/ }));
    expect(await screen.findByText(/Sent to your organisation's admins and managers/)).toBeTruthy();
    expect(rpc.mock.calls.find((c) => c[0] === "help_conversation_start")?.[1]).toMatchObject({ _persona: "worker", _question: "how do I add prices" });
    expect(rpc.mock.calls.find((c) => c[0] === "help_handover")?.[1]).toEqual({ _conversation_id: "conv-w", _message: null });
    expect(screen.getByText(/A person will reply here and under Your questions/)).toBeTruthy();
    expect(screen.queryByText(/you'll get a notification/)).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });
});

// A firm that isn't active yet (an applicant) has no guides until owner decision D3, and the screen library
// is empty, so it is the persona with nothing to answer from.
const applicantEntities = { data: [{ entity_type: "plan_management", status: "onboarding", member_role: "owner" }], error: null };

describe("HelpAssistant — a persona with nothing to answer from (an applicant firm; empty screen library)", () => {
  it("is told plainly, offered a person first, and never shown admin examples", async () => {
    auth = { user: { id: "a1" }, roles: [], isReadOnly: false, tenant: null };
    rpc.mockImplementation(async (fn: string) =>
      fn === "get_my_entities" ? applicantEntities
      : fn === "help_conversation_start" ? { data: "conv-a", error: null }
      : fn === "help_conversation_add_turn" ? { data: { id: "turn-1", seq: 1 }, error: null }
      : fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
      : fn === "help_handover" ? { data: { to: "protectorcare", ref: "HD-000007" }, error: null }
      : { data: null, error: null });
    renderAt("/entity");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/Nothing has been written for these pages yet, so the assistant can't answer questions here/)).toBeTruthy();
    expect(within(dialog).getByText(/I can't answer questions on this page yet/)).toBeTruthy();
    expect(within(dialog).queryByText(/add prices|turn on MFA|All guides/)).toBeNull();
    // "Talk to a person" before anything is asked: the question goes in the hand-over itself.
    fireEvent.click(within(dialog).getByRole("button", { name: /Talk to a person/ }));
    const send = await screen.findByRole("button", { name: /Send to a person/ });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Your question for the person"), { target: { value: "when will my firm be approved" } });
    fireEvent.click(send);
    expect(await screen.findByText(/Sent to the ProtectorCare support team/)).toBeTruthy();
    expect(rpc.mock.calls.find((c) => c[0] === "help_conversation_start")?.[1]).toMatchObject({ _persona: "plan_manager", _question: "when will my firm be approved" });
    expect(rpc.mock.calls.find((c) => c[0] === "help_conversation_add_turn")?.[1]).toMatchObject({ _kind: "question", _text: "when will my firm be approved" });
    expect(rpc.mock.calls.find((c) => c[0] === "help_handover")?.[1]).toEqual({ _conversation_id: "conv-a", _message: null });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("sending again after a failed send doesn't repeat the question as a message", async () => {
    auth = { user: { id: "a1" }, roles: [], isReadOnly: false, tenant: null };
    let sends = 0;
    rpc.mockImplementation(async (fn: string) =>
      fn === "get_my_entities" ? applicantEntities
      : fn === "help_conversation_start" ? { data: "conv-a", error: null }
      : fn === "help_conversation_add_turn" ? { data: { id: "turn-1", seq: 1 }, error: null }
      : fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
      : fn === "help_handover" ? (++sends === 1 ? { data: null, error: { message: "fetch failed" } } : { data: { to: "protectorcare", ref: "HD-000008" }, error: null })
      : { data: null, error: null });
    renderAt("/entity");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    fireEvent.click(screen.getByRole("button", { name: /Talk to a person/ }));
    fireEvent.change(await screen.findByLabelText("Your question for the person"), { target: { value: "when will my firm be approved" } });
    fireEvent.click(screen.getByRole("button", { name: /Send to a person/ }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn't send your question/);
    fireEvent.click(screen.getByRole("button", { name: /Send to a person/ }));
    expect(await screen.findByText(/Sent to the ProtectorCare support team/)).toBeTruthy();
    expect(rpc.mock.calls.filter((c) => c[0] === "help_handover").map((c) => c[1])).toEqual([
      { _conversation_id: "conv-a", _message: null }, { _conversation_id: "conv-a", _message: null },
    ]);
    expect(rpc.mock.calls.filter((c) => c[0] === "help_conversation_add_turn")).toHaveLength(1);
  });

  it("asking anyway gets the same honest answer and the hand-over, never 'try asking another way'", async () => {
    auth = { user: { id: "a1" }, roles: [], isReadOnly: false, tenant: null };
    rpc.mockImplementation(async (fn: string) =>
      fn === "get_my_entities" ? applicantEntities
      : fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
      : fn === "help_conversation_start" ? { data: "conv-a", error: null }
      : fn === "help_conversation_add_turn" ? { data: { id: "turn-1", seq: 1 }, error: null }
      : { data: null, error: null });
    renderAt("/entity");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    ask("how do I accept a shift");
    expect(await screen.findByText("I can't answer questions on this page yet.")).toBeTruthy();
    expect(screen.queryByText(/Try asking another way/)).toBeNull();
    expect(await screen.findByText(/goes to the ProtectorCare support team/)).toBeTruthy(); // the composer, opened for them
    expect(screen.getByLabelText("Message for the person (optional)")).toBeTruthy();
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect(invoke).not.toHaveBeenCalled();
  });

  it("staff examples come from their own guides", () => {
    renderAt();
    openPanel();
    expect(screen.getByText("Ask how to do something — for example “how do I add prices?” or “turn on MFA”.")).toBeTruthy();
  });

  it("an employee's examples are an employee's", () => {
    auth.roles = ["employee"];
    renderAt();
    openPanel();
    expect(screen.getByText("Ask how to do something — for example “turn on MFA” or “update my details”.")).toBeTruthy();
  });
});

describe("HelpAssistant — /entity lookup failure (TC-07)", () => {
  it("keeps the button and says the lookup failed, with a retry, instead of vanishing", async () => {
    auth = { user: { id: "pm1" }, roles: [], isReadOnly: false, tenant: null };
    let calls = 0;
    rpc.mockImplementation(async (fn: string) =>
      fn === "get_my_entities"
        ? (++calls === 1 ? { data: null, error: { message: "canceling statement due to statement timeout" } } : { data: [{ entity_type: "plan_management" }], error: null })
        : { data: null, error: null });
    renderAt("/entity");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn't check which organisations you belong to \(canceling statement due to statement timeout\)/);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(calls).toBe(2));
    // It worked: the panel opens by itself (the person was asking for help), so there is nothing to press again.
    expect(await screen.findByText(/I can't answer questions on this page yet/)).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("while it checks again the sheet stays open and says so; a second failure is said again, not silently", async () => {
    auth = { user: { id: "pm1" }, roles: [], isReadOnly: false, tenant: null };
    let calls = 0;
    let release: (v: unknown) => void = () => {};
    rpc.mockImplementation(async (fn: string) => {
      if (fn !== "get_my_entities") return { data: null, error: null };
      calls++;
      if (calls === 2) return new Promise((r) => { release = r; });
      return { data: null, error: { message: "timeout" } };
    });
    renderAt("/entity");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    const retry = await screen.findByRole("button", { name: "Try again" });
    fireEvent.click(retry);
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "Checking again…");
    // The button keeps focus while it checks (aria-disabled, not disabled), and pressing it does nothing.
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(retry);
    expect(calls).toBe(2);
    release({ data: null, error: { message: "timeout" } });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Tried again once — it still didn't work\.$/));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("HelpAssistant — a failed provider lookup where no guide depends on it (real library)", () => {
  it("says the check failed, without claiming any guide is hidden", async () => {
    auth = { user: { id: "p1" }, roles: [], isReadOnly: false, tenant: null };
    rpc.mockImplementation(async (fn: string) =>
      fn === "get_my_subcontractor_context" ? { data: null, error: { message: "timeout" } } : { data: null, error: null });
    renderAt("/provider-portal");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    const alert = await within(screen.getByRole("dialog")).findByRole("alert");
    expect(alert.textContent).toBe("Couldn't check whether you run this provider's workspace (timeout).");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("HelpAssistant — fix round 3: 'open after Try again' is one-shot", () => {
  let go: (to: string) => void = () => {};
  function Nav() { const n = useNavigate(); go = n; return null; }
  const renderNav = (path: string) => render(<MemoryRouter initialEntries={[path]}><Nav /><HelpAssistant /></MemoryRouter>);
  const OK = { data: [{ entity_type: "plan_management", status: "active" }], error: null };
  const entitiesRpc = (answers: Array<"fail" | "ok" | "wait">) => {
    let calls = 0;
    const releases: Array<(v: unknown) => void> = [];
    rpc.mockImplementation(async (fn: string) => {
      if (fn !== "get_my_entities") return { data: null, error: null };
      const a = answers[Math.min(calls++, answers.length - 1)];
      if (a === "wait") return new Promise((r) => { releases.push(r); });
      return a === "fail" ? { data: null, error: { message: "timeout" } } : OK;
    });
    return { calls: () => calls, release: (v: unknown) => releases.shift()?.(v) };
  };

  it("a retry that fails, then closing the sheet: no page later opens the panel by itself", async () => {
    auth = { user: { id: "pm1" }, roles: ["manager"], isReadOnly: false, tenant: { id: "t1" } };
    const r = entitiesRpc(["fail", "fail"]);
    renderNav("/entity");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Tried again once/));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => go("/dashboard"));
    expect(await screen.findByRole("button", { name: "Open the help assistant" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(r.calls()).toBe(2);
  });

  it("a retry that works opens the panel once — closing it and coming back doesn't open it again", async () => {
    auth = { user: { id: "pm1" }, roles: [], isReadOnly: false, tenant: null };
    entitiesRpc(["fail", "ok"]);
    renderNav("/entity");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/I can't answer questions on this page yet/)).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => go("/knowledge")); // no assistant on the public hub: the panel unmounts
    await waitFor(() => expect(screen.queryByRole("button", { name: "Open the help assistant" })).toBeNull());
    act(() => go("/entity"));
    expect(await screen.findByRole("button", { name: "Open the help assistant" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closing the sheet while it checks: when the check works, the panel waits to be opened", async () => {
    auth = { user: { id: "pm1" }, roles: [], isReadOnly: false, tenant: null };
    const r = entitiesRpc(["fail", "wait"]);
    renderNav("/entity");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(r.calls()).toBe(2));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => { r.release(OK); });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByRole("button", { name: "Open the help assistant" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("'Tried again' counts only this failure's retries: after a retry worked, a later failure doesn't claim one", async () => {
    auth = { user: { id: "pm1" }, roles: [], isReadOnly: false, tenant: null };
    const r = entitiesRpc(["fail", "ok", "fail"]);
    renderNav("/entity");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/I can't answer questions on this page yet/)).toBeTruthy();
    act(() => go("/knowledge"));
    act(() => go("/entity"));
    await waitFor(() => expect(r.calls()).toBe(3));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Try again" })).toBeNull());
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(alert.textContent).toMatch(/Couldn't check which organisations you belong to \(timeout\)/));
    expect(alert.textContent).not.toMatch(/Tried again/);
  });
});

describe("HelpAssistant — fix round 3: a failed provider lookup that decides nothing (real library)", () => {
  it("is not given as the reason nothing can be answered, and the question is counted", async () => {
    auth = { user: { id: "p1" }, roles: [], isReadOnly: false, tenant: null };
    rpc.mockImplementation(async (fn: string) =>
      fn === "get_my_subcontractor_context" ? { data: null, error: { message: "timeout" } } : { data: null, error: null });
    renderAt("/provider-portal");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).not.toMatch(/couldn't check which guides are yours/);
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "how do I book a visit" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(await screen.findByText("I can't answer questions on this page yet.")).toBeTruthy();
    await waitFor(() => expect(rpc.mock.calls.some((c) => c[0] === "submit_help_guide_miss")).toBe(true));
  });
});
