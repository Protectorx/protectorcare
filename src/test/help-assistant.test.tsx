// The floating help assistant: role/module filtering in the panel, keyword answers with numbered
// steps and "Take me there" links, honest "no guide" answers, AI only when the AI module is on (and
// only guide ids come back — steps are always the library's), feedback stored via the RPC.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

let auth: { user: { id: string } | null; roles: string[]; isReadOnly: boolean; tenant: { id: string } | null };
let enabled: string[];
let modulesError: unknown = null;
const invoke = vi.fn();
const rpc = vi.fn();

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("@/hooks/use-tenant-modules", () => ({
  useTenantModules: () => ({ isModuleEnabled: (id: string) => enabled.includes(id), isLoading: false, error: modulesError }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a) }));

import { HelpAssistant } from "@/components/help/HelpAssistant";

const renderAt = (path = "/dashboard") => render(<MemoryRouter initialEntries={[path]}><HelpAssistant /></MemoryRouter>);
const openPanel = () => fireEvent.click(screen.getByRole("button", { name: "Open the help assistant" }));
const ask = (text: string) => {
  fireEvent.change(screen.getByLabelText("Your question"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
};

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
    invoke.mockResolvedValue({ data: { guide_ids: ["create-client", "add-employee"] }, error: null });
    renderAt();
    openPanel();
    ask("onboarding somebody fresh 430123456");
    await waitFor(() => expect(screen.getByRole("region", { name: "Create a client" })).toBeTruthy());
    // hr is off for this tenant, so the AI's second pick is not shown.
    expect(screen.queryByRole("region", { name: "Add an employee" })).toBeNull();
    const body = invoke.mock.calls[0][1].body;
    expect(body.mode).toBe("help_guide");
    expect(body.question).not.toContain("430123456");
    expect(body.catalogue.map((c: { id: string }) => c.id)).not.toContain("add-employee");
    expect(Object.keys(body.catalogue[0]).sort()).toEqual(["id", "keywords", "summary", "title"]);
  });

  it("an AI failure is reported, not shown as a silent empty answer", async () => {
    enabled = ["client-management", "ai"];
    invoke.mockResolvedValue({ data: null, error: new Error("503") });
    renderAt();
    openPanel();
    ask("zzz qqq");
    await waitFor(() => expect(screen.getByText(/AI search couldn't be reached/)).toBeTruthy());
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
      _guide_id: "create-client", _guide_version: 1, _helpful: false, _surface: "desktop",
    }));
  });

  it("says when the module list couldn't be read instead of silently hiding guides", () => {
    modulesError = new Error("x");
    renderAt();
    openPanel();
    expect(screen.getByText(/Couldn't check which modules/)).toBeTruthy();
  });
});
