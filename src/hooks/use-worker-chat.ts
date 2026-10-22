// G16 — Team Chat and the Knowledge Base on the worker phone app, through the worker_mobile_* wrappers
// (20261002020500): the PIN session is resolved to the worker's own staff login server-side.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { rpc } from "@/hooks/use-worker-mobile";

function useToken() { return useWorkerSession().session?.token ?? null; }
async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await rpc<T>(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export interface ChatChannel { id: string; name: string; description: string | null; is_private: boolean; is_default: boolean; is_member: boolean; unread: number; last_message_at: string | null }
export interface ChatPerson { user_id: string; name: string; unread: number; last_at: string | null }
export interface ChatOverview { me: string; channels: ChatChannel[]; people: ChatPerson[] }
export interface ChatMessage { id: string; author_id: string; author: string; body: string; created_at: string; mine: boolean }
export interface KbArticle { id: string; title: string; body: string; category: string; requires_ack: boolean; version: number; updated_at: string; my_ack_at: string | null }

/** Server errors → what the phone says. `null` means "show the generic retry card". */
export function chatProblem(e: unknown): string | null {
  const m = e instanceof Error ? e.message : String(e ?? "");
  if (m.includes("no_account")) return "Team chat needs a staff login linked to your worker record. Ask your manager to set one up.";
  if (m.includes("chat_not_enabled")) return "Team chat isn’t switched on for your organisation.";
  if (m.includes("knowledge_not_enabled")) return "The knowledge base isn’t switched on for your organisation.";
  if (m.includes("not_authorised")) return "Your login isn’t on the team for chat — ask your manager.";
  return null;
}

export function useChatOverview(enabled = true) {
  const token = useToken();
  // Team chat / Knowledge render their own errors (chatProblem or a retry card): no app-wide toast too.
  return useQuery({ queryKey: ["wm-chat", "overview", token], enabled: !!token && enabled, retry: false, refetchInterval: 30_000, meta: { errorInline: true },
    queryFn: () => call<ChatOverview>("worker_mobile_chat_overview", { _session_token: token }) });
}

export function useChatConversation(target: { kind: "channel" | "dm"; id: string } | null) {
  const token = useToken();
  return useQuery({
    queryKey: ["wm-chat", "conv", target?.kind, target?.id, token], enabled: !!token && !!target, refetchInterval: 10_000, meta: { errorInline: true },
    queryFn: async () => {
      const t = target!;
      const msgs = await call<ChatMessage[]>(t.kind === "channel" ? "worker_mobile_chat_messages" : "worker_mobile_chat_dm_thread",
        t.kind === "channel" ? { _session_token: token, _channel_id: t.id } : { _session_token: token, _other: t.id });
      // Opening a conversation marks it read; a failure here must not hide the messages.
      void call(t.kind === "channel" ? "worker_mobile_chat_mark_read" : "worker_mobile_chat_dm_mark_read",
        t.kind === "channel" ? { _session_token: token, _channel_id: t.id } : { _session_token: token, _other: t.id }).catch(() => undefined);
      return msgs ?? [];
    },
  });
}

export function useChatSend() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, id, body }: { kind: "channel" | "dm"; id: string; body: string }) =>
      call(kind === "channel" ? "worker_mobile_chat_post" : "worker_mobile_chat_dm_send",
        kind === "channel" ? { _session_token: token, _channel_id: id, _body: body } : { _session_token: token, _other: id, _body: body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["wm-chat"] }),
  });
}

export function useChatJoin() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (channelId: string) => call("worker_mobile_chat_join", { _session_token: token, _channel_id: channelId }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["wm-chat"] }),
  });
}

export function useKbLibrary(enabled = true) {
  const token = useToken();
  return useQuery({ queryKey: ["wm-kb", token], enabled: !!token && enabled, retry: false, meta: { errorInline: true },
    queryFn: async () => (await call<{ articles: KbArticle[] }>("worker_mobile_kb_library", { _session_token: token }))?.articles ?? [] });
}

export function useKbAcknowledge() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (articleId: string) => call("worker_mobile_kb_acknowledge", { _session_token: token, _article_id: articleId }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["wm-kb"] }),
  });
}
