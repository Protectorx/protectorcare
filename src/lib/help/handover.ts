// "Talk to a person": hand a help-assistant conversation to a real person (migration
// 20261028190000_help_handover). The server decides where it goes — a worker's own organisation (its
// Helpdesk, or its admins and managers) or the ProtectorCare support team — builds what is sent from the
// stored conversation, and redacts the optional message. Thin, typed wrappers; a failed call throws.

import { dbRpc } from "@/integrations/supabase/db";

export type HandoverTo = "organisation" | "protectorcare";

/**
 * Why help_handover_route answered {to: null}: "no_route", this login has nobody it may ask; "no_operators", it
 * could ask, but nobody can take questions right now (ProtectorCare has no support team set up). Missing from
 * a server older than round 4.
 */
export type HandoverNobodyReason = "no_route" | "no_operators";

/** Where "Talk to a person" would go for this person, or `to: null` when nobody could receive it. */
export interface HandoverRoute {
  to: HandoverTo | null;
  /** Organisation route only: its Helpdesk, or (without the module) its admins and managers. */
  desk?: "helpdesk" | "managers";
  /** With `to: null` only: why (help_handover_route's `reason`). */
  reason?: HandoverNobodyReason;
}

export interface HandoverMessage {
  from: "you" | "person" | "system";
  name?: string;
  body: string;
  at: string;
}

/** The person-to-person part of a conversation, as its owner sees it. */
export interface Handover {
  to: HandoverTo;
  desk?: "helpdesk" | "managers";
  ref: string;
  status: "open" | "in_progress" | "waiting" | "resolved" | "closed";
  sent_at: string;
  /** Someone has replied since the person last wrote. */
  replied: boolean;
  /** Only when one conversation is opened. */
  messages?: HandoverMessage[];
}

/**
 * What "Talk to a person" says when nobody can take questions right now: help_handover_route answered
 * {to: null, reason: "no_operators"} (this login may ask, but ProtectorCare has no support team set up), or
 * help_handover refused with no_support_contacts because that changed between the two calls. Not the login's
 * fault, and nothing says when it will change, so it promises no "try again later" (O2).
 */
export const HANDOVER_NO_OPERATORS = "Nobody is available to take questions right now.";

const REASONS: Record<string, string> = {
  already_with_a_person: "This conversation is already with a person — reply below instead.",
  no_support_contacts: HANDOVER_NO_OPERATORS,
  too_many_requests: "You've sent a lot of questions today. Reply on one you already sent instead.",
  ticket_closed: "That request is closed. Ask a new question to start again.",
  auditor_read_only: "Read-only access can't contact support.",
  message_required: "Type a message first.",
  message_too_long: "That message is too long — keep it under 2,000 characters.",
  // Retrying can't fix these, so none of them says "try again" (W6).
  description_too_long: "That's too long to send in one request — shorten your message and send it again.",
  nothing_to_send: "There's no question in this conversation to send yet — ask it first.",
  not_found: "This conversation isn't yours or no longer exists. Start a new question instead.",
  // The server works out who is asking from the login (help_conversation_start / help_handover).
  persona_required: "This login isn't set up to ask for help here yet — it has no organisation, worker record or provider account. Ask whoever invited you to finish setting it up.",
};

/**
 * What "Talk to a person" says when help_handover_route answers {to: null, reason: "no_route"}: the server has
 * nobody this login can ask — the login has no organisation, worker record, provider account or firm it may
 * ask for (a rejected or exited firm among them). Retrying can't fix that, so it never says "try again later"
 * (N2). Also said for a {to: null} with no reason (a server older than round 4) or a reason this file doesn't
 * know.
 */
export const HANDOVER_NOBODY = "This login can't ask for help here.";

/** The words for a {to: null} route: nobody on the platform to ask (O2), or this login can't ask here. */
export function handoverNobodyText(route: Pick<HandoverRoute, "reason">): string {
  return route.reason === "no_operators" ? HANDOVER_NO_OPERATORS : HANDOVER_NOBODY;
}

/** The words for a refusal code the hand-over RPCs raise, or null for one this file doesn't know. */
export function handoverRefusal(code: string): string | null {
  return Object.prototype.hasOwnProperty.call(REASONS, code) ? REASONS[code] : null;
}

function fail(what: string, error: { message: string } | null): Error {
  const code = error?.message.split(":")[0].trim() ?? "";
  return new Error(REASONS[code] ?? `Couldn't ${what}. Try again in a minute.`);
}

/** Who this goes to, in words: "your organisation's Helpdesk", "the ProtectorCare support team"… */
export function handoverAudience(h: { to: HandoverTo | null; desk?: string }): string {
  if (h.to === "organisation") return h.desk === "helpdesk" ? "your organisation's Helpdesk" : "your organisation's admins and managers";
  if (h.to === "protectorcare") return "the ProtectorCare support team";
  return "nobody";
}

export async function handoverRoute(): Promise<HandoverRoute> {
  const { data, error } = await dbRpc<HandoverRoute>("help_handover_route", {});
  if (error || !data) throw fail("check who can answer", error);
  return data;
}

export async function handOver(conversationId: string, message: string): Promise<{ to: HandoverTo; desk?: "helpdesk" | "managers"; ref: string }> {
  const { data, error } = await dbRpc<{ to: HandoverTo; desk?: "helpdesk" | "managers"; ref: string }>("help_handover", {
    _conversation_id: conversationId,
    _message: message.trim() || null,
  });
  if (error || !data) throw fail("send your question", error);
  return data;
}

export async function replyToPerson(conversationId: string, body: string): Promise<void> {
  const { error } = await dbRpc("help_handover_reply", { _conversation_id: conversationId, _body: body });
  if (error) throw fail("send your reply", error);
}
