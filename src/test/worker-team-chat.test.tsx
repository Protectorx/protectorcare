// G16 — Team Chat + Knowledge Base on the worker phone app: the panels call the worker_mobile_*
// wrappers with the PIN session, and a server refusal is explained, never shown as an empty list.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const rpc = vi.fn();
vi.mock("@/hooks/use-worker-mobile", () => ({ rpc: (...a: unknown[]) => rpc(...a) }));
vi.mock("@/contexts/WorkerSessionContext", () => ({ useWorkerSession: () => ({ session: { token: "tok" } }) }));

import { KnowledgePanel, TeamChatPanel } from "@/pages/mobile/TeamChatPanel";
import { chatProblem } from "@/hooks/use-worker-chat";

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
beforeEach(() => rpc.mockReset());

describe("worker team chat", () => {
  it("lists channels and people from the session wrapper", async () => {
    rpc.mockImplementation(async (fn: string) => fn === "worker_mobile_chat_overview"
      ? { data: { me: "u", channels: [{ id: "c1", name: "general", is_private: false, is_default: true, is_member: true, unread: 2, description: null, last_message_at: null }], people: [{ user_id: "m1", name: "Sam Riley", unread: 0, last_at: null }] }, error: null }
      : { data: [], error: null });
    wrap(<TeamChatPanel />);
    expect(await screen.findByText("#general")).toBeTruthy();
    expect(screen.getByText("Sam Riley")).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith("worker_mobile_chat_overview", { _session_token: "tok" });
  });
  it("opening a channel loads it and sends with the session", async () => {
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "worker_mobile_chat_overview") return { data: { me: "u", channels: [{ id: "c1", name: "general", is_private: false, is_default: true, is_member: true, unread: 0, description: null, last_message_at: null }], people: [] }, error: null };
      if (fn === "worker_mobile_chat_messages") return { data: [{ id: "m", author_id: "x", author: "Sam Riley", body: "Morning all", created_at: new Date().toISOString(), mine: false }], error: null };
      return { data: { ok: true }, error: null };
    });
    wrap(<TeamChatPanel />);
    fireEvent.click(await screen.findByText("#general"));
    expect(await screen.findByText("Morning all")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "On my way" } });
    fireEvent.click(screen.getByText("Send"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("worker_mobile_chat_post", { _session_token: "tok", _channel_id: "c1", _body: "On my way" }));
  });
  it("explains a disabled module instead of showing an empty list", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "chat_not_enabled" } });
    wrap(<TeamChatPanel />);
    expect(await screen.findByText("Team chat isn’t switched on for your organisation.")).toBeTruthy();
    expect(screen.queryByText("No channels yet.")).toBeNull();
  });
  it("maps server reasons", () => {
    expect(chatProblem(new Error("no_account"))).toContain("staff login");
    expect(chatProblem(new Error("knowledge_not_enabled"))).toContain("knowledge base");
    expect(chatProblem(new Error("boom"))).toBeNull();
  });
});

describe("worker knowledge base", () => {
  it("shows an article and records the acknowledgement", async () => {
    let acked = false;
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "worker_mobile_kb_library") return { data: { articles: [{ id: "a1", title: "Manual handling", body: "Bend your knees.", category: "Safety", requires_ack: true, version: 1, updated_at: "", my_ack_at: acked ? new Date().toISOString() : null }] }, error: null };
      if (fn === "worker_mobile_kb_acknowledge") { acked = true; return { data: { ok: true }, error: null }; }
      return { data: null, error: null };
    });
    wrap(<KnowledgePanel />);
    fireEvent.click(await screen.findByText("Manual handling"));
    fireEvent.click(screen.getByText("I’ve read and understood this"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("worker_mobile_kb_acknowledge", { _session_token: "tok", _article_id: "a1" }));
    expect(await screen.findByText(/You acknowledged this version/)).toBeTruthy();
  });
});
