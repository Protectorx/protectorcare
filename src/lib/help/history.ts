// "Your questions": the help assistant's conversation history (migration 20261028180000_help_conversations).
// Thin, typed wrappers over the RPCs — every one is limited server-side to the caller's own conversations.
// A failed call throws, so the assistant can say history isn't being saved instead of pretending it is.

import { dbRpc } from "@/integrations/supabase/db";
import type { HelpPersona } from "./screens";
import type { Handover } from "./handover";

export type HelpTurnKind = "question" | "guides" | "written" | "none" | "off_topic";

export interface ConversationSummary {
  id: string;
  title: string;
  status: "open" | "answered" | "unanswered";
  persona: HelpPersona;
  updated_at: string;
  /** Set once the conversation was sent to a person ("Talk to a person"); no messages in the list. */
  handover?: Handover | null;
}

export interface StoredTurn {
  id: string;
  seq: number;
  kind: HelpTurnKind;
  text: string | null;
  guide_ids: string[];
  screen_ids: string[];
  answer: unknown;
  verdict: boolean | null;
}

export interface StoredConversation extends ConversationSummary {
  turns: StoredTurn[];
}

/** A failed call: the message for the person, and the server's refusal code (the text before any ":") as `code`. */
export type HistoryError = Error & { code: string };
const fail = (what: string, error: { message: string } | null): HistoryError =>
  Object.assign(new Error(`Couldn't ${what}${error ? `: ${error.message}` : ""}`), { code: error?.message.split(":")[0].trim() ?? "" });

export async function startConversation(persona: HelpPersona, question: string): Promise<string> {
  const { data, error } = await dbRpc<string>("help_conversation_start", { _persona: persona, _question: question });
  if (error || !data) throw fail("save the question", error);
  return data;
}

export async function addTurn(conversationId: string, turn: {
  kind: HelpTurnKind; text?: string | null; guideIds?: string[]; screenIds?: string[]; answer?: unknown;
}): Promise<{ id: string; seq: number }> {
  const { data, error } = await dbRpc<{ id: string; seq: number }>("help_conversation_add_turn", {
    _conversation_id: conversationId,
    _kind: turn.kind,
    _text: turn.text ?? null,
    _guide_ids: turn.guideIds ?? [],
    _screen_ids: turn.screenIds ?? [],
    _answer: turn.answer ?? null,
  });
  if (error || !data) throw fail("save the answer", error);
  return data;
}

export async function setVerdict(turnId: string, helpful: boolean): Promise<void> {
  const { error } = await dbRpc("help_conversation_verdict", { _turn_id: turnId, _helpful: helpful });
  if (error) throw fail("save your answer", error);
}

export async function myConversations(limit = 30): Promise<ConversationSummary[]> {
  const { data, error } = await dbRpc<ConversationSummary[]>("help_conversations_mine", { _limit: limit });
  if (error) throw fail("load your questions", error);
  return data ?? [];
}

export async function getConversation(id: string): Promise<StoredConversation> {
  const { data, error } = await dbRpc<StoredConversation>("help_conversation_get", { _id: id });
  if (error || !data) throw fail("open that conversation", error);
  return data;
}
