// The provider workspace lookup (get_my_subcontractor_context) in the help panel, on a library where — as the
// design makes them — every provider guide is for the people who run the workspace (entityCap: "owner"):
//  - a failed lookup is never "nothing has been written": the panel says the check failed, offers a person and
//    a retry, and logs nothing as a missing guide;
//  - with no provider guides in the library, a failed lookup decides nothing: it is said, but never given as the
//    reason nothing can be answered, and the question is counted;
//  - AuthContext handing over a new user object for the same person (tab refocus, token refresh) neither
//    re-runs the lookup nor closes or resets the open panel (fix round 2: a fix-round-1 regression);
//  - a one-character question where nothing can be answered is not counted and doesn't open the hand-over.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { HelpGuide } from "@/lib/help/guide-types";

const { FIXTURES } = vi.hoisted(() => {
  const g = (o: Partial<HelpGuide> & Pick<HelpGuide, "id" | "title">): HelpGuide => ({
    version: 1, summary: `${o.title}.`, keywords: [], roles: [], modules: [], surface: "desktop", route: "/provider-portal",
    steps: [{ text: "Do the thing." }], checks: [{ file: "src/App.tsx", text: "x" }], personas: ["provider"], entityCap: "owner", ...o,
  });
  return { FIXTURES: [g({ id: "provider-book-visit", title: "Book a visit for a client" }), g({ id: "provider-add-worker", title: "Add a worker to your space" })] };
});
vi.mock("@/lib/help/library", () => ({ ALL_GUIDES: FIXTURES, HELP_LIBRARY_VERSION: 3 }));

let auth: { user: { id: string } | null; roles: string[]; isReadOnly: boolean; tenant: { id: string } | null };
const invoke = vi.fn();
const rpc = vi.fn();
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ ...auth, hasRole: (r: string) => auth.roles.includes(r) }) }));
vi.mock("@/hooks/use-tenant-modules", () => ({ useTenantModules: () => ({ isModuleEnabled: () => false, isLoading: false, error: null }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a) }));

import { HelpAssistant } from "@/components/help/HelpAssistant";

const ask = (text: string) => {
  fireEvent.change(screen.getByLabelText("Your question"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
};
const misses = () => rpc.mock.calls.filter((c) => c[0] === "submit_help_guide_miss");
const lookups = () => rpc.mock.calls.filter((c) => c[0] === "get_my_subcontractor_context");
let context: unknown;

beforeEach(() => {
  auth = { user: { id: "p1" }, roles: [], isReadOnly: false, tenant: null };
  invoke.mockReset();
  rpc.mockReset();
  context = { data: { entity_id: "e1", mode: "space" }, error: null };
  rpc.mockImplementation(async (fn: string) =>
    fn === "get_my_subcontractor_context" ? context
    : fn === "help_conversation_start" ? { data: "conv-1", error: null }
    : fn === "help_conversation_add_turn" ? { data: { id: "turn-1", seq: 1 }, error: null }
    : fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
    : { data: null, error: null });
});

describe("a failed provider lookup where every provider guide is for the people who run the workspace", () => {
  it("says the check failed — never 'nothing has been written' — offers a person, and counts no question as a missing guide", async () => {
    context = { data: null, error: { message: "timeout" } };
    render(<MemoryRouter initialEntries={["/provider-portal"]}><HelpAssistant /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "Couldn't check whether you run this provider's workspace (timeout). 2 guides for the people who run it are hidden until that check works.",
    );
    expect(dialog.textContent).not.toMatch(/Nothing has been written/);
    expect(dialog.textContent).toMatch(/couldn't check which guides are yours/);
    expect(within(dialog).getByRole("button", { name: /Talk to a person/ })).toBeTruthy();
    ask("how do I book a visit");
    expect(await screen.findByText("I can't answer questions on this page right now.")).toBeTruthy();
    expect(screen.getByText(/I couldn't check which guides are yours, so I won't guess\. A person can answer instead\./)).toBeTruthy();
    expect(misses()).toHaveLength(0);
    expect(invoke).not.toHaveBeenCalled();
  });
});

// Moved from help-assistant.test.tsx, which ran these on the real library while it had no provider guides at all.
// Since docs phase 2 every real provider guide is for the people who run the workspace, so the real library can no
// longer show a lookup that decides nothing. Here the library has guides, but none for providers.
describe("a failed provider lookup where no guide depends on it (a library with no provider guides)", () => {
  const staffOnly: HelpGuide = {
    id: "fixture-roster-shift", version: 1, title: "Roster a shift", summary: "Roster a shift.", keywords: [], roles: ["manager"],
    modules: [], surface: "desktop", route: "/schedule", steps: [{ text: "Do the thing." }], checks: [{ file: "src/App.tsx", text: "x" }],
  };
  beforeEach(() => {
    const saved = FIXTURES.splice(0, FIXTURES.length, staffOnly);
    return () => { FIXTURES.splice(0, FIXTURES.length, ...saved); };
  });

  it("says the check failed, without claiming any guide is hidden", async () => {
    context = { data: null, error: { message: "timeout" } };
    render(<MemoryRouter initialEntries={["/provider-portal"]}><HelpAssistant /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    const alert = await within(screen.getByRole("dialog")).findByRole("alert");
    expect(alert.textContent).toBe("Couldn't check whether you run this provider's workspace (timeout).");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("is not given as the reason nothing can be answered, and the question is counted (fix round 3)", async () => {
    context = { data: null, error: { message: "timeout" } };
    render(<MemoryRouter initialEntries={["/provider-portal"]}><HelpAssistant /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).not.toMatch(/couldn't check which guides are yours/);
    ask("how do I book a visit");
    expect(await screen.findByText("I can't answer questions on this page yet.")).toBeTruthy();
    await waitFor(() => expect(rpc.mock.calls.some((c) => c[0] === "submit_help_guide_miss")).toBe(true));
  });
});

describe("the open panel survives the auth context changing its user object for the same person", () => {
  it("keeps the conversation and the panel open, and doesn't run the lookup again", async () => {
    const view = render(<MemoryRouter initialEntries={["/provider-portal"]}><HelpAssistant /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    ask("book a visit");
    expect(await screen.findByRole("region", { name: "Book a visit for a client" })).toBeTruthy();
    expect(lookups()).toHaveLength(1);
    // A tab refocus / token refresh: same person, new object (and a new hasRole function from the mock).
    auth = { ...auth, user: { id: "p1" } };
    view.rerender(<MemoryRouter initialEntries={["/provider-portal"]}><HelpAssistant /></MemoryRouter>);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Book a visit for a client" })).toBeTruthy();
    expect(lookups()).toHaveLength(1);
  });

  it("a different person does get a fresh lookup (no answer carried over from another login)", async () => {
    const view = render(<MemoryRouter initialEntries={["/provider-portal"]}><HelpAssistant /></MemoryRouter>);
    await screen.findByRole("button", { name: "Open the help assistant" });
    auth = { ...auth, user: { id: "p2" } };
    let answer: (v: unknown) => void = () => {};
    context = new Promise((r) => { answer = r; });
    view.rerender(<MemoryRouter initialEntries={["/provider-portal"]}><HelpAssistant /></MemoryRouter>);
    await waitFor(() => expect(lookups()).toHaveLength(2));
    // p1's "runs the workspace" answer is not used for p2 while p2's own lookup is pending.
    expect(screen.queryByRole("button", { name: "Open the help assistant" })).toBeNull();
    answer({ data: null, error: null });
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    expect(screen.getByRole("dialog").textContent).toMatch(/I can't answer questions on this page yet/);
  });
});

describe("one-character questions where nothing can be answered", () => {
  it("get the honest answer, are not counted as a missing guide, and don't open the hand-over", async () => {
    context = { data: null, error: null }; // not an owner: every guide here is owner-only → nothing to answer from
    render(<MemoryRouter initialEntries={["/provider-portal"]}><HelpAssistant /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    ask("?");
    expect(await screen.findByText("I can't answer questions on this page yet.")).toBeTruthy();
    expect(misses()).toHaveLength(0);
    expect(screen.queryByRole("region", { name: "Talk to a person" })).toBeNull();
  });
});

describe("fix round 3: the in-panel Try again, and what earlier answers say once it works", () => {
  it("keeps the Try again button while it checks (focus stays), says a repeat failure, and leaves earlier answers' words alone", async () => {
    let calls = 0;
    let release: (v: unknown) => void = () => {};
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "get_my_subcontractor_context") {
        calls++;
        if (calls === 2) return new Promise((r) => { release = r; });
        return calls === 1 ? { data: null, error: { message: "timeout" } } : { data: { entity_id: "e1", mode: "space" }, error: null };
      }
      return fn === "help_conversation_start" ? { data: "conv-1", error: null }
        : fn === "help_conversation_add_turn" ? { data: { id: "turn-1", seq: 1 }, error: null }
        : { data: null, error: null };
    });
    render(<MemoryRouter initialEntries={["/provider-portal"]}><HelpAssistant /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    ask("how do I book a visit");
    expect(await screen.findByText("I can't answer questions on this page right now.")).toBeTruthy();
    const dialog = screen.getByRole("dialog");
    const retry = within(dialog).getByRole("button", { name: "Try again" });
    fireEvent.click(retry);
    await waitFor(() => expect(within(dialog).getByText("Checking again…")).toBeTruthy());
    // The same button stays (aria-disabled, so it keeps focus); pressing it while checking does nothing.
    expect(within(dialog).getByRole("button", { name: "Try again" })).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(retry);
    expect(calls).toBe(2);
    release({ data: null, error: { message: "timeout" } });
    const lookupAlert = () => within(screen.getByRole("dialog")).queryAllByRole("alert")
      .find((a) => /whether you run this provider/.test(a.textContent ?? "")) ?? null;
    await waitFor(() => expect(lookupAlert()?.textContent).toMatch(/Tried again once — it still didn't work\.$/));
    expect(retry.getAttribute("aria-disabled")).toBe("false");
    // Now it works: the alert goes, the guides appear — and the earlier unanswered question keeps its words.
    fireEvent.click(retry);
    await waitFor(() => expect(lookupAlert()).toBeNull());
    expect(screen.getByText("I can't answer questions on this page right now.")).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).not.toMatch(/Nothing has been written/);
  });
});

describe("fix round 3: a failed lookup that hides some guides while others can answer", () => {
  const extra: HelpGuide = { ...FIXTURES[0], id: "provider-send-message", title: "Send a message to a coordinator", summary: "Message a coordinator.", entityCap: undefined };
  beforeEach(() => { FIXTURES.push(extra); return () => { FIXTURES.splice(FIXTURES.indexOf(extra), 1); }; });

  it("a question for a hidden guide says it is hidden until the check works, and is not counted as missing", async () => {
    context = { data: null, error: { message: "timeout" } };
    render(<MemoryRouter initialEntries={["/provider-portal"]}><HelpAssistant /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    ask("book a visit");
    expect(await screen.findByText("There's a guide for this, but it's hidden right now.")).toBeTruthy();
    expect(screen.getByText("It shows once the check at the top works. Press Try again there, or talk to a person.")).toBeTruthy();
    expect(misses()).toHaveLength(0);
    // A question no guide answers, hidden or not, is still counted.
    ask("quantum flux capacitor");
    expect(await screen.findByText("I don't have a guide for that.")).toBeTruthy();
    await waitFor(() => expect(misses()).toHaveLength(1));
  });
});
