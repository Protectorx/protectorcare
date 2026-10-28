// Which AI the help assistant uses: Settings' description must match what the edge function does.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HELP_AI_DEFAULT_MODEL, describeHelpAssistantAi } from "@/lib/help/ai-model";
import { HELP_AI_MODEL } from "../../supabase/functions/_shared/help-guide-ai";

describe("help assistant AI model", () => {
  it("defaults to Claude Haiku 4.5, and Settings shows the same id the edge function sends", () => {
    expect(HELP_AI_MODEL).toBe("claude-haiku-4-5-20251001");
    expect(HELP_AI_DEFAULT_MODEL).toBe(HELP_AI_MODEL);
  });

  it("no organisation connection → ProtectorCare's AI on Haiku", () => {
    for (const s of [null, undefined, { connected: false }]) {
      const d = describeHelpAssistantAi(s);
      expect(d.source).toBe("platform");
      expect(d.model).toContain("claude-haiku-4-5-20251001");
    }
  });

  it("the organisation's own connection is shown with its configured model, or the provider default", () => {
    expect(describeHelpAssistantAi({ connected: true, provider: "openai", model: "gpt-4.1-mini" }))
      .toEqual({ source: "organisation", provider: "OpenAI (ChatGPT)", model: "gpt-4.1-mini" });
    expect(describeHelpAssistantAi({ connected: true, provider: "anthropic", model: null }).model).toContain("claude-haiku-4-5-20251001");
    expect(describeHelpAssistantAi({ connected: true, provider: "openai", model: "" }).model).toMatch(/gpt-4o/);
    expect(describeHelpAssistantAi({ connected: true, provider: "ollama" }).model).toMatch(/default/);
    // An inactive (disconnected) row is not the organisation's AI.
    expect(describeHelpAssistantAi({ connected: false, provider: "openai", model: "gpt-4o" }).source).toBe("platform");
  });

  it("help_guide goes through chatFor (tenant connection first) and prefers the platform Anthropic key", () => {
    const src = readFileSync(resolve(__dirname, "../../supabase/functions/ai-assistant/index.ts"), "utf8");
    const block = src.slice(src.indexOf('body?.mode === "help_guide"'), src.indexOf("// Input validation & length caps."));
    expect(block).toMatch(/chatFor\(adminClient, tenantId, \{\s*model: HELP_AI_MODEL/);
    expect(block).toContain('platformProvider: platformAnthropic() ? "anthropic" : undefined');
    // Still only the redacted question and the guide index reach the model.
    expect(block).toContain("buildHelpAiMessages(question, catalogue)");
    expect(block).toContain("redactForAi(body.question)");
  });

  it("help_answer goes through chatFor (tenant connection first), refuses auditors, and is validated", () => {
    const src = readFileSync(resolve(__dirname, "../../supabase/functions/ai-assistant/index.ts"), "utf8");
    const start = src.indexOf('body?.mode === "help_answer"');
    // It must run before the organisation / entity gate, or entity members and providers are refused.
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(src.indexOf("tenant-less ENTITY callers"));
    const block = src.slice(start, src.indexOf("tenant-less ENTITY callers"));
    expect(block).toMatch(/chatFor\(adminClient, tenantId \?\? null, \{\s*model: HELP_AI_MODEL/);
    expect(block).toContain('platformProvider: platformAnthropic() ? "anthropic" : undefined');
    expect(block).toContain("auditor_read_only");
    expect(block).toContain('"check_rate_limit_window"');
    expect(block).toContain("buildHelpAnswerMessages(question, screens, sanitiseHelpHistory(body?.history), sanitiseHelpHint(body?.hint))");
    expect(block).toContain("redactHelpQuestion(body.question)");
    expect(block).toContain("validateHelpAnswer(answer, screens)");
  });

  it("a tenant connection still wins over the platform provider preference", () => {
    const src = readFileSync(resolve(__dirname, "../../supabase/functions/_shared/tenant-ai.ts"), "utf8");
    expect(src).toMatch(/const conn = tenantId \? await resolveTenantAi\(svc, tenantId\) : null;\s*if \(!conn\) return await chatCompletions\(body, opts\?\.platformProvider/);
  });
});
