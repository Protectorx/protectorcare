// Settings → "Help assistant AI" and Settings → AI connection read help_status (TC-11): they say what the
// help assistant actually runs on, "not set up" when nothing can run, and on a failed check they show an
// error — never the old guess ("ProtectorCare AI (Anthropic) · Claude Haiku 4.5").
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { HelpStatus } from "@/lib/help/ai-model";

let auth: { roles: string[]; hasRole: (r: string) => boolean };
let aiModule = true;
const invoke = vi.fn();
const rpc = vi.fn();
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("@/hooks/use-tenant-modules", () => ({
  useTenantModules: () => ({ isModuleEnabled: (id: string) => id === "ai" && aiModule, isLoading: false, error: null }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { HelpAssistantAiCard } from "@/components/help/HelpAssistantAiCard";
import AiConnection from "@/pages/AiConnection";

const status = (s: Partial<HelpStatus>): HelpStatus => ({
  configured: true, provider: "anthropic", model: "claude-haiku-4-5-20251001",
  written_answers_available: true, guide_picker_available: true, reason: null, ...s,
});
const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<HelmetProvider><QueryClientProvider client={qc}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider></HelmetProvider>);
};
const failing = (code: string, status = 503) => ({
  data: null,
  error: Object.assign(new Error("x"), { name: "FunctionsHttpError", context: new Response(JSON.stringify({ error: code }), { status }) }),
});

beforeEach(() => {
  auth = { roles: ["manager"], hasRole: (r) => auth.roles.includes(r) };
  aiModule = true;
  invoke.mockReset();
  rpc.mockReset();
});

describe("Settings → Help assistant AI", () => {
  it("shows the provider and model help_status reports — Ollama when the platform runs on Ollama", async () => {
    invoke.mockResolvedValue({ data: status({ provider: "ollama", model: "gpt-oss:120b" }), error: null });
    wrap(<HelpAssistantAiCard canManageAi={false} />);
    expect(await screen.findByText("ProtectorCare AI (Ollama)")).toBeTruthy();
    expect(screen.getByText("gpt-oss:120b")).toBeTruthy();
    expect(screen.queryByText(/Anthropic|Haiku/)).toBeNull();
    // The real library has no screens yet, so written answers aren't offered — and the card says so, without
    // describing answers written from screenshots that don't exist (decision 1).
    expect(screen.getByText("Not offered — written answers haven't been set up for your pages.")).toBeTruthy();
    expect(screen.queryByText(/screenshot/i)).toBeNull();
    expect(screen.getByText(/AI is only asked when no guide matches your words, to pick the closest guides/)).toBeTruthy();
    expect(screen.getByText(/On — when your words match no guide, AI picks the closest guides/)).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith("ai-assistant", expect.objectContaining({ body: { mode: "help_status" } }));
  });

  it("says when no AI is set up instead of naming a model that doesn't run", async () => {
    invoke.mockResolvedValue({ data: status({ configured: false, provider: null, model: null, written_answers_available: false, guide_picker_available: false, reason: "ai_not_configured" }), error: null });
    wrap(<HelpAssistantAiCard canManageAi />);
    expect(await screen.findByText("None — AI isn't set up")).toBeTruthy();
    expect(screen.getByText("AI not in use")).toBeTruthy();
    expect(screen.queryByText(/Haiku/)).toBeNull();
  });

  it("shows a failed check as an error with a retry, never a guess", async () => {
    invoke.mockResolvedValueOnce(failing("ai_provider_error"));
    wrap(<HelpAssistantAiCard canManageAi={false} />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Couldn't check which AI the help assistant uses: the check couldn't run just now/);
    expect(screen.queryByText(/Anthropic|Haiku|AI in use|AI not in use/)).toBeNull();
    invoke.mockResolvedValueOnce({ data: status({}), error: null });
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(await screen.findByText("ProtectorCare AI (Anthropic)")).toBeTruthy();
  });

  it("isn't shown to accounts the help assistant's settings don't apply to", () => {
    auth.roles = ["participant"];
    const { container } = wrap(<HelpAssistantAiCard canManageAi={false} />);
    expect(container.textContent).toBe("");
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("Settings → AI connection", () => {
  const connected = { data: { connected: true, provider: "openai", model: "gpt-4.1-mini", has_key: true, verified_at: "2026-10-01T00:00:00Z" }, error: null };

  it("says the help assistant uses the connection, with the model help_status reports", async () => {
    rpc.mockResolvedValue(connected);
    invoke.mockResolvedValue({ data: status({ provider: "tenant", model: "gpt-4.1-mini" }), error: null });
    wrap(<AiConnection />);
    expect(await screen.findByText(/The help assistant's AI uses this connection/)).toBeTruthy();
    expect(screen.getAllByText("gpt-4.1-mini").length).toBeGreaterThan(0);
  });

  it("lists the help assistant's AI among what runs on the connection, without claiming written answers (U22)", async () => {
    rpc.mockResolvedValue(connected);
    invoke.mockResolvedValue({ data: status({ provider: "tenant", model: "gpt-4.1-mini" }), error: null });
    wrap(<AiConnection />);
    const heading = await screen.findByText("What runs on your connection");
    const items = Array.from(heading.parentElement!.querySelectorAll("li")).map((li) => li.textContent);
    expect(items).toContain("· The help assistant's AI");
    expect(items.filter((t) => /help assistant/i.test(t ?? ""))).toEqual(["· The help assistant's AI"]);
    // Nothing writes answers while the screen library is empty, so the page never names them.
    expect(document.body.textContent ?? "").not.toMatch(/AI answers/);
  });

  it("says so when the help assistant can't use the connection, or doesn't run on it", async () => {
    rpc.mockResolvedValue(connected);
    invoke.mockResolvedValue({ data: status({ configured: false, provider: "tenant", model: null, reason: "tenant_ai_unavailable", written_answers_available: false, guide_picker_available: false }), error: null });
    const r = wrap(<AiConnection />);
    expect(await screen.findByText(/can't use this connection right now, so it isn't asking any AI/)).toBeTruthy();
    r.unmount();
    invoke.mockResolvedValue({ data: status({}), error: null });
    wrap(<AiConnection />);
    expect(await screen.findByText(/doesn't run on this connection/)).toBeTruthy();
    expect(screen.getByText(/ProtectorCare AI \(Anthropic\)/)).toBeTruthy();
  });

  it("a failed help check is an error, and a failed connection check is not 'No connection'", async () => {
    rpc.mockResolvedValue(connected);
    invoke.mockResolvedValue(failing("forbidden", 403));
    const r = wrap(<AiConnection />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn't check what the help assistant runs on/);
    expect(screen.queryByText(/uses this connection · model/)).toBeNull();
    r.unmount();
    rpc.mockResolvedValue({ data: null, error: { message: "permission denied for function ai_connection_status" } });
    wrap(<AiConnection />);
    expect(await screen.findByText(/Couldn't load your AI connection/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/No connection\./)).toBeNull());
  });
});
