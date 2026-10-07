// Which AI the help assistant's "AI answers" use — shown in Settings so nobody has to guess.
//
// Mirrors supabase/functions/_shared/help-guide-ai.ts (HELP_AI_MODEL) and the provider routing in
// _shared/tenant-ai.ts → _shared/ai.ts. src/test/help-ai-model.test.ts keeps the two in step.
//   * No AI connection of the organisation's own → ProtectorCare's AI runs Claude Haiku 4.5.
//   * The organisation connected its own AI (Settings → AI connection) → that provider and account;
//     its configured model, or the provider's default when none is set.
// Either way the model only sees the guide index and the redacted question, and only picks guide ids.

export const HELP_AI_DEFAULT_MODEL = "claude-haiku-4-5-20251001";
export const HELP_AI_DEFAULT_MODEL_LABEL = "Claude Haiku 4.5";

/** The non-secret part of ai_connection_status(). */
export type AiConnectionStatus = { connected: boolean; provider?: string | null; model?: string | null } | null | undefined;

const PROVIDER_LABELS: Record<string, string> = {
  anthropic: "Anthropic (Claude)",
  openai: "OpenAI (ChatGPT)",
  mcp_endpoint: "MCP endpoint",
  ollama: "Ollama (self-hosted)",
};

export type HelpAssistantAi = {
  source: "organisation" | "platform";
  provider: string;
  model: string;
};

export function describeHelpAssistantAi(status: AiConnectionStatus): HelpAssistantAi {
  if (status?.connected && status.provider) {
    const p = status.provider;
    const configured = (status.model ?? "").trim();
    const model = configured
      || (p === "anthropic" ? `${HELP_AI_DEFAULT_MODEL_LABEL} (${HELP_AI_DEFAULT_MODEL})`
        : p === "openai" ? "gpt-4o (OpenAI default)"
        : "your endpoint's default model");
    return { source: "organisation", provider: PROVIDER_LABELS[p] ?? p, model };
  }
  return {
    source: "platform",
    provider: "ProtectorCare AI (Anthropic)",
    model: `${HELP_AI_DEFAULT_MODEL_LABEL} (${HELP_AI_DEFAULT_MODEL})`,
  };
}
