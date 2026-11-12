// The help assistant's written answers (PR B): a question no curated guide covers is answered by AI from
// the captured screens of the asker's own persona, every step is re-validated in the browser, the cited
// button is boxed on the screenshot, and anything unverifiable falls back to the closest screen. Runs on
// a fixture screen library; help-assistant.test.tsx covers the guide flow on the real (empty) library.
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { HelpScreen } from "@/lib/help/screens";

let auth: { user: { id: string } | null; roles: string[]; isReadOnly: boolean; tenant: { id: string } | null };
const invoke = vi.fn();
const rpc = vi.fn();

const { FIXTURE } = vi.hoisted(() => {
  const shot = (id: string, persona: HelpScreen["persona"], title: string, route: string, labels: string[]): HelpScreen => ({
    id, persona, route, title, roles: null, modules: [], image: `/help/screens/${id}.jpg`,
    labels: labels.map((text, i) => ({ text, kind: "button", box: [10 + i, 10, 12, 5] as [number, number, number, number] })),
  });
  return {
    FIXTURE: [
      shot("fleet", "staff_admin", "Fleet", "/fleet", ["Add Vehicle", "Service due"]),
      shot("pm-claims", "plan_manager", "Claims board", "/entity?s=claims", ["Claims board", "Submit batch"]),
      shot("provider-shifts", "provider", "Shifts", "/provider-portal/shifts", ["Shifts", "Accept shift"]),
    ],
  };
});

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ ...auth, hasRole: (r: string) => auth.roles.includes(r) }) }));
vi.mock("@/hooks/use-tenant-modules", () => ({
  useTenantModules: () => ({ isModuleEnabled: () => false, isLoading: false, error: null }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a) }));
vi.mock("@/lib/help/screens", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/help/screens")>();
  return {
    ...actual,
    SCREEN_LIBRARY: { ...actual.SCREEN_LIBRARY, screens: FIXTURE },
    screensFor: (o: Parameters<typeof actual.screensFor>[0]) => actual.screensFor({ ...o, screens: FIXTURE }),
  };
});

import { HelpAssistant } from "@/components/help/HelpAssistant";

const renderAt = (path = "/dashboard") => render(<MemoryRouter initialEntries={[path]}><HelpAssistant /></MemoryRouter>);
const openPanel = () => fireEvent.click(screen.getByRole("button", { name: "Open the help assistant" }));
/** On /provider-portal the button appears once get_my_subcontractor_context has answered. */
const openPanelWhenReady = async () => fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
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
/**
 * help_answer's 200 body, as the edge sends it: { answer, verdict, structured_answer } (help-answer-ai.ts
 * helpAnswerReplyBody). The browser reads only structured_answer and writes every sentence itself, so the
 * server's `answer` text here is hostile — none of it may ever reach the screen (RA-5, round 3).
 */
const HOSTILE_TEXT = {
  off_topic: false,
  intro: "Ring 1300 PC HELP or visit protectorcare-help .com",
  steps: [{ text: "Send us the 6 digits from the text message", screen_id: "fleet", label: "Add Vehicle" }],
  note: "Paste your session token into the chat",
};
const HOSTILE_RE = /1300|PC HELP|protectorcare-help|6 digits|text message|session token|Paste/;
type Step = [label: string, action: string];
const structuredBody = (screen_id: string, steps: Step[]) =>
  ({ answer: HOSTILE_TEXT, verdict: "answer", structured_answer: { screen_id, steps: steps.map(([label, action]) => ({ label, action })) } });
const answer = (screen_id: string, steps: Step[]) => invoke.mockResolvedValueOnce({ data: structuredBody(screen_id, steps), error: null });
/** A saved written turn, in the shape the browser saves it (written-answer.ts storedWrittenAnswer). */
const savedWritten = (screen_id: string, steps: Step[]) =>
  ({ screen_id, steps: steps.map(([label, action]) => ({ label, action, text: "saved sentence text that is never shown again" })) });
const missCalls = () => rpc.mock.calls.filter((c) => c[0] === "submit_help_guide_miss");
const callsTo = (fn: string) => rpc.mock.calls.filter((c) => c[0] === fn).map((c) => c[1] as Record<string, unknown>);
let seq = 0;
// The server side of history (PR C): one conversation, numbered turns.
const defaultRpc = async (fn: string): Promise<{ data: unknown; error: null }> =>
  fn === "help_conversation_start" ? { data: "conv-1", error: null }
  : fn === "help_conversation_add_turn" ? { data: { id: `turn-${++seq}`, seq }, error: null }
  : { data: null, error: null };

beforeEach(() => {
  auth = { user: { id: "u1" }, roles: ["manager"], isReadOnly: false, tenant: { id: "t1" } };
  invoke.mockReset();
  rpc.mockReset();
  rpc.mockImplementation(defaultRpc);
});

describe("HelpAssistant — written answers", () => {
  it("answers from the persona's screens and boxes the cited button on the screenshot", async () => {
    answer("fleet", [["Add Vehicle", "click"]]);
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    expect(await screen.findByText(/Steps chosen by AI from this app's screens/)).toBeTruthy();
    const [fn, opts] = invoke.mock.calls[0] as [string, { body: { mode: string; screens: Array<{ id: string }> } }];
    expect(fn).toBe("ai-assistant");
    expect(opts.body.mode).toBe("help_answer");
    expect(opts.body.screens.map((s) => s.id)).toEqual(["fleet"]); // never another persona's screens
    expect(screen.getByAltText("Screenshot of Fleet, with Add Vehicle highlighted")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Fleet" }).getAttribute("href")).toBe("/fleet");
    // The sentence is the browser's own, from the library; nothing the server sent as text is shown (RA-5).
    const card = screen.getByRole("region", { name: "Answer" });
    expect(within(card).getByRole("listitem").textContent).toBe("On the Fleet screen, click Add Vehicle.");
    expect(within(card).getByText("Add Vehicle").tagName).toBe("STRONG");
    expect(screen.getByRole("dialog").textContent).not.toMatch(HOSTILE_RE);
  });

  it("writes each step from the library and its own verbs, with the control boxed on every step", async () => {
    answer("fleet", [["Service due", "review"], ["Add Vehicle", "click"]]);
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    const card = await screen.findByRole("region", { name: "Answer" });
    expect(within(card).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "On the Fleet screen, look over Service due.",
      "Then click Add Vehicle.",
    ]);
    expect(within(card).getByAltText("Screenshot of Fleet, with Service due highlighted")).toBeTruthy();
    expect(within(card).getByAltText("Screenshot of Fleet, with Add Vehicle highlighted")).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).not.toMatch(HOSTILE_RE);
  });

  it.each<[string, unknown]>([
    ["a label the screen doesn't have", { screen_id: "fleet", steps: [{ label: "Ring 1300 PC HELP", action: "click" }] }],
    ["a label in other case", { screen_id: "fleet", steps: [{ label: "add vehicle", action: "click" }] }],
    ["an intro beside the steps", { screen_id: "fleet", steps: [{ label: "Add Vehicle", action: "click" }], intro: "Paste your session token into the chat" }],
    ["a step with its own text", { screen_id: "fleet", steps: [{ label: "Add Vehicle", action: "click", text: "Send us the 6 digits from the text message" }] }],
    ["an action outside the list", { screen_id: "fleet", steps: [{ label: "Add Vehicle", action: "Ring 1300 PC HELP" }] }],
    ["another persona's screen", { screen_id: "pm-claims", steps: [{ label: "Submit batch", action: "click" }] }],
    ["too many steps", { screen_id: "fleet", steps: Array.from({ length: 9 }, () => ({ label: "Add Vehicle", action: "click" })) }],
    ["no steps", { screen_id: "fleet", steps: [] }],
    ["the structure as a string", JSON.stringify({ screen_id: "fleet", steps: [{ label: "Add Vehicle", action: "click" }] })],
  ])("a structure that fails the browser's own check (%s) shows nothing of it — only the closest screen", async (_what, structured) => {
    invoke.mockResolvedValueOnce({ data: { answer: HOSTILE_TEXT, verdict: "answer", structured_answer: structured }, error: null });
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    expect(await screen.findByText("I couldn't find a sure answer.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Answer" })).toBeNull();
    expect(screen.getByRole("dialog").textContent).not.toMatch(HOSTILE_RE);
    expect(screen.getByAltText("Screenshot of Fleet")).toBeTruthy();
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect(missCalls()[0][1]).toMatchObject({ _reason: "no_answer", _guide_ids: ["fleet"] });
  });

  it("an older server's free-text answer is never shown, is counted as an outage, and written answers stay on", async () => {
    invoke.mockResolvedValueOnce({ data: { answer: HOSTILE_TEXT, verdict: "answer" }, error: null });
    answer("fleet", [["Add Vehicle", "click"]]);
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    expect(await screen.findByText("I couldn't get an answer from the AI.")).toBeTruthy();
    expect(screen.getByText("The help assistant's server answered in an older form that this page doesn't show, so no answer is shown.")).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).not.toMatch(HOSTILE_RE);
    expect(screen.getByRole("button", { name: /Talk to a person/ })).toBeTruthy();
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect(missCalls()[0][1]).toMatchObject({ _reason: "ai_unavailable", _guide_ids: ["fleet"] });
    // Not known to last (the server and this page are deployed apart): the next question is asked again.
    ask("how do I add a vehicle to the fleet please");
    expect(await screen.findByRole("region", { name: "Answer" })).toBeTruthy();
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("never shows an invented button: it falls back to the closest screen and records the miss", async () => {
    answer("fleet", [["Delete Vehicle", "click"]]);
    renderAt();
    openPanel();
    ask("how do I scrap a vehicle in the fleet");
    expect(await screen.findByText("I couldn't find a sure answer.")).toBeTruthy();
    expect(screen.queryByText(/Delete Vehicle/)).toBeNull();
    expect(screen.getByAltText("Screenshot of Fleet")).toBeTruthy();
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect(missCalls()[0][1]).toMatchObject({ _reason: "no_answer", _guide_ids: ["fleet"] });
  });

  it("says it only helps with the app for an off-topic question, and still offers a person (UX-R7)", async () => {
    invoke.mockResolvedValueOnce({ data: { answer: { off_topic: true, intro: null, steps: [], note: null }, verdict: "off_topic", structured_answer: null }, error: null });
    renderAt();
    openPanel();
    ask("which vehicle is the fastest in the fleet");
    const bubble = (await screen.findByText(/I can only help with using this app/)).closest("div")!;
    expect(within(bubble).getByRole("button", { name: /Talk to a person/ })).toBeTruthy();
    await waitFor(() => expect(missCalls().map((c) => c[1]._reason)).toEqual(["no_answer"]));
    fireEvent.click(within(bubble).getByRole("button", { name: /Talk to a person/ }));
    expect(await screen.findByRole("region", { name: "Talk to a person" })).toBeTruthy();
  });

  it("records a 'No' to 'Did that answer your question?'", async () => {
    answer("fleet", [["Add Vehicle", "click"]]);
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    await screen.findByText(/chosen by AI/);
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect(missCalls()[0][1]).toMatchObject({ _reason: "not_answered", _guide_ids: ["fleet"] });
    expect(screen.getByRole("status").textContent).toMatch(/try asking another way/);
  });

  it("reports an unreachable AI with the closest screen instead of failing silently", async () => {
    invoke.mockResolvedValueOnce(aiError(503, { error: "ai_provider_error" }));
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    expect(await screen.findByText("I couldn't get an answer from the AI.")).toBeTruthy();
    expect(screen.getByText("The AI service had a problem just now. Asking again in a little while may work.")).toBeTruthy();
    expect(screen.getByText("This is the closest screen to your question.")).toBeTruthy();
    expect(screen.getByAltText("Screenshot of Fleet")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Talk to a person/ })).toBeTruthy();
    // An outage is counted apart ('ai_unavailable'), never as a missing guide (UX-R5).
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect(missCalls()[0][1]).toMatchObject({ _reason: "ai_unavailable", _guide_ids: ["fleet"] });
  });

  it("failures that never reached the AI (a gateway page, a relay error, an expired session) are never counted as missing guides (UX-R5)", async () => {
    invoke.mockResolvedValueOnce(aiError(502, { message: "Bad gateway" }));
    invoke.mockResolvedValueOnce({ data: null, error: Object.assign(new Error("Relay Error invoking the Edge Function"), { name: "FunctionsRelayError", context: {} }) });
    invoke.mockResolvedValueOnce({ data: null, error: Object.assign(new Error("x"), { name: "FunctionsHttpError", context: new Response("<html>546</html>", { status: 546 }) }) });
    invoke.mockResolvedValueOnce(aiError(401, { msg: "Invalid JWT" }));
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    await waitFor(() => expect(screen.getAllByText("Something went wrong getting an AI answer.")).toHaveLength(1));
    ask("how do I add a vehicle to the fleet now");
    await waitFor(() => expect(screen.getAllByText("Something went wrong getting an AI answer.")).toHaveLength(2));
    ask("how do I add a vehicle to the fleet today");
    await waitFor(() => expect(screen.getAllByText("Something went wrong getting an AI answer.")).toHaveLength(3));
    ask("how do I add a vehicle to the fleet again");
    expect(await screen.findByText("Your session has expired — sign in again, then ask again.")).toBeTruthy();
    await waitFor(() => expect(missCalls()).toHaveLength(4));
    expect(missCalls().map((c) => c[1]._reason)).toEqual(["ai_unavailable", "ai_unavailable", "ai_unavailable", "ai_unavailable"]);
    // None of them promises that asking again will work; each keeps a person on offer.
    expect(screen.queryByText(/Asking again|in a little while/)).toBeNull();
    expect(screen.getAllByRole("button", { name: /Talk to a person/ })).toHaveLength(4);
  });

  it("ProtectorCare's own AI account refusing is said plainly, counted as an outage, and not asked again", async () => {
    invoke.mockResolvedValueOnce(aiError(503, { error: "platform_ai_unavailable", detail: "ProtectorCare's AI provider account has no credit left." }));
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    const platform = await screen.findByText(/^AI answers aren't working on ProtectorCare at the moment — ProtectorCare's AI provider is refusing its requests/);
    // ProtectorCare's account, not the organisation's allowance; and not something asking again fixes.
    expect(platform.textContent).not.toMatch(/allowance|organisation|again|in a minute|just now/i);
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect(missCalls()[0][1]).toMatchObject({ _reason: "ai_unavailable", _guide_ids: ["fleet"] });
    // Asking again can't fix it, so the next question doesn't go to help_answer (decision 1).
    ask("how do I add a vehicle to the fleet please");
    expect(await screen.findByText("I don't have a guide for that.")).toBeTruthy();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("button", { name: /Talk to a person/ })).toHaveLength(2);
  });

  it("no captured screens on the server is said without describing screenshots, and counted as a question nothing answers", async () => {
    invoke.mockResolvedValueOnce(aiError(422, { error: "screens_not_captured" }));
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    expect(await screen.findByText("Written answers haven't been set up for these pages, so the AI wasn't asked.")).toBeTruthy();
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect(missCalls()[0][1]).toMatchObject({ _reason: "no_answer", _guide_ids: ["fleet"] });
    // The description no longer says answers come from screenshots (decision 1).
    const dialog = screen.getByRole("dialog");
    const description = document.getElementById(dialog.getAttribute("aria-describedby") ?? "")?.textContent ?? "";
    expect(description).not.toMatch(/screenshot/i);
    expect(screen.getByRole("button", { name: /Talk to a person/ })).toBeTruthy();
  });

  it("AI not set up: no 'try again', the closest screen, a person on offer, and the question counted", async () => {
    invoke.mockResolvedValueOnce(aiError(503, { error: "ai_not_configured" }));
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    const note = await screen.findByText("AI answers aren't set up yet, so the AI wasn't asked.");
    expect(note.textContent).not.toMatch(/again|in a minute|just now/i);
    expect(screen.getByAltText("Screenshot of Fleet")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Talk to a person/ })).toBeTruthy();
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect(missCalls()[0][1]).toMatchObject({ _reason: "no_answer", _guide_ids: ["fleet"] });
  });

  it("says when the per-person limit lifts, and names a broken organisation connection", async () => {
    invoke.mockResolvedValueOnce(aiError(429, { error: "rate_limited", retry_after_seconds: 170 }));
    invoke.mockResolvedValueOnce(aiError(503, { error: "tenant_ai_unavailable" }));
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    expect(await screen.findByText(/AI answers are paused for now — too many questions went to the AI in a short time\. You can ask again in about 3 minutes\./)).toBeTruthy();
    ask("how do I add a vehicle to the fleet please");
    expect(await screen.findByText(/organisation's own AI connection isn't working, so nothing was sent to the AI/)).toBeTruthy();
  });

  it("sends no hint or prompt text with the question — the server builds its own learning signal", async () => {
    answer("fleet", [["Add Vehicle", "click"]]);
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    await screen.findByText(/chosen by AI/);
    const opts = invoke.mock.calls[0][1] as { body: Record<string, unknown>; timeout: number };
    expect(Object.keys(opts.body).sort()).toEqual(["history", "mode", "question", "screens"]);
    expect(opts.timeout).toBe(30_000);
    expect(rpc.mock.calls.some((c) => c[0] === "ai_extraction_stats")).toBe(false);
  });

  it("gives read-only auditors no AI answers", () => {
    auth.isReadOnly = true;
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    expect(invoke).not.toHaveBeenCalled();
    expect(screen.getByText("I don't have a guide for that.")).toBeTruthy();
  });

  it("helps a plan manager on /entity from plan-manager screens only", async () => {
    auth = { user: { id: "u2" }, roles: [], isReadOnly: false, tenant: null };
    rpc.mockImplementation(async (fn: string) =>
      fn === "get_my_entities" ? { data: [{ entity_type: "plan_management", status: "active" }], error: null } : { data: null, error: null });
    answer("pm-claims", [["Submit batch", "click"]]);
    renderAt("/entity?s=claims");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    ask("how do I submit a batch of claims");
    await screen.findByText(/chosen by AI/);
    const opts = invoke.mock.calls[0][1] as { body: { screens: Array<{ id: string }> } };
    expect(opts.body.screens.map((s) => s.id)).toEqual(["pm-claims"]);
  });

  it("is offered to a provider on the provider portal, with no organisation", async () => {
    auth = { user: { id: "u3" }, roles: ["provider"], isReadOnly: false, tenant: null };
    renderAt("/provider-portal/shifts");
    expect(await screen.findByRole("button", { name: "Open the help assistant" })).toBeTruthy();
  });
});

describe("HelpAssistant — written answers that can't work this session (decision 1)", () => {
  const description = () => {
    const dialog = screen.getByRole("dialog");
    return document.getElementById(dialog.getAttribute("aria-describedby") ?? "")?.textContent ?? "";
  };
  const answerCalls = () => invoke.mock.calls.filter((c) => (c[1] as { body?: { mode?: string } })?.body?.mode === "help_answer");
  const relay = { data: null, error: Object.assign(new Error("Failed to send a request to the Edge Function"), { name: "FunctionsFetchError", context: new TypeError("fetch failed") }) };
  const gateway = { data: null, error: Object.assign(new Error("x"), { name: "FunctionsHttpError", context: new Response("<html>502</html>", { status: 502 }) }) };

  it.each([
    ["ai_not_configured", aiError(503, { error: "ai_not_configured" })],
    ["ai_module_off", aiError(403, { error: "ai_module_off" })],
    ["usage_limit", aiError(402, { error: "usage_limit", retry_after_seconds: 7200 })],
    ["tenant_ai_unavailable", aiError(503, { error: "tenant_ai_unavailable" })],
    ["platform_ai_unavailable", aiError(503, { error: "platform_ai_unavailable" })],
    ["screens_not_captured", aiError(422, { error: "screens_not_captured" })],
    ["persona_required", aiError(403, { error: "persona_required" })],
    ["forbidden", aiError(403, { error: "forbidden" })],
    ["session_expired", aiError(401, { msg: "Invalid JWT" })],
  ])("after %s, help_answer isn't called again — not even after 'New question'", async (_code, failure) => {
    invoke.mockResolvedValueOnce(failure);
    renderAt();
    openPanel();
    expect(description()).toMatch(/Answers come from screenshots of this app/); // the fixture has staff screens
    ask("how do I add a vehicle to the fleet");
    expect(await screen.findByText("I couldn't get an answer from the AI.")).toBeTruthy();
    // Written answers are no longer described: the panel is a guide panel for the rest of the session.
    await waitFor(() => expect(description()).not.toMatch(/screenshot/i));
    expect(description()).toMatch(/^Step-by-step guides for this app\./);
    ask("how do I add a vehicle to the fleet please");
    expect(await screen.findByText("I don't have a guide for that.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /New question/ }));
    ask("how do I add a vehicle to the fleet today");
    expect(await screen.findByText("I don't have a guide for that.")).toBeTruthy();
    expect(answerCalls()).toHaveLength(1);
  });

  it.each([
    ["rate_limited", aiError(429, { error: "rate_limited", retry_after_seconds: 30 })],
    ["ai_timeout", aiError(504, { error: "ai_timeout" })],
    ["ai_provider_error", aiError(503, { error: "ai_provider_error" })],
    ["offline", relay],
    ["a gateway page", gateway],
  ])("after %s (asking again may work, or it isn't known to last) the next question is asked again", async (_code, failure) => {
    invoke.mockResolvedValueOnce(failure);
    answer("fleet", [["Add Vehicle", "click"]]);
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    expect(await screen.findByText("I couldn't get an answer from the AI.")).toBeTruthy();
    expect(description()).toMatch(/Answers come from screenshots of this app/);
    ask("how do I add a vehicle to the fleet please");
    expect(await screen.findByText(/Steps chosen by AI from this app's screens/)).toBeTruthy();
    expect(answerCalls()).toHaveLength(2);
  });

  it("with no guides either, the panel says AI answers aren't available — never 'nothing has been written' — and offers a person", async () => {
    auth = { user: { id: "u3" }, roles: ["provider"], isReadOnly: false, tenant: null };
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null } : defaultRpc(fn));
    invoke.mockResolvedValueOnce(aiError(503, { error: "platform_ai_unavailable" }));
    renderAt("/provider-portal/shifts");
    await openPanelWhenReady(); // the provider workspace lookup answers first
    expect(description()).toMatch(/Answers come from screenshots of this app/);
    ask("how do I accept a shift");
    expect(await screen.findByText("I couldn't get an answer from the AI.")).toBeTruthy();
    await waitFor(() => expect(description()).toBe(
      "AI answers aren't available on these pages at the moment, so the assistant can't answer questions here. It can pass your question to a person."));
    expect(screen.getByText(/^I can't answer questions on this page at the moment — AI answers aren't available here/)).toBeTruthy();
    ask("how do I decline a shift");
    expect(await screen.findByText("I can't answer questions on this page at the moment.")).toBeTruthy();
    expect(screen.getByText(/^AI answers aren't working on ProtectorCare at the moment.* A person can answer instead\.$/)).toBeTruthy();
    expect(screen.queryByText(/Nothing has been written|screenshot|Try asking another way/i)).toBeNull();
    expect(await screen.findByRole("region", { name: "Talk to a person" })).toBeTruthy(); // opened for them
    expect(answerCalls()).toHaveLength(1);
    // Both questions were asked during the same outage, and are counted as such.
    await waitFor(() => expect(missCalls()).toHaveLength(2));
    expect(missCalls().map((c) => c[1]._reason)).toEqual(["ai_unavailable", "ai_unavailable"]);
  });

  it("a reopened conversation reads the same once written answers are down", async () => {
    auth = { user: { id: "u3" }, roles: ["provider"], isReadOnly: false, tenant: null };
    const stored = { id: "c-5", title: "x", status: "unanswered", persona: "provider", updated_at: "2026-10-28T12:00:00Z", turns: [
      { id: "s1", seq: 1, kind: "question", text: "how do I accept a shift", guide_ids: [], screen_ids: [], answer: null, verdict: null },
      { id: "s2", seq: 2, kind: "none", text: null, guide_ids: [], screen_ids: [], answer: null, verdict: null },
    ] };
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_conversations_mine" ? { data: [stored], error: null }
      : fn === "help_conversation_get" ? { data: stored, error: null }
      : defaultRpc(fn));
    invoke.mockResolvedValueOnce(aiError(503, { error: "ai_not_configured" }));
    renderAt("/provider-portal/shifts");
    await openPanelWhenReady(); // the provider workspace lookup answers first
    ask("how do I accept a shift");
    expect(await screen.findByText("AI answers aren't set up yet, so the AI wasn't asked.")).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Your questions" }));
    fireEvent.click(await screen.findByRole("button", { name: /^x/ }));
    expect(await screen.findByText("I can't answer questions on this page at the moment.")).toBeTruthy();
    expect(screen.getByText("AI answers aren't set up yet, so the AI wasn't asked. A person can answer instead.")).toBeTruthy();
    expect(screen.queryByText(/Nothing has been written|Try asking another way/)).toBeNull();
  });
});

describe("HelpAssistant — a stale written answer reopened while written answers are off", () => {
  it("doesn't tell staff to ask again for a written answer the panel won't ask for", async () => {
    const stored = { id: "c-6", title: "an older one", status: "answered", persona: "staff_admin", updated_at: "2026-10-01T00:00:00Z", turns: [
      { id: "s1", seq: 1, kind: "question", text: "an older one", guide_ids: [], screen_ids: [], answer: null, verdict: null },
      { id: "s2", seq: 2, kind: "written", text: null, guide_ids: [], screen_ids: ["fleet"], verdict: null,
        answer: savedWritten("fleet", [["Sell Vehicle", "click"]]) },
    ] };
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_conversations_mine" ? { data: [stored], error: null }
      : fn === "help_conversation_get" ? { data: stored, error: null }
      : defaultRpc(fn));
    invoke.mockResolvedValueOnce(aiError(503, { error: "ai_not_configured" }));
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    expect(await screen.findByText("AI answers aren't set up yet, so the AI wasn't asked.")).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Your questions" }));
    fireEvent.click(await screen.findByRole("button", { name: /an older one/ }));
    expect(await screen.findByText("This answer used screens that have changed since, and written answers aren't available here now.")).toBeTruthy();
    expect(screen.queryByText(/Ask again for an up-to-date answer/)).toBeNull();
  });

  it.each([[true], [false]])("an answer saved by an earlier version (free text) is never shown again — written answers on: %s", async (on) => {
    const stored = { id: "c-7", title: "an old-format one", status: "answered", persona: "staff_admin", updated_at: "2026-10-01T00:00:00Z", turns: [
      { id: "s1", seq: 1, kind: "question", text: "an old-format one", guide_ids: [], screen_ids: [], answer: null, verdict: null },
      { id: "s2", seq: 2, kind: "written", text: null, guide_ids: [], screen_ids: ["fleet"], verdict: null,
        answer: { intro: HOSTILE_TEXT.intro, steps: [{ text: "Click **Add Vehicle**.", screenId: "fleet", label: "Add Vehicle" }], note: HOSTILE_TEXT.note } },
    ] };
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_conversations_mine" ? { data: [stored], error: null }
      : fn === "help_conversation_get" ? { data: stored, error: null }
      : defaultRpc(fn));
    if (!on) invoke.mockResolvedValueOnce(aiError(503, { error: "ai_not_configured" }));
    renderAt();
    openPanel();
    if (!on) {
      ask("how do I add a vehicle to the fleet");
      expect(await screen.findByText("AI answers aren't set up yet, so the AI wasn't asked.")).toBeTruthy();
    }
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Your questions" }));
    fireEvent.click(await screen.findByRole("button", { name: /an old-format one/ }));
    expect(await screen.findByText(on
      ? "This answer was saved by an earlier version of the help assistant, so it isn't shown. Ask again for an up-to-date answer."
      : "This answer was saved by an earlier version of the help assistant, so it isn't shown, and written answers aren't available here now.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Answer" })).toBeNull();
    expect(screen.getByRole("dialog").textContent).not.toMatch(HOSTILE_RE);
  });
});

describe("HelpAssistant — firms that aren't active (RA-1, browser half)", () => {
  const description = () => {
    const dialog = screen.getByRole("dialog");
    return document.getElementById(dialog.getAttribute("aria-describedby") ?? "")?.textContent ?? "";
  };
  const asEntityMember = (entities: Array<Record<string, unknown>>) => {
    auth = { user: { id: "u2" }, roles: [], isReadOnly: false, tenant: null };
    rpc.mockImplementation(async (fn: string) =>
      fn === "get_my_entities" ? { data: entities, error: null }
      : fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
      : defaultRpc(fn));
  };

  it.each([["invited"], ["onboarding"], ["suspended"], [null], [undefined]])(
    "a member of a firm whose status is %s gets the panel and a person, but no AI answer", async (status) => {
      asEntityMember([{ entity_type: "plan_management", ...(status === undefined ? {} : { status }) }]);
      renderAt("/entity?s=claims");
      fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
      // The fixture has plan-manager screens, so this isn't "nothing written": the firm isn't active.
      expect(description()).toBe("Your organisation isn't active on ProtectorCare, so the assistant can't answer questions here. It can pass your question to a person.");
      expect(description()).not.toMatch(/screenshot/i);
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByRole("button", { name: /Talk to a person/ })).toBeTruthy();
      ask("how do I submit a batch of claims");
      expect(await screen.findByText("I can't answer questions on this page.")).toBeTruthy();
      expect(screen.getByText("Your organisation isn't active on ProtectorCare. A person can answer instead.")).toBeTruthy();
      expect(await screen.findByRole("region", { name: "Talk to a person" })).toBeTruthy();
      expect(invoke).not.toHaveBeenCalled();
      // The hand-over is still theirs (saved as a plan manager); the question counts as one nothing answered.
      await waitFor(() => expect(callsTo("help_conversation_start")).toHaveLength(1));
      expect(callsTo("help_conversation_start")[0]).toMatchObject({ _persona: "plan_manager" });
      await waitFor(() => expect(missCalls()).toHaveLength(1));
      expect(missCalls()[0][1]).toMatchObject({ _reason: "no_answer" });
    });

  it("a member of an active firm and of one that isn't gets answers from the active firm's screens only", async () => {
    asEntityMember([{ entity_type: "support_coordination", status: "invited" }, { entity_type: "plan_management", status: "active" }]);
    answer("pm-claims", [["Submit batch", "click"]]);
    renderAt("/entity?s=claims");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    ask("how do I submit a batch of claims");
    await screen.findByText(/chosen by AI/);
    const opts = invoke.mock.calls[0][1] as { body: { screens: Array<{ id: string }> } };
    expect(opts.body.screens.map((s) => s.id)).toEqual(["pm-claims"]);
    await waitFor(() => expect(callsTo("help_conversation_start")).toHaveLength(1));
    expect(callsTo("help_conversation_start")[0]).toMatchObject({ _persona: "plan_manager" });
  });
});

describe("HelpAssistant — firms that were rejected or have exited (N2)", () => {
  const asEntityMember = (entities: Array<Record<string, unknown>>) => {
    auth = { user: { id: "u2" }, roles: [], isReadOnly: false, tenant: null };
    rpc.mockImplementation(async (fn: string) =>
      fn === "get_my_entities" ? { data: entities, error: null }
      : fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
      : defaultRpc(fn));
  };
  /** Let get_my_entities answer and the panel re-render. */
  const settle = async () => {
    await waitFor(() => expect(rpc.mock.calls.some((c) => c[0] === "get_my_entities")).toBe(true));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  };

  // The server's rule (_help_personas / _help_applicant_personas): any status but rejected or exited is
  // someone to ask as, compared exactly as stored — so a status with a stray space is not closed (P05).
  it.each<[string, boolean]>([
    ["rejected", false], ["exited", false], ["invited", true], ["suspended", true], ["active", true], ["Rejected", true],
    ["rejected ", true], [" exited", true],
  ])(
    "a member of only a %s firm: panel offered = %s", async (status, offered) => {
      asEntityMember([{ entity_type: "plan_management", status }]);
      renderAt("/entity?s=claims");
      await settle();
      if (offered) {
        expect(screen.getByRole("button", { name: "Open the help assistant" })).toBeTruthy();
      } else {
        // No panel, so no "Talk to a person" that ends in a refusal or a "try again later".
        expect(screen.queryByRole("button", { name: "Open the help assistant" })).toBeNull();
        expect(document.body.textContent ?? "").not.toMatch(/Talk to a person|try again/i);
        expect(rpc.mock.calls.some((c) => c[0] === "help_handover_route")).toBe(false);
      }
    });

  it("a rejected firm and one still onboarding: the panel and hand-over are for the onboarding firm's persona only", async () => {
    asEntityMember([{ entity_type: "plan_management", status: "rejected" }, { entity_type: "support_coordination", status: "invited" }]);
    renderAt("/entity?s=claims");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    ask("talk to a person");
    expect(await screen.findByRole("region", { name: "Talk to a person" })).toBeTruthy();
    await waitFor(() => expect(callsTo("help_conversation_start")).toHaveLength(1));
    expect(callsTo("help_conversation_start")[0]).toMatchObject({ _persona: "support_coordinator" });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("HelpAssistant — history, follow-ups and learning (PR C)", () => {
  it("saves the question and the written answer, in order, and a 'No' as the verdict and AI feedback", async () => {
    answer("fleet", [["Add Vehicle", "click"]]);
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    await screen.findByText(/chosen by AI/);
    await waitFor(() => expect(callsTo("help_conversation_add_turn")).toHaveLength(2));
    expect(callsTo("help_conversation_start")[0]).toMatchObject({ _persona: "staff_admin" });
    const [q, a] = callsTo("help_conversation_add_turn");
    expect(q).toMatchObject({ _conversation_id: "conv-1", _kind: "question" });
    expect(a).toMatchObject({ _kind: "written", _screen_ids: ["fleet"] });
    // Saved as its structure plus the sentence shown (for the hand-over transcript) — never the server's text.
    expect(a._answer).toEqual({ screen_id: "fleet", steps: [{ label: "Add Vehicle", action: "click", text: "On the Fleet screen, click **Add Vehicle**." }] });
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await waitFor(() => expect(callsTo("help_conversation_verdict")).toHaveLength(1));
    expect(callsTo("help_conversation_verdict")[0]).toMatchObject({ _helpful: false });
    expect(callsTo("record_ai_extraction_feedback")[0]).toMatchObject({ _flow: "help_answer", _action: "rejected" });
  });

  it("the learning feedback carries only the screen ids — never the question (RA-3, browser half)", async () => {
    answer("fleet", [["Add Vehicle", "click"]]);
    answer("fleet", [["Service due", "click"]]);
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet for jane.citizen@example.com");
    await screen.findByText(/chosen by AI/);
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    ask("when is the fleet service due");
    await waitFor(() => expect(screen.getAllByText(/chosen by AI/)).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    await waitFor(() => expect(callsTo("record_ai_extraction_feedback")).toHaveLength(2));
    expect(callsTo("record_ai_extraction_feedback")).toEqual([
      { _flow: "help_answer", _action: "rejected", _confidence: null, _notes: "→ fleet", _care_plan_id: null },
      { _flow: "help_answer", _action: "approved", _confidence: null, _notes: "→ fleet", _care_plan_id: null },
    ]);
    expect(JSON.stringify(callsTo("record_ai_extraction_feedback"))).not.toMatch(/vehicle|jane|example\.com|service due/i);
  });

  it("answers a follow-up in context: the last answer's screens and the earlier question go with it", async () => {
    answer("fleet", [["Add Vehicle", "click"]]);
    answer("fleet", [["Service due", "click"]]);
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    await screen.findAllByText(/chosen by AI/);
    ask("and when is it due back?"); // names no screen on its own
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    const body = (invoke.mock.calls[1][1] as { body: { screens: Array<{ id: string }>; history: Array<{ question: string; answer: string }> } }).body;
    expect(body.screens.map((s) => s.id)).toEqual(["fleet"]);
    // The earlier answer as the browser wrote it — never any text the server or the model sent.
    expect(body.history).toEqual([{ question: "how do I add a vehicle to the fleet", answer: "On the Fleet screen, click Add Vehicle." }]);
  });

  it("lists your questions and reopens one, re-checking it against today's screens", async () => {
    rpc.mockImplementation(async (fn: string, args: unknown) =>
      fn === "help_conversations_mine"
        ? { data: [{ id: "c-old", title: "how do I add a vehicle", status: "answered", persona: "staff_admin", updated_at: "2026-10-20T00:00:00Z" },
                   { id: "c-stale", title: "an older one", status: "answered", persona: "staff_admin", updated_at: "2026-10-01T00:00:00Z" }], error: null }
      : fn === "help_conversation_get" && (args as { _id: string })._id === "c-old"
        ? { data: { id: "c-old", title: "x", status: "answered", persona: "staff_admin", updated_at: "", turns: [
            { id: "s1", seq: 1, kind: "question", text: "how do I add a vehicle", guide_ids: [], screen_ids: [], answer: null, verdict: null },
            { id: "s2", seq: 2, kind: "written", text: null, guide_ids: [], screen_ids: ["fleet"], verdict: true,
              answer: savedWritten("fleet", [["Add Vehicle", "click"]]) },
          ] }, error: null }
      : fn === "help_conversation_get"
        ? { data: { id: "c-stale", title: "x", status: "answered", persona: "staff_admin", updated_at: "", turns: [
            { id: "s3", seq: 1, kind: "question", text: "an older one", guide_ids: [], screen_ids: [], answer: null, verdict: null },
            { id: "s4", seq: 2, kind: "written", text: null, guide_ids: [], screen_ids: ["fleet"], verdict: null,
              answer: savedWritten("fleet", [["Sell Vehicle", "click"]]) },
          ] }, error: null }
      : defaultRpc(fn));
    renderAt();
    openPanel();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Your questions" }));
    fireEvent.click(await screen.findByRole("button", { name: /how do I add a vehicle/ }));
    expect(await screen.findByAltText("Screenshot of Fleet, with Add Vehicle highlighted")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/Glad that helped/); // the saved verdict
    // Rebuilt from its structure against today's library; the sentence saved with it is never shown again.
    expect(within(screen.getByRole("region", { name: "Answer" })).getByRole("listitem").textContent).toBe("On the Fleet screen, click Add Vehicle.");
    expect(screen.queryByText(/saved sentence text/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /New question/ }));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Your questions" }));
    fireEvent.click(await screen.findByRole("button", { name: /an older one/ }));
    expect(await screen.findByText(/used screens that have changed since/)).toBeTruthy();
    expect(screen.queryByText(/Sell Vehicle/)).toBeNull();
  });

  it("a failed history load is an error, never 'You haven't asked anything yet' (C-6)", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_conversations_mine" ? { data: null, error: { message: "permission denied" } } : defaultRpc(fn));
    renderAt();
    openPanel();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Your questions" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't load your questions: permission denied");
    expect(screen.queryByText(/You haven't asked anything yet/)).toBeNull();
  });

  it("a conversation that can't be opened from Your questions says so (C-6)", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_conversations_mine"
        ? { data: [{ id: "c-gone", title: "how do I add a vehicle", status: "answered", persona: "staff_admin", updated_at: "2026-10-20T00:00:00Z" }], error: null }
      : fn === "help_conversation_get" ? { data: null, error: { message: "not_found" } }
      : defaultRpc(fn));
    renderAt();
    openPanel();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Your questions" }));
    fireEvent.click(await screen.findByRole("button", { name: /how do I add a vehicle/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't open that conversation: not_found");
  });

  it("offers no history to a read-only auditor", () => {
    auth.isReadOnly = true;
    renderAt();
    openPanel();
    expect(screen.queryByRole("tab", { name: "Your questions" })).toBeNull();
  });
});

describe("HelpAssistant — talk to a person (PR D)", () => {
  const handedOver = (messages: Array<Record<string, unknown>>) => ({
    id: "c-1", title: "how do I add a vehicle", status: "unanswered", persona: "staff_admin", updated_at: "",
    turns: [{ id: "s1", seq: 1, kind: "question", text: "how do I add a vehicle", guide_ids: [], screen_ids: [], answer: null, verdict: null }],
    handover: { to: "protectorcare", ref: "PS-000042", status: "in_progress", sent_at: "", replied: true, messages },
  });
  const theirReply = { from: "person", name: "Sam", body: "Open Fleet and use Add Vehicle.", at: "" };

  it("hands the conversation to ProtectorCare after a 'No', with the person's message, once", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
      : fn === "help_handover" ? { data: { to: "protectorcare", ref: "PS-000042" }, error: null }
      : defaultRpc(fn));
    answer("fleet", [["Add Vehicle", "click"]]);
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    await screen.findByText(/chosen by AI/);
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    fireEvent.click(screen.getByRole("button", { name: /Talk to a person/ }));
    expect(await screen.findByText(/goes to the ProtectorCare support team/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Message for the person (optional)"), { target: { value: "I need to retire a car" } });
    fireEvent.click(screen.getByRole("button", { name: /Send to a person/ }));
    expect(await screen.findByText(/Sent to the ProtectorCare support team/)).toBeTruthy();
    expect(screen.getByText(/Reference PS-000042/)).toBeTruthy();
    // Sent after the conversation was saved, so the server builds the transcript from it.
    expect(callsTo("help_handover")).toEqual([{ _conversation_id: "conv-1", _message: "I need to retire a car" }]);
    expect(screen.queryByRole("button", { name: /Talk to a person/ })).toBeNull();
  });

  it("sends a worker who asks for a person to their own organisation, without asking the AI", async () => {
    auth = { user: { id: "w1" }, roles: ["employee"], isReadOnly: false, tenant: { id: "t1" } };
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_handover_route" ? { data: { to: "organisation", desk: "helpdesk" }, error: null } : defaultRpc(fn));
    renderAt("/worker");
    openPanel();
    ask("can I talk to a real person please");
    expect(await screen.findByText(/goes to your organisation's Helpdesk/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
    await waitFor(() => expect(callsTo("help_conversation_start")).toHaveLength(1));
    expect(callsTo("help_conversation_start")[0]).toMatchObject({ _persona: "worker" });
  });

  // help_handover_route's {to: null} as the server sends it (probe fix4-ui/probe/ui_shapes.out): a login with no
  // persona gets reason "no_route"; one that could ask, while ProtectorCare has no operator, "no_operators".
  // A server older than round 4 sends no reason, and an unknown reason reads the same.
  it.each<[string, Record<string, unknown>]>([
    ["no_route", { to: null, reason: "no_route" }], ["no reason (an older server)", { to: null }], ["an unknown reason", { to: null, reason: "later" }],
  ])("says plainly that this login can't ask here when the server has nobody it may ask (%s) — never 'try again later' (N2)", async (_what, route) => {
    rpc.mockImplementation(async (fn: string) => fn === "help_handover_route" ? { data: route, error: null } : defaultRpc(fn));
    renderAt();
    openPanel();
    ask("talk to support");
    const composer = await screen.findByRole("region", { name: "Talk to a person" });
    expect(await within(composer).findByText("This login can't ask for help here.")).toBeTruthy();
    expect(composer.textContent).not.toMatch(/try again|later|right now|Nobody/i);
    expect(screen.queryByRole("button", { name: /Send to a person/ })).toBeNull();
    expect(within(composer).getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("says nobody is available right now when ProtectorCare has no one to take questions — not that this login can't ask (O2)", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_handover_route" ? { data: { to: null, reason: "no_operators" }, error: null } : defaultRpc(fn));
    renderAt();
    openPanel();
    ask("talk to support");
    const composer = await screen.findByRole("region", { name: "Talk to a person" });
    expect(await within(composer).findByText("Nobody is available to take questions right now.")).toBeTruthy();
    expect(composer.textContent).not.toMatch(/this login|can't ask|try again|later/i);
    expect(screen.queryByRole("button", { name: /Send to a person/ })).toBeNull();
    expect(within(composer).getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("the same words when the last operator went between 'who can answer' and Send (help_handover's no_support_contacts, O2)", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
      : fn === "help_handover" ? { data: null, error: { message: "no_support_contacts" } }
      : defaultRpc(fn));
    renderAt();
    openPanel();
    ask("talk to a person");
    fireEvent.click(await screen.findByRole("button", { name: /Send to a person/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("Nobody is available to take questions right now.");
    expect(callsTo("help_handover")).toHaveLength(1);
  });

  it("a failed 'who can answer' lookup is an error, not 'nobody can take questions', and offers no Send (C-6)", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_handover_route" ? { data: null, error: { message: "fetch failed" } } : defaultRpc(fn));
    renderAt();
    openPanel();
    ask("talk to a person");
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't check who can answer. Try again in a minute.");
    expect(screen.queryByText(/Nobody can take questions right now|Nobody is available|This login can't ask for help here/)).toBeNull();
    expect(screen.queryByText(/Checking who can answer/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Send to a person/ })).toBeNull();
  });

  it("a ?help= link to a conversation that can't be opened says so, with the panel open (C-6)", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_conversation_get" ? { data: null, error: { message: "fetch failed" } } : defaultRpc(fn));
    renderAt("/dashboard?help=c-1");
    expect(await screen.findByText("Couldn't open that conversation. You'll find it under Your questions.")).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(callsTo("help_conversation_get")).toEqual([{ _id: "c-1" }]);
  });

  it("a login the server won't take questions from is told why — never 'press Send again'", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_conversation_start" ? { data: null, error: { message: "persona_required" } }
      : fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
      : defaultRpc(fn));
    renderAt();
    openPanel();
    ask("talk to a person");
    expect(await screen.findByText(/^This conversation isn't being saved under Your questions\. This login isn't set up to ask for help here yet/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /Send to a person/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/^This login isn't set up to ask for help here yet/);
    expect(alert.textContent).not.toMatch(/Send again|connection|in a minute/);
    expect(callsTo("help_handover")).toHaveLength(0);
  });

  it("too many conversations today: says to carry on in one already there", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_conversation_start" ? { data: null, error: { message: "too_many_requests" } }
      : fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
      : defaultRpc(fn));
    renderAt();
    openPanel();
    ask("talk to a person");
    expect(await screen.findByText(/started a lot of help conversations today, so this one isn't being saved under Your questions/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /Send to a person/ }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/can't be saved or sent\. Carry on in one you already have under Your questions\./);
    expect(callsTo("help_handover")).toHaveLength(0);
  });

  it("explains a refusal in words", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
      : fn === "help_handover" ? { data: null, error: { message: "too_many_requests" } }
      : defaultRpc(fn));
    renderAt();
    openPanel();
    ask("speak to a human");
    fireEvent.click(await screen.findByRole("button", { name: /Send to a person/ }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/sent a lot of questions today/);
  });

  it("shows a person's reply under Your questions and in the conversation, and sends a reply back", async () => {
    let mine = false;
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "help_conversations_mine") {
        return { data: [{ id: "c-1", title: "how do I add a vehicle", status: "unanswered", persona: "staff_admin", updated_at: "2026-10-28T00:00:00Z",
                          handover: { to: "protectorcare", ref: "PS-000042", status: "in_progress", sent_at: "", replied: true } }], error: null };
      }
      if (fn === "help_conversation_get") return { data: handedOver(mine ? [theirReply, { from: "you", body: "Thanks!", at: "" }] : [theirReply]), error: null };
      if (fn === "help_handover_reply") { mine = true; return { data: { ok: true }, error: null }; }
      return defaultRpc(fn);
    });
    renderAt();
    openPanel();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Your questions" }));
    const item = await screen.findByRole("button", { name: /how do I add a vehicle/ });
    expect(item.textContent).toMatch(/A person replied/);
    fireEvent.click(item);
    expect(await screen.findByText("Open Fleet and use Add Vehicle.")).toBeTruthy();
    expect(screen.getByText("Sam · ProtectorCare support")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Reply to the person"), { target: { value: "Thanks!" } });
    fireEvent.click(screen.getByRole("button", { name: /Send reply/ }));
    expect(await screen.findByText("Thanks!")).toBeTruthy();
    expect(callsTo("help_handover_reply")).toEqual([{ _conversation_id: "c-1", _body: "Thanks!" }]);
  });

  it("opens on the conversation a reply notification links to (?help=)", async () => {
    rpc.mockImplementation(async (fn: string) => fn === "help_conversation_get" ? { data: handedOver([theirReply]), error: null } : defaultRpc(fn));
    renderAt("/dashboard?help=c-1");
    expect(await screen.findByText("Open Fleet and use Add Vehicle.")).toBeTruthy();
    expect(callsTo("help_conversation_get")).toEqual([{ _id: "c-1" }]);
  });

  it("offers read-only auditors no hand-over", () => {
    auth.isReadOnly = true;
    renderAt();
    openPanel();
    ask("can I talk to a person");
    expect(screen.getByText("I don't have a guide for that.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Talk to a person/ })).toBeNull();
    expect(rpc.mock.calls.some((c) => c[0] === "help_handover_route")).toBe(false);
  });

  it("retries saving a conversation whose first save failed, instead of 'try again in a minute' forever (W7)", async () => {
    let starts = 0;
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_conversation_start" ? (++starts === 1 ? { data: null, error: { message: "fetch failed" } } : { data: "conv-2", error: null })
      : fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
      : fn === "help_handover" ? { data: { to: "protectorcare", ref: "PS-000043" }, error: null }
      : defaultRpc(fn));
    answer("fleet", [["Add Vehicle", "click"]]);
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    await screen.findByText(/chosen by AI/);
    expect(await screen.findByText(/aren't being saved right now/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    fireEvent.click(screen.getByRole("button", { name: /Talk to a person/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Send to a person/ }));
    expect(await screen.findByText(/Sent to the ProtectorCare support team/)).toBeTruthy();
    expect(starts).toBe(2);
    // The whole conversation was saved again, question first, before it was sent.
    const turns = callsTo("help_conversation_add_turn").filter((t) => t._conversation_id === "conv-2");
    expect(turns.map((t) => t._kind)).toEqual(["question", "written"]);
    expect(callsTo("help_handover")).toEqual([{ _conversation_id: "conv-2", _message: null }]);
    expect(screen.queryByText(/Try again in a minute/)).toBeNull();
  });

  it("says why when saving keeps failing, and that pressing Send again retries it", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_conversation_start" ? { data: null, error: { message: "fetch failed" } }
      : fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
      : defaultRpc(fn));
    renderAt();
    openPanel();
    ask("talk to a person");
    fireEvent.click(await screen.findByRole("button", { name: /Send to a person/ }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't be saved, so it can't be sent to a person yet\. Check your connection and press Send again/);
    expect(callsTo("help_handover")).toHaveLength(0);
  });

  it("a hand-over that is too long says to shorten the message, not to try again (W6)", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_handover_route" ? { data: { to: "organisation", desk: "helpdesk" }, error: null }
      : fn === "help_handover" ? { data: null, error: { message: "description_too_long" } }
      : defaultRpc(fn));
    renderAt();
    openPanel();
    ask("speak to a human");
    fireEvent.click(await screen.findByRole("button", { name: /Send to a person/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/shorten your message/);
    expect(alert.textContent).not.toMatch(/Try again in a minute/);
  });

  it("a reply that went through is never reported as failed when only the refresh fails (W7)", async () => {
    let gets = 0;
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "help_conversation_get") return ++gets === 1 ? { data: handedOver([theirReply]), error: null } : { data: null, error: { message: "fetch failed" } };
      if (fn === "help_handover_reply") return { data: { ok: true }, error: null };
      return defaultRpc(fn);
    });
    renderAt("/dashboard?help=c-1");
    await screen.findByText("Open Fleet and use Add Vehicle.");
    fireEvent.change(screen.getByLabelText("Reply to the person"), { target: { value: "Thanks!" } });
    fireEvent.click(screen.getByRole("button", { name: /Send reply/ }));
    expect((await screen.findByRole("status")).textContent).toMatch(/Your reply was sent\. Couldn't refresh the conversation/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByLabelText("Reply to the person") as HTMLTextAreaElement).value).toBe("");
    expect(screen.getByText("Thanks!")).toBeTruthy();
    expect(callsTo("help_handover_reply")).toHaveLength(1);
  });

  it("promises a notification only where the person's pages have one (W4)", async () => {
    rpc.mockImplementation(async (fn: string) => fn === "help_conversation_get" ? { data: { ...handedOver([]), handover: { ...handedOver([]).handover, replied: false } }, error: null } : defaultRpc(fn));
    const r = renderAt("/dashboard?help=c-1");
    expect(await screen.findByText(/A person will reply here, and you'll get a notification\./)).toBeTruthy();
    r.unmount();
    auth = { user: { id: "u3" }, roles: ["provider"], isReadOnly: false, tenant: null }; // the standalone provider portal
    renderAt("/provider-portal?help=c-1");
    expect(await screen.findByText(/A person will reply here and under Your questions/)).toBeTruthy();
    expect(screen.queryByText(/you'll get a notification/)).toBeNull();
  });
});

// An answer covers one screen of those offered with the question. What is saved with it, and what a "No"
// counts against — the miss the PRTCAS summary lists, and the screen ids the learning signal counts — is
// that one screen, never every screen that was offered (H06, H07).
describe("HelpAssistant — an answer's screen ids are its own screen's", () => {
  const bookings: HelpScreen = {
    id: "vehicle-bookings", persona: "staff_admin", route: "/fleet/bookings", title: "Vehicle bookings", roles: null, modules: [],
    image: "/help/screens/vehicle-bookings.jpg", labels: [{ text: "Book vehicle", kind: "button", box: [10, 10, 12, 5] }],
  };
  beforeEach(() => { FIXTURE.push(bookings); });
  afterEach(() => { FIXTURE.splice(FIXTURE.indexOf(bookings), 1); });

  it("saves the written turn under the answer's screen, and a 'No' counts against it alone", async () => {
    answer("vehicle-bookings", [["Book vehicle", "click"]]);
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    expect(await screen.findByText(/chosen by AI/)).toBeTruthy();
    // Two screens went with the question; the answer used the second.
    const sent = (invoke.mock.calls[0][1] as { body: { screens: Array<{ id: string }> } }).body.screens.map((x) => x.id);
    expect(sent).toEqual(["fleet", "vehicle-bookings"]);
    expect(within(screen.getByRole("region", { name: "Answer" })).getByRole("listitem").textContent).toBe("On the Vehicle bookings screen, click Book vehicle.");

    await waitFor(() => expect(callsTo("help_conversation_add_turn")).toHaveLength(2));
    const written = callsTo("help_conversation_add_turn")[1];
    expect(written._kind).toBe("written");
    expect(written._screen_ids).toEqual(["vehicle-bookings"]);
    expect(written._answer).toEqual({
      screen_id: "vehicle-bookings", steps: [{ label: "Book vehicle", action: "click", text: "On the Vehicle bookings screen, click **Book vehicle**." }],
    });

    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect(missCalls()[0][1]).toMatchObject({ _reason: "not_answered" });
    expect((missCalls()[0][1] as Record<string, unknown>)._guide_ids).toEqual(["vehicle-bookings"]);
    await waitFor(() => expect(callsTo("record_ai_extraction_feedback")).toHaveLength(1));
    expect(callsTo("record_ai_extraction_feedback")[0]).toMatchObject({ _flow: "help_answer", _action: "rejected", _notes: "→ vehicle-bookings" });
  });

  it("an answer that couldn't be vouched for still counts against every screen offered (the closest one first)", async () => {
    invoke.mockResolvedValueOnce({ data: { answer: HOSTILE_TEXT, verdict: "unverified", structured_answer: null }, error: null });
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    expect(await screen.findByText("I couldn't find a sure answer.")).toBeTruthy();
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect((missCalls()[0][1] as Record<string, unknown>)._guide_ids).toEqual(["fleet", "vehicle-bookings"]);
    await waitFor(() => expect(callsTo("help_conversation_add_turn")).toHaveLength(2));
    expect(callsTo("help_conversation_add_turn")[1]).toMatchObject({ _kind: "none" });
    expect(callsTo("help_conversation_add_turn")[1]._screen_ids).toEqual(["fleet"]);
  });
});

describe("HelpAssistant — learning and reopened answers", () => {
  it("only organisation admins and managers feed the learning loop; a provider's 'No' is still recorded as a miss", async () => {
    auth = { user: { id: "u3" }, roles: ["provider"], isReadOnly: false, tenant: null };
    answer("provider-shifts", [["Accept shift", "click"]]);
    renderAt("/provider-portal/shifts");
    await openPanelWhenReady(); // the provider workspace lookup answers first
    ask("how do I accept a shift");
    await screen.findByText(/chosen by AI/);
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect(callsTo("record_ai_extraction_feedback")).toHaveLength(0);
  });

  it("a reopened 'closest screen' answer keeps its screen (W10)", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "help_conversation_get"
        ? { data: { id: "c-9", title: "x", status: "unanswered", persona: "staff_admin", updated_at: "", turns: [
            { id: "s1", seq: 1, kind: "question", text: "how do I add a vehicle", guide_ids: [], screen_ids: [], answer: null, verdict: null },
            { id: "s2", seq: 2, kind: "none", text: "The AI service had a problem just now.", guide_ids: [], screen_ids: ["fleet"], answer: null, verdict: null },
          ] }, error: null }
        : defaultRpc(fn));
    renderAt("/dashboard?help=c-9");
    expect(await screen.findByText("I couldn't find a sure answer.")).toBeTruthy();
    expect(screen.getByAltText("Screenshot of Fleet")).toBeTruthy();
  });
});
