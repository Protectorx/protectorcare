// The help panel for every persona (docs programme WP1b, design §3.3): which guides each person is shown —
// firm caps from get_my_entities' member_role, a provider space's owner from get_my_space, PRTCAS-only
// guides for operators only — the AI picker's catalogue capped at 40, keyword answers without the AI for
// portal personas, and how a guide card shows "Before you start", explainers and a quoted error message.
// Runs on a fixture library (the real one fills in as the documentation packages land), so each rule is
// tested on its own.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { HelpGuide } from "@/lib/help/guide-types";

const { FIXTURES } = vi.hoisted(() => {
  const g = (o: Partial<HelpGuide> & Pick<HelpGuide, "id" | "title">): HelpGuide => ({
    version: 1, summary: `${o.title}.`, keywords: [], roles: [], modules: [], surface: "desktop", route: "/dashboard",
    steps: [{ text: "Do the thing." }], checks: [{ file: "src/App.tsx", text: "x" }], ...o,
  });
  const bulk = Array.from({ length: 50 }, (_, i) => g({ id: `bulk-${String(i).padStart(2, "0")}`, title: `Bulk guide ${String(i).padStart(2, "0")}`, roles: ["platform_admin"] }));
  return {
    FIXTURES: [
      g({ id: "staff-task", title: "Fixture staff task", roles: ["platform_admin", "company_admin", "manager"] }),
      g({ id: "prtcas-approve", title: "Approve a subcontractor business", roles: ["platform_admin", "company_admin"], prtcasOnly: true }),
      g({ id: "pm-claims", title: "Track a claim on the claims board", personas: ["plan_manager"], entitySection: "claims", route: "/entity?s=claims" }),
      g({ id: "pm-enter-invoice", title: "Enter a provider invoice", personas: ["plan_manager"], entitySection: "invoices", entityCap: "pmAdmin", route: "/entity?s=invoices" }),
      g({ id: "sc-notes", title: "Write a case note", personas: ["support_coordinator"], entitySection: "notes", route: "/entity?s=notes" }),
      g({ id: "firm-rfs", title: "Open a request for service", personas: ["plan_manager", "support_coordinator"], entitySection: "rfs", route: "/entity?s=rfs" }),
      g({ id: "firm-team", title: "Invite someone to your team", personas: ["plan_manager", "support_coordinator"], entitySection: "team", entityCap: "owner", route: "/entity?s=team" }),
      g({ id: "provider-visits", title: "See your upcoming visits", personas: ["provider"], route: "/provider-portal" }),
      g({ id: "provider-add-worker", title: "Add a worker to your space", personas: ["provider"], entityCap: "owner", route: "/provider-portal" }),
      g({
        id: "worker-submit-timesheet", title: "Submit your timesheet", personas: ["worker"], route: "/worker?tab=timesheets",
        when: ["Every shift in the week has finished."],
        steps: [{ text: "Open Timesheets." }, { text: "Press Submit week." }],
        errors: [
          { message: "Timesheet for {week} is already submitted", meaning: "You sent this week already.", fix: "Ask your manager to reopen it." },
          { message: "Shift times overlap with another shift booked for this worker", meaning: "Two shifts cover the same time.", fix: "Fix the times, then submit." },
        ],
      }),
      g({
        id: "worker-pay-periods", title: "How pay periods work", personas: ["worker"], kind: "explainer", route: "/worker?tab=payslips",
        steps: [{ text: "Pay periods run Monday to Sunday." }, { text: "Payslips arrive the Thursday after." }],
      }),
      g({ id: "zz-roster", title: "Zebra roster swap", roles: ["platform_admin"] }),
      ...bulk,
    ],
  };
});

vi.mock("@/lib/help/library", () => ({ ALL_GUIDES: FIXTURES, HELP_LIBRARY_VERSION: 7 }));

let auth: { user: { id: string } | null; roles: string[]; isReadOnly: boolean; tenant: { id: string; is_platform?: boolean } | null };
let enabled: string[];
const invoke = vi.fn();
const rpc = vi.fn();
let rpcAnswers: Record<string, unknown>;
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ ...auth, hasRole: (r: string) => auth.roles.includes(r) }) }));
vi.mock("@/hooks/use-tenant-modules", () => ({
  useTenantModules: () => ({ isModuleEnabled: (id: string) => enabled.includes(id), isLoading: false, error: null }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a) }));

import { HelpAssistant } from "@/components/help/HelpAssistant";
import { HELP_PICKER_CATALOGUE_MAX } from "@/lib/help/search";

const openAt = async (path: string) => {
  render(<MemoryRouter initialEntries={[path]}><HelpAssistant /></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
  return screen.getByRole("dialog");
};
/** The titles in the panel's "All guides" list. */
const listed = (dialog: HTMLElement): string[] => {
  const summary = within(dialog).queryByText(/^All guides \(\d+\)$/);
  if (!summary) return [];
  return within(summary.closest("details") as HTMLElement).getAllByRole("button").map((b) => b.textContent ?? "");
};
const ask = (text: string) => {
  fireEvent.change(screen.getByLabelText("Your question"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
};
const entities = (...rows: Array<{ entity_type: string; status: string; member_role: string }>) => ({ data: rows, error: null });

beforeEach(() => {
  enabled = [];
  invoke.mockReset();
  rpc.mockReset();
  rpcAnswers = {};
  rpc.mockImplementation(async (fn: string) =>
    fn in rpcAnswers ? rpcAnswers[fn]
    : fn === "help_conversation_start" ? { data: "conv-1", error: null }
    : fn === "help_conversation_add_turn" ? { data: { id: "turn-1", seq: 1 }, error: null }
    : { data: null, error: null });
});

describe("plan managers and support coordinators on /entity: firm caps from member_role", () => {
  beforeEach(() => { auth = { user: { id: "pm1" }, roles: [], isReadOnly: false, tenant: null }; });

  it("a plain member of an active plan-management firm sees the claims guide, not invoice intake (pmAdmin) or team (owner)", async () => {
    rpcAnswers.get_my_entities = entities({ entity_type: "plan_management", status: "active", member_role: "member" });
    const dialog = await openAt("/entity");
    await waitFor(() => expect(listed(dialog)).toEqual(["Track a claim on the claims board"]));
  });

  it("an owner of the firm also sees the owner/admin guides", async () => {
    rpcAnswers.get_my_entities = entities({ entity_type: "plan_management", status: "active", member_role: "owner" });
    const dialog = await openAt("/entity");
    await waitFor(() => expect(listed(dialog).sort()).toEqual(["Enter a provider invoice", "Invite someone to your team", "Track a claim on the claims board"]));
    // The plan manager's own starter chip (pm-enter-invoice), and their own example.
    expect(within(dialog).getByText("Ask how to do something — for example “enter an invoice”.")).toBeTruthy();
  });

  it("a support coordinator sees no plan-management guides, and the guides of sections only coordinators have", async () => {
    rpcAnswers.get_my_entities = entities({ entity_type: "support_coordination", status: "active", member_role: "admin" });
    const dialog = await openAt("/entity");
    await waitFor(() => expect(listed(dialog).sort()).toEqual(["Invite someone to your team", "Open a request for service", "Write a case note"]));
  });

  it("asking gets a guide card from keyword search; the AI is never called for a portal persona", async () => {
    rpcAnswers.get_my_entities = entities({ entity_type: "plan_management", status: "active", member_role: "member" });
    await openAt("/entity");
    await waitFor(() => expect(screen.getByText(/^All guides/)).toBeTruthy());
    ask("track my claim");
    expect(await screen.findByRole("region", { name: "Track a claim on the claims board" })).toBeTruthy();
    ask("enter a provider invoice"); // pmAdmin only: not this member's
    expect(await screen.findByText("I don't have a guide for that.")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
    // The unanswered question is reported with the whole library's version (library.ts), not guides.ts's.
    await waitFor(() => expect(rpc.mock.calls.filter((c) => c[0] === "submit_help_guide_miss").map((c) => c[1]._library_version)).toEqual([7]));
  });

  it("an owner of a firm that isn't active yet gets no firm guides — applicant guides wait for owner decision D3", async () => {
    rpcAnswers.get_my_entities = entities({ entity_type: "plan_management", status: "onboarding", member_role: "owner" });
    const dialog = await openAt("/entity");
    await waitFor(() => expect(rpc.mock.calls.some((c) => c[0] === "get_my_entities")).toBe(true));
    expect(await within(dialog).findByText(/I can't answer questions on this page/)).toBeTruthy();
    expect(listed(dialog)).toEqual([]);
  });
});

describe("providers on /provider-portal: who runs the workspace, from get_my_subcontractor_context", () => {
  beforeEach(() => { auth = { user: { id: "p1" }, roles: [], isReadOnly: false, tenant: null }; });

  it("someone who doesn't run the workspace (a field worker: no context row) sees no owner guides", async () => {
    rpcAnswers.get_my_subcontractor_context = { data: null, error: null };
    const dialog = await openAt("/provider-portal");
    expect(rpc.mock.calls.some((c) => c[0] === "get_my_subcontractor_context")).toBe(true);
    expect(listed(dialog)).toEqual(["See your upcoming visits"]);
  });

  it("an owner or admin of a PRTCAS space sees them", async () => {
    rpcAnswers.get_my_subcontractor_context = { data: { entity_id: "e1", name: "Acme Care", mode: "space", status: "active" }, error: null };
    const dialog = await openAt("/provider-portal");
    expect(listed(dialog).sort()).toEqual(["Add a worker to your space", "See your upcoming visits"]);
  });

  it("so does the company admin of a legacy workspace with its own tenant (get_my_space would say no)", async () => {
    auth = { user: { id: "p2" }, roles: ["company_admin"], isReadOnly: false, tenant: { id: "sub-tenant" } };
    rpcAnswers.get_my_subcontractor_context = { data: { entity_id: "e2", name: "Legacy Care", mode: "tenant", status: "active" }, error: null };
    rpcAnswers.get_my_space = { data: null, error: null };
    const dialog = await openAt("/provider-portal/clients");
    expect(listed(dialog).sort()).toEqual(["Add a worker to your space", "See your upcoming visits"]);
    expect(rpc.mock.calls.some((c) => c[0] === "get_my_space")).toBe(false);
  });

  it("while the lookup is pending there is no panel — never 'nothing has been written'", async () => {
    let answer: (v: unknown) => void = () => {};
    rpcAnswers.get_my_subcontractor_context = new Promise((r) => { answer = r; });
    render(<MemoryRouter initialEntries={["/provider-portal"]}><HelpAssistant /></MemoryRouter>);
    await waitFor(() => expect(rpc.mock.calls.some((c) => c[0] === "get_my_subcontractor_context")).toBe(true));
    expect(screen.queryByRole("button", { name: "Open the help assistant" })).toBeNull();
    answer({ data: { entity_id: "e1", mode: "space" }, error: null });
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    expect(listed(screen.getByRole("dialog")).sort()).toEqual(["Add a worker to your space", "See your upcoming visits"]);
  });

  it("a failed lookup is said inside the panel, with a retry; the other guides and 'Talk to a person' stay; the panel stays open through the retry", async () => {
    let calls = 0;
    let release: (v: unknown) => void = () => {};
    rpc.mockImplementation(async (fn: string) => {
      if (fn !== "get_my_subcontractor_context") return { data: null, error: null };
      calls++;
      if (calls === 1) return { data: null, error: { message: "canceling statement due to statement timeout" } };
      return new Promise((r) => { release = r; });
    });
    const dialog = await openAt("/provider-portal");
    // It says exactly what is hidden (one owner guide exists in this library) — never "nothing has been written".
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Couldn't check whether you run this provider's workspace (canceling statement due to statement timeout). One guide for the people who run it is hidden until that check works.",
    );
    expect(within(dialog).queryByText(/Nothing has been written/)).toBeNull();
    expect(listed(dialog)).toEqual(["See your upcoming visits"]);
    expect(within(dialog).getByLabelText("Your question")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await within(dialog).findByRole("status")).toHaveProperty("textContent", "Checking again…");
    release({ data: { entity_id: "e1", mode: "space" }, error: null });
    // Same dialog, still open: the owner guide appears and the alert goes.
    await waitFor(() => expect(listed(dialog).sort()).toEqual(["Add a worker to your space", "See your upcoming visits"]));
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(rpc.mock.calls.filter((c) => c[0] === "submit_help_guide_miss")).toHaveLength(0);
  });
});

describe("questions too short to answer, and a request the server can't read", () => {
  const PICKER_ON = { configured: true, provider: "anthropic", model: "m", written_answers_available: false, guide_picker_available: true, reason: null };
  const invalid = () => ({
    data: null,
    error: Object.assign(new Error("Edge Function returned a non-2xx status code"), {
      name: "FunctionsHttpError", context: new Response(JSON.stringify({ error: "invalid_help_request" }), { status: 400, headers: { "Content-Type": "application/json" } }),
    }),
  });
  beforeEach(() => {
    auth = { user: { id: "m1" }, roles: ["manager"], isReadOnly: false, tenant: { id: "t1" } };
    enabled = ["ai"];
  });
  const guideCalls = () => invoke.mock.calls.filter((c) => (c[1] as { body?: { mode?: string } })?.body?.mode === "help_guide");

  it("a one-character question never reaches the AI, isn't counted as a missing guide, and leaves AI search on", async () => {
    invoke.mockImplementation(async (_fn: string, opts: { body?: { mode?: string } }) =>
      opts?.body?.mode === "help_status" ? { data: PICKER_ON, error: null } : { data: { guide_ids: ["staff-task"] }, error: null });
    await openAt("/dashboard");
    await waitFor(() => expect(screen.getByRole("dialog").textContent).toMatch(/AI looks for the closest guide/));
    ask("?");
    expect(await screen.findByText(/Type a few words about what you're trying to do/)).toBeTruthy();
    expect(guideCalls()).toHaveLength(0);
    expect(rpc.mock.calls.filter((c) => c[0] === "submit_help_guide_miss")).toHaveLength(0);
    ask("zebra stripes paperwork elephants");
    expect(await screen.findByRole("region", { name: "Fixture staff task" })).toBeTruthy();
    expect(guideCalls()).toHaveLength(1);
  });

  it("the server refusing a request as unreadable doesn't switch AI search off for the session", async () => {
    let n = 0;
    invoke.mockImplementation(async (_fn: string, opts: { body?: { mode?: string } }) =>
      opts?.body?.mode === "help_status" ? { data: PICKER_ON, error: null }
      : ++n === 1 ? invalid() : { data: { guide_ids: ["staff-task"] }, error: null });
    await openAt("/dashboard");
    await waitFor(() => expect(screen.getByRole("dialog").textContent).toMatch(/AI looks for the closest guide/));
    ask("zebra stripes paperwork elephants");
    expect(await screen.findByText(/The AI service couldn't read this request, so the AI wasn't asked\. If this keeps happening, reload the page\./)).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).toMatch(/AI looks for the closest guide/);
    ask("zebra stripes paperwork giraffes");
    expect(await screen.findByRole("region", { name: "Fixture staff task" })).toBeTruthy();
    expect(guideCalls()).toHaveLength(2);
  });
});

describe("PRTCAS-only guides", () => {
  it("a company_admin of an ordinary organisation never sees them", async () => {
    auth = { user: { id: "c1" }, roles: ["company_admin"], isReadOnly: false, tenant: { id: "t1" } };
    const dialog = await openAt("/dashboard");
    expect(listed(dialog)).toEqual(["Fixture staff task"]);
  });

  it("a company_admin of the PRTCAS organisation (a PRTCAS operator) does", async () => {
    auth = { user: { id: "c2" }, roles: ["company_admin"], isReadOnly: false, tenant: { id: "prtcas", is_platform: true } };
    const dialog = await openAt("/dashboard");
    expect(listed(dialog).sort()).toEqual(["Approve a subcontractor business", "Fixture staff task"]);
  });
});

describe("the AI picker's catalogue", () => {
  it("a platform admin sees every guide, but the browser sends the picker at most 40 — the closest by words first", async () => {
    auth = { user: { id: "pa" }, roles: ["platform_admin"], isReadOnly: false, tenant: { id: "t1" } };
    enabled = ["ai"];
    const PICKER_ON = { configured: true, provider: "anthropic", model: "m", written_answers_available: false, guide_picker_available: true, reason: null };
    invoke.mockImplementation(async (_fn: string, opts: { body?: { mode?: string } }) =>
      opts?.body?.mode === "help_status" ? { data: PICKER_ON, error: null } : { data: { guide_ids: ["staff-task"] }, error: null });
    const dialog = await openAt("/dashboard");
    expect(listed(dialog).length).toBe(53); // staff task, the PRTCAS guide (platform admins are operators), Zebra, 50 bulk
    // One word in common with one guide: below keyword search's threshold, so the picker is asked.
    ask("zebra stripes paperwork elephants");
    expect(await screen.findByRole("region", { name: "Fixture staff task" })).toBeTruthy();
    const call = invoke.mock.calls.find((c) => (c[1] as { body?: { mode?: string } })?.body?.mode === "help_guide");
    const catalogue = (call?.[1] as { body: { catalogue: Array<{ id: string }> } }).body.catalogue;
    expect(HELP_PICKER_CATALOGUE_MAX).toBe(40);
    expect(catalogue).toHaveLength(40);
    expect(catalogue[0].id).toBe("zz-roster");
    expect(new Set(catalogue.map((e) => e.id)).size).toBe(40);
  });
});

describe("a worker's guide cards", () => {
  beforeEach(() => { auth = { user: { id: "w1" }, roles: ["employee"], isReadOnly: false, tenant: { id: "t1" } }; });

  it("a pasted error message leads the card with what it means and what to do; the steps follow", async () => {
    await openAt("/worker");
    ask("it says Timesheet for week 12 is already submitted");
    const card = await screen.findByRole("region", { name: "Submit your timesheet" });
    // The changing part reads "…" on screen and "details" to a screen reader.
    expect(within(card).getByRole("note", { name: "The message you saw" }).textContent).toBe(
      "The message you saw: “Timesheet for … (a detail)  is already submitted”It means: You sent this week already.What to do: Ask your manager to reopen it.",
    );
    expect(within(card).getByRole("group", { name: "Before you start" })).toBeTruthy();
    expect(within(card).getByText("Every shift in the week has finished.")).toBeTruthy();
    expect(within(card).getAllByRole("listitem").map((li) => li.textContent)).toContain("Press Submit week.");
    // The other error is still there, as a list under "If something goes wrong"; the quoted one isn't repeated.
    const errors = within(card).getByRole("group", { name: "If something goes wrong" });
    expect(errors.querySelector('ul[role="list"]')).not.toBeNull(); // Safari keeps list semantics only with role="list"
    expect(within(errors).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "You see: “Shift times overlap with another shift booked for this worker”It means: Two shifts cover the same time.What to do: Fix the times, then submit.",
    ]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("when the guide's own words match, the steps lead and the errors follow", async () => {
    await openAt("/worker");
    ask("how do I submit my timesheet");
    const card = await screen.findByRole("region", { name: "Submit your timesheet" });
    expect(within(card).queryByRole("note")).toBeNull();
    expect(within(within(card).getByRole("group", { name: "If something goes wrong" })).getAllByRole("listitem")).toHaveLength(2);
  });

  it("a piece of a message leads without claiming the person saw it; sharing words doesn't lead; pasting it all does", async () => {
    await openAt("/worker");
    // Shares "shift" and "time" with "Shift times overlap …" but is no piece of it: the steps lead.
    ask("timesheet shift times");
    const plain = await screen.findByRole("region", { name: "Submit your timesheet" });
    expect(within(plain).queryByRole("note")).toBeNull();
    // A piece of the message: it leads, hedged.
    ask("shift times overlap");
    await waitFor(() => expect(screen.getAllByRole("region", { name: "Submit your timesheet" })).toHaveLength(2));
    const card = screen.getAllByRole("region", { name: "Submit your timesheet" })[1];
    expect(within(card).getByRole("note", { name: "If you saw this message" }).textContent).toMatch(/^If you saw this message: “Shift times overlap/);
    expect(within(card).queryByText(/The message you saw/)).toBeNull();
    ask("Shift times overlap with another shift booked for this worker");
    await waitFor(() => expect(screen.getAllByRole("note", { name: "The message you saw" })).toHaveLength(1));
  });

  it("the same guide shown twice in one conversation keeps every id unique (labels stay attached to their card)", async () => {
    await openAt("/worker");
    ask("how do I submit my timesheet");
    await screen.findByRole("region", { name: "Submit your timesheet" });
    ask("how do I submit my timesheet");
    await waitFor(() => expect(screen.getAllByRole("region", { name: "Submit your timesheet" })).toHaveLength(2));
    const ids = Array.from(document.querySelectorAll("[id]")).map((e) => e.id).filter((id) => id.startsWith("help-guide-"));
    expect(ids.length).toBeGreaterThanOrEqual(4);
    expect(new Set(ids).size).toBe(ids.length);
    for (const g of screen.getAllByRole("group", { name: "If something goes wrong" })) expect(g).toBeTruthy();
  });

  it("feedback on a guide is sent with the whole library's version (library.ts)", async () => {
    await openAt("/worker");
    ask("how do I submit my timesheet");
    fireEvent.click(await screen.findByRole("button", { name: "Helpful: Submit your timesheet" }));
    await waitFor(() => expect(rpc.mock.calls.find((c) => c[0] === "submit_help_guide_feedback")?.[1]).toMatchObject({
      _guide_id: "worker-submit-timesheet", _library_version: 7, _helpful: true,
    }));
  });

  it("an explainer reads as paragraphs, not numbered steps; worker starter chips are the worker's", async () => {
    const dialog = await openAt("/worker");
    expect(listed(dialog).sort()).toEqual(["How pay periods work", "Submit your timesheet"]);
    // The starter chip (worker-submit-timesheet) plus the "All guides" entry.
    expect(within(dialog).getAllByRole("button", { name: "Submit your timesheet" })).toHaveLength(2);
    fireEvent.click(within(dialog).getByRole("button", { name: "How pay periods work" }));
    const card = await screen.findByRole("region", { name: "How pay periods work" });
    expect(within(card).getByText("Pay periods run Monday to Sunday.").tagName).toBe("P");
    expect(within(card).queryAllByRole("listitem")).toHaveLength(0);
  });
});
