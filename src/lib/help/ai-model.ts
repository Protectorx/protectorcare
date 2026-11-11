// Which AI the help assistant runs on — shown in Settings so nobody has to guess.
//
// The browser no longer works this out for itself (it used to assume "ProtectorCare AI (Anthropic), Claude
// Haiku 4.5" whenever the organisation had no connection, which was wrong with only an Ollama key and with
// no key at all). It asks ai-assistant's help_status mode, which decides with the same functions the real
// help calls use (supabase/functions/ai-assistant/help.ts) and returns nothing secret:
//   configured                 a call could run right now
//   provider                   "anthropic" | "ollama" (ProtectorCare's AI) | "tenant" (the organisation's own
//                              connection) | null (nothing to run on)
//   model                      the model id the calls send
//   written_answers_available  the server would write answers for this person (the browser still needs a
//                              captured screen library to offer them)
//   guide_picker_available     the AI guide picker would run (AI Assistant module on, allowance left)
//   reason                     why something is off: ai_not_configured, tenant_ai_unavailable, ai_module_off,
//                              usage_limit, forbidden — or null
// A failed check is an error state on the page, never a fallback guess.

import { supabase } from "@/integrations/supabase/client";
import { SCREEN_LIBRARY } from "./screens";
import { HELP_AI_CLIENT_TIMEOUT_MS, readHelpAiFailure, type HelpAiFailure } from "./ai-errors";

export type HelpStatus = {
  configured: boolean;
  provider: "anthropic" | "ollama" | "tenant" | null;
  model: string | null;
  written_answers_available: boolean;
  guide_picker_available: boolean;
  reason: string | null;
};

/** Staff roles help_status answers for (the server refuses anyone else with `forbidden`). */
export const HELP_STATUS_ROLES = ["platform_admin", "company_admin", "manager", "employee", "viewer", "auditor"];

export function isHelpStatus(v: unknown): v is HelpStatus {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  return typeof s.configured === "boolean"
    && (s.provider === null || s.provider === "anthropic" || s.provider === "ollama" || s.provider === "tenant")
    && (s.model === null || typeof s.model === "string")
    && typeof s.written_answers_available === "boolean"
    && typeof s.guide_picker_available === "boolean"
    && (s.reason === null || typeof s.reason === "string");
}

/** A help_status call that failed — carries the contract code so the page can say why. */
export class HelpStatusError extends Error {
  constructor(readonly failure: HelpAiFailure | { code: "bad_shape" }) {
    super(HELP_STATUS_FAILURE[failure.code] ?? HELP_STATUS_FAILURE.unknown);
    this.name = "HelpStatusError";
  }
}

const HELP_STATUS_FAILURE: Record<string, string> = {
  ai_provider_error: "the check couldn't run just now",
  offline: "ProtectorCare couldn't be reached — check your internet connection",
  ai_timeout: "the check took too long",
  session_expired: "your session has expired — sign in again",
  forbidden: "this account can't see the help assistant's settings",
  bad_shape: "the answer came back in a form this page doesn't recognise",
  unknown: "something went wrong",
};

export async function fetchHelpStatus(): Promise<HelpStatus> {
  const { data, error } = await supabase.functions.invoke("ai-assistant", {
    body: { mode: "help_status" },
    timeout: HELP_AI_CLIENT_TIMEOUT_MS,
  });
  if (error) throw new HelpStatusError(await readHelpAiFailure(error));
  if (!isHelpStatus(data)) throw new HelpStatusError({ code: "bad_shape" });
  return data;
}

/** Readable names for model ids help_status can return (src/test/help-ai-model.test.ts pins HELP_AI_MODEL's). */
export const HELP_MODEL_LABELS: Record<string, string> = { "claude-haiku-4-5-20251001": "Claude Haiku 4.5" };

/** "Claude Haiku 4.5 (claude-haiku-4-5-20251001)", or the id as the server sent it. */
export function helpModelLabel(model: string | null): string {
  if (!model) return "—";
  return HELP_MODEL_LABELS[model] ? `${HELP_MODEL_LABELS[model]} (${model})` : model;
}

const PROVIDER_LABELS: Record<NonNullable<HelpStatus["provider"]>, string> = {
  anthropic: "ProtectorCare AI (Anthropic)",
  ollama: "ProtectorCare AI (Ollama)",
  tenant: "Your organisation's own AI connection",
};

const OFF_BECAUSE: Record<string, string> = {
  ai_not_configured: "AI isn't set up on ProtectorCare yet",
  tenant_ai_unavailable: "your organisation's own AI connection can't be used right now (an admin can check it under AI connection)",
  ai_module_off: "the AI Assistant module is off for your organisation",
  usage_limit: "your organisation's monthly AI allowance is used up",
  forbidden: "read-only access doesn't use AI answers",
};

export type HelpStatusView = {
  /** Any AI answering that would actually happen for this person today. */
  anyOn: boolean;
  ai: string;
  model: string;
  written: { on: boolean; text: string };
  picker: { on: boolean; text: string };
};

/**
 * help_status in words for Settings. `screensCaptured` is the browser's half of written answers: they are
 * only offered from a captured screen library (src/lib/help/screens.json).
 */
export function describeHelpStatus(s: HelpStatus, screensCaptured = SCREEN_LIBRARY.screens.length > 0): HelpStatusView {
  const because = (fallback: string) => (s.reason && OFF_BECAUSE[s.reason] ? `Off — ${OFF_BECAUSE[s.reason]}.` : fallback);
  const writtenOn = s.written_answers_available && screensCaptured;
  const written = writtenOn
    ? { on: true, text: "On — when no guide matches, AI picks the buttons and fields to use from screenshots of this app, and the app writes the steps." }
    : s.written_answers_available
      ? { on: false, text: "Not offered — written answers haven't been set up for your pages." }
      : { on: false, text: because("Off.") };
  const picker = s.guide_picker_available
    ? { on: true, text: "On — when your words match no guide, AI picks the closest guides." }
    : { on: false, text: because("Off.") };
  // An organisation connection is "not working" when its key can't be read (configured false) and when its
  // last call failed (help_status keeps configured true but gives reason tenant_ai_unavailable).
  const ai = s.provider === null
    ? "None — AI isn't set up"
    : s.provider === "tenant" && (!s.configured || s.reason === "tenant_ai_unavailable")
      ? `${PROVIDER_LABELS.tenant} — not working`
      : PROVIDER_LABELS[s.provider];
  return { anyOn: written.on || picker.on, ai, model: helpModelLabel(s.model), written, picker };
}
