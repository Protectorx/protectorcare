// Which AI the help assistant uses: Settings' description must match what the edge function does.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { helpModelLabel } from "@/lib/help/ai-model";
import { HELP_AI_MODEL } from "../../supabase/functions/_shared/help-guide-ai";

describe("help assistant AI model", () => {
  it("defaults to Claude Haiku 4.5, and Settings names the id help_status reports", () => {
    expect(HELP_AI_MODEL).toBe("claude-haiku-4-5-20251001");
    // Settings no longer works out the provider or model itself: it shows help_status (help.ts), and only
    // turns a known id into words. What it says for each status is pinned in help-status-view.test.ts.
    expect(helpModelLabel(HELP_AI_MODEL)).toBe("Claude Haiku 4.5 (claude-haiku-4-5-20251001)");
    expect(helpModelLabel("gpt-oss:120b")).toBe("gpt-oss:120b");
  });

  it("ai-assistant hands the help modes to help.ts, with the service-role client, before the organisation / entity gate", () => {
    const src = readFileSync(resolve(__dirname, "../../supabase/functions/ai-assistant/index.ts"), "utf8");
    const start = src.indexOf("if (isHelpMode(body?.mode))");
    // It must run before the organisation / entity gate, or entity members and providers are refused.
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(src.indexOf("tenant-less ENTITY callers"));
    expect(src.slice(start, src.indexOf("tenant-less ENTITY callers"))).toContain("handleHelpMode(body.mode, body, { admin: adminClient,");
    expect(src.slice(0, start)).toMatch(/const adminClient = createClient\(\s*Deno\.env\.get\("SUPABASE_URL"\)!,\s*Deno\.env\.get\("SUPABASE_SERVICE_ROLE_KEY"\)!/);
    // What the modes do — chatFor with HELP_AI_MODEL and the platform Anthropic preference, auditors refused,
    // the persona requirement, rate limits, redaction, validation, the error codes — is pinned by behaviour
    // in help-edge-modes.test.ts.
  });

  it("a tenant connection still wins over the platform provider preference", () => {
    const src = readFileSync(resolve(__dirname, "../../supabase/functions/_shared/tenant-ai.ts"), "utf8");
    expect(src).toMatch(/const conn = tenantId \? await resolveTenantAi\(svc, tenantId\) : null;\s*if \(!conn\) return await chatCompletions\(body, opts\?\.platformProvider/);
  });
});
