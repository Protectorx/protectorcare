// Settings tells the truth (W5, AI-3, TC-11): what the "Help assistant AI" card and AI connection say is
// ai-assistant's help_status in words — the provider and model the calls really use (Ollama included), "not
// set up" when nothing can run, and written answers only once screens are captured. A failed or malformed
// check is an error with a reason, never a fallback guess.
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));

import { HelpStatusError, describeHelpStatus, fetchHelpStatus, isHelpStatus, type HelpStatus } from "@/lib/help/ai-model";
import { HELP_AI_CLIENT_TIMEOUT_MS } from "@/lib/help/ai-errors";

const status = (s: Partial<HelpStatus>): HelpStatus => ({
  configured: true, provider: "anthropic", model: "claude-haiku-4-5-20251001",
  written_answers_available: true, guide_picker_available: true, reason: null, ...s,
});

beforeEach(() => invoke.mockReset());

describe("describeHelpStatus", () => {
  it("names the platform provider and model help_status reports — Ollama too, never Anthropic by default", () => {
    const v = describeHelpStatus(status({ provider: "ollama", model: "gpt-oss:120b" }), true);
    expect(v.ai).toBe("ProtectorCare AI (Ollama)");
    expect(v.model).toBe("gpt-oss:120b");
    const a = describeHelpStatus(status({}), true);
    expect(a.ai).toBe("ProtectorCare AI (Anthropic)");
    expect(a.model).toBe("Claude Haiku 4.5 (claude-haiku-4-5-20251001)");
    expect(a.anyOn).toBe(true);
  });

  it("says plainly when no AI is set up, with nothing on", () => {
    const v = describeHelpStatus(status({ configured: false, provider: null, model: null, written_answers_available: false, guide_picker_available: false, reason: "ai_not_configured" }), true);
    expect(v.ai).toBe("None — AI isn't set up");
    expect(v.model).toBe("—");
    expect(v.written).toEqual({ on: false, text: "Off — AI isn't set up on ProtectorCare yet." });
    expect(v.picker.on).toBe(false);
    expect(v.anyOn).toBe(false);
  });

  it("an organisation connection that can't be used is shown as not working, not as ProtectorCare's AI", () => {
    const v = describeHelpStatus(status({ configured: false, provider: "tenant", model: null, written_answers_available: false, guide_picker_available: false, reason: "tenant_ai_unavailable" }), true);
    expect(v.ai).toBe("Your organisation's own AI connection — not working");
    expect(v.written.text).toMatch(/own AI connection can't be used right now/);
    expect(v.anyOn).toBe(false);
  });

  it("an organisation connection whose last call failed is 'not working' too, though still configured (UX-R4)", () => {
    const v = describeHelpStatus(status({
      configured: true, provider: "tenant", model: "claude-haiku-4-5-20251001",
      written_answers_available: false, guide_picker_available: false, reason: "tenant_ai_unavailable",
    }), true);
    expect(v.ai).toBe("Your organisation's own AI connection — not working");
    expect(v.picker).toEqual({ on: false, text: "Off — your organisation's own AI connection can't be used right now (an admin can check it under AI connection)." });
    expect(v.anyOn).toBe(false);
    // A working one is named plainly.
    expect(describeHelpStatus(status({ provider: "tenant" }), true).ai).toBe("Your organisation's own AI connection");
  });

  it("written answers are only 'on' once screens are captured; the guide picker follows the module", () => {
    const uncaptured = describeHelpStatus(status({ guide_picker_available: false, reason: "ai_module_off" }), false);
    // Nothing about screenshots while there are none (decision 1): only that written answers aren't set up.
    expect(uncaptured.written).toEqual({ on: false, text: "Not offered — written answers haven't been set up for your pages." });
    expect(uncaptured.picker).toEqual({ on: false, text: "Off — the AI Assistant module is off for your organisation." });
    expect(uncaptured.anyOn).toBe(false);
    const captured = describeHelpStatus(status({ guide_picker_available: false, reason: "ai_module_off" }), true);
    expect(captured.written.on).toBe(true);
    // The AI only picks the controls; the words are the app's own (RA-5, round 3).
    expect(captured.written.text).toBe("On — when no guide matches, AI picks the buttons and fields to use from screenshots of this app, and the app writes the steps.");
    expect(captured.anyOn).toBe(true);
    expect(describeHelpStatus(status({ guide_picker_available: false, reason: "usage_limit" }), false).picker.text).toMatch(/allowance is used up/);
  });
});

describe("fetchHelpStatus", () => {
  it("asks ai-assistant's help_status, with a timeout, and returns a well-formed status as is", async () => {
    invoke.mockResolvedValue({ data: status({ provider: "ollama", model: "gpt-oss:120b" }), error: null });
    await expect(fetchHelpStatus()).resolves.toMatchObject({ provider: "ollama", model: "gpt-oss:120b" });
    expect(invoke).toHaveBeenCalledWith("ai-assistant", { body: { mode: "help_status" }, timeout: HELP_AI_CLIENT_TIMEOUT_MS });
  });

  it("a failure or a malformed answer is an error with its reason — never a default", async () => {
    invoke.mockResolvedValue({
      data: null,
      error: Object.assign(new Error("x"), { name: "FunctionsHttpError", context: new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }) }),
    });
    const e = await fetchHelpStatus().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HelpStatusError);
    expect((e as HelpStatusError).message).toBe("this account can't see the help assistant's settings");
    invoke.mockResolvedValue({ data: { configured: "yes", provider: "anthropic" }, error: null });
    await expect(fetchHelpStatus()).rejects.toThrow(/doesn't recognise/);
  });

  it("isHelpStatus accepts exactly the contract's shape", () => {
    expect(isHelpStatus(status({}))).toBe(true);
    expect(isHelpStatus(status({ provider: "openai" as HelpStatus["provider"] }))).toBe(false);
    expect(isHelpStatus({ ...status({}), written_answers_available: undefined })).toBe(false);
    expect(isHelpStatus(null)).toBe(false);
  });

  it("isHelpStatus refuses a status with any of the six keys missing or of the wrong type (C-5d)", () => {
    // The nulls each key may legitimately hold are accepted…
    expect(isHelpStatus(status({ provider: null, model: null, reason: null }))).toBe(true);
    expect(isHelpStatus(status({ written_answers_available: false, guide_picker_available: false }))).toBe(true);
    // …but a missing key, or a string where a boolean belongs, is not the contract.
    const wrong: Record<keyof HelpStatus, unknown> = {
      configured: "true", provider: 1, model: 42, written_answers_available: "true", guide_picker_available: "true", reason: false,
    };
    for (const key of Object.keys(wrong) as Array<keyof HelpStatus>) {
      const missing: Record<string, unknown> = { ...status({}) };
      delete missing[key];
      expect(isHelpStatus(missing), `${key} missing`).toBe(false);
      expect(isHelpStatus({ ...status({}), [key]: wrong[key] }), `${key} of the wrong type`).toBe(false);
    }
  });

  it("a status without guide_picker_available is a bad shape, never a picker that is on or off (C-5d)", async () => {
    const { guide_picker_available: _dropped, ...noPicker } = status({});
    invoke.mockResolvedValue({ data: noPicker, error: null });
    const e = await fetchHelpStatus().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HelpStatusError);
    expect((e as HelpStatusError).failure).toEqual({ code: "bad_shape" });
    invoke.mockResolvedValue({ data: { ...status({}), guide_picker_available: "false" }, error: null });
    await expect(fetchHelpStatus()).rejects.toThrow(/doesn't recognise/);
  });
});
