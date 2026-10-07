// Audit batch 4 ("honest UI"): errors are never shown as empty states, email status is never
// claimed as "sent" before delivery, demo fixtures never replace real data, plan copy comes from
// the real plan source, and dead pages are gone.
import { describe, it, expect, vi } from "vitest";
import { queryErrorMessage, shouldToastQueryError, queryErrorToast } from "@/lib/query-errors";
import { isDemoParams } from "@/lib/demo-data";
import { parseStorageValue, toStorageRef, STORAGE_REF_PREFIX } from "@/lib/storage-refs";
import { entryPrice, entryPriceLabel, planDisplay } from "@/lib/plan-display";
import { classifySendReply, commStatusLabel } from "@/lib/communication-service";
import { liveOverride, type IntegrationHealth } from "@/lib/integration-health";
import { isNoProfileRow, startsNewSession, withRetry } from "@/lib/auth-bootstrap";
import { edgeFunctionBody } from "@/lib/edge-function-error";
import { MODULE_REGISTRY } from "@/lib/modules";
import { TIER_CONFIGS } from "@/lib/module-tiers";
import type { SubscriptionPlanRow } from "@/lib/plan-schemas";

describe("query errors", () => {
  it("phrases network, permission and expiry failures for people", () => {
    expect(queryErrorMessage(new TypeError("Failed to fetch"))).toMatch(/could not be reached/);
    expect(queryErrorMessage({ code: "42501", message: "permission denied for column atsi_status" })).toMatch(/don't have access/);
    expect(queryErrorMessage({ message: "JWT expired" })).toMatch(/session has expired/);
    expect(queryErrorMessage({ message: "column clients.foo does not exist" })).toBe("column clients.foo does not exist");
    expect(queryErrorMessage(null)).toBe("Unknown error");
  });
  it("toasts every failed query unless the screen shows the error inline", () => {
    expect(shouldToastQueryError({ meta: undefined })).toBe(true);
    expect(shouldToastQueryError({ meta: { what: "invoices" } })).toBe(true);
    expect(shouldToastQueryError({ meta: { errorInline: true } })).toBe(false);
  });
  it("dedupes the toast per query and says the page may be incomplete", () => {
    const t = queryErrorToast(new Error("boom"), { meta: { what: "invoices" }, queryHash: '["invoices"]' });
    expect(t.id).toBe('query-error:["invoices"]');
    expect(t.title).toBe("Couldn't load invoices");
    expect(t.description).toMatch(/boom/);
    expect(t.description).toMatch(/incomplete/);
  });
});

describe("demo fixtures", () => {
  it("never replace real data in a production build", () => {
    expect(isDemoParams("?demo=true", true)).toBe(false);
    expect(isDemoParams("?dev_bypass=true", true)).toBe(false);
  });
  it("ignore ?demo=true everywhere — only the local dev_bypass preview shows fixtures", () => {
    expect(isDemoParams("?demo=true", false)).toBe(false);
    expect(isDemoParams("?dev_bypass=true", false)).toBe(true);
    expect(isDemoParams("", false)).toBe(false);
  });
});

describe("private-bucket image references", () => {
  it("stores a bucket/path reference, not a public URL", () => {
    expect(toStorageRef("avatars", "u1/avatar.png")).toBe(`${STORAGE_REF_PREFIX}avatars/u1/avatar.png`);
    expect(parseStorageValue(toStorageRef("files", "t1/branding/logo.png"))).toEqual({ kind: "ref", bucket: "files", path: "t1/branding/logo.png" });
  });
  it("re-signs legacy public and signed URLs for the private buckets", () => {
    expect(parseStorageValue("https://x.supabase.co/storage/v1/object/public/avatars/u1/avatar.png?t=1")).toEqual({ kind: "ref", bucket: "avatars", path: "u1/avatar.png" });
    expect(parseStorageValue("https://x.supabase.co/storage/v1/object/sign/files/t1/branding/logo%201.png?token=abc")).toEqual({ kind: "ref", bucket: "files", path: "t1/branding/logo 1.png" });
  });
  it("uses external URLs as-is and treats blanks as nothing to show", () => {
    expect(parseStorageValue("https://cdn.example.com/logo.png")).toEqual({ kind: "external", url: "https://cdn.example.com/logo.png" });
    expect(parseStorageValue("")).toEqual({ kind: "empty" });
    expect(parseStorageValue(null)).toEqual({ kind: "empty" });
    expect(parseStorageValue("storage://avatars/")).toEqual({ kind: "empty" });
  });
});

const plan = (p: Partial<SubscriptionPlanRow>): SubscriptionPlanRow => ({
  id: p.code ?? "x", code: "starter", display_name: "Starter", monthly_price_cents: 700, annual_price_cents: null,
  max_capabilities: 2, max_active_clients_per_capability: null, billing_unit: "worker", min_seats: 5,
  features: [], is_public: true, display_order: 1, ...p,
});

describe("plan copy comes from the plan table", () => {
  const plans = [
    plan({ code: "starter", display_name: "Starter", monthly_price_cents: 700, features: ["Unlimited active clients"] }),
    plan({ code: "professional", display_name: "Growth", monthly_price_cents: 1200, display_order: 2 }),
    plan({ code: "business", display_name: "Business", monthly_price_cents: 1800, features: ["Projects"], display_order: 3 }),
    plan({ code: "enterprise", display_name: "Enterprise", monthly_price_cents: null, display_order: 4 }),
    plan({ code: "multi_segment", display_name: "Multi-Segment", monthly_price_cents: 99900, billing_unit: "tenant", min_seats: 1, is_public: false }),
  ];
  it("derives the landing 'from' price (per worker, minimum seats) instead of a hard-coded $149", () => {
    expect(entryPrice(plans)).toMatchObject({ perUnit: "A$7", minSeats: 5, minMonthly: "A$35", planName: "Starter" });
    expect(entryPriceLabel(plans)).toBe("From A$35/mo (A$7 per worker, min 5)");
    expect(entryPriceLabel([])).toBeNull();
    expect(entryPriceLabel(undefined)).toBeNull();
  });
  it("shows a Business tenant the Business plan, not the free tier", () => {
    expect(planDisplay("business", plans)).toEqual({ name: "Business", features: ["Projects"], known: true });
    expect(planDisplay("professional", plans).name).toBe("Growth");
    expect(planDisplay("free", plans).name).toBe("Free");
    expect(planDisplay("mystery", plans)).toEqual({ name: "Mystery", features: [], known: false });
  });
  it("does not advertise coming-soon placeholder modules as included", () => {
    const placeholders = MODULE_REGISTRY.filter((m) => m.status === "coming_soon").map((m) => m.name.toLowerCase());
    const allFeatures = Object.values(TIER_CONFIGS).flatMap((t) => t.features).join(" | ").toLowerCase();
    for (const p of placeholders) expect(allFeatures).not.toContain(p);
  });
  it("Helpdesk, Team Chat and Knowledge Base are real modules now, not placeholders", () => {
    for (const id of ["helpdesk", "discuss", "knowledge"]) {
      expect(MODULE_REGISTRY.find((m) => m.id === id)?.status).toBe("installed");
    }
  });
});

describe("email send outcome is never 'sent' until the provider has it", () => {
  it("queued is queued; unconfigured delivery says so; errors fail", () => {
    expect(classifySendReply({ success: true, queued: true, delivery_configured: true }, null).outcome).toBe("queued");
    const nc = classifySendReply({ success: true, queued: true, delivery_configured: false }, null);
    expect(nc.outcome).toBe("not_configured");
    expect(nc.message).toMatch(/not delivered/);
    expect(classifySendReply({ success: true, replayed: true, already_sent: true } as never, null).outcome).toBe("already_sent");
    expect(classifySendReply({ success: false, reason: "email_suppressed" }, null).outcome).toBe("failed");
    expect(classifySendReply(null, "Template 'x' not found").outcome).toBe("failed");
    expect(classifySendReply(null, null).outcome).toBe("failed");
    expect(classifySendReply({ error: "Not authorised to send this template" }, null)).toEqual({ outcome: "failed", message: "Not authorised to send this template" });
  });
  it("labels timeline rows truthfully", () => {
    expect(commStatusLabel({ status: "queued", metadata: {} }).label).toBe("queued");
    expect(commStatusLabel({ status: "queued", metadata: { delivery_configured: false } }).label).toBe("queued — not delivered");
    expect(commStatusLabel({ status: "failed", metadata: { error: "No template" } })).toEqual({ label: "not sent", detail: "No template" });
    expect(commStatusLabel({ status: "delivered" }).label).toBe("delivered");
  });
});

describe("integration status reflects live configuration", () => {
  const h: IntegrationHealth = {
    checked_at: "2026-09-29T00:00:00Z",
    email: { configured: false, stuck_pending: 2, sent_last_7_days: 0, backlog_error: null },
    sms: { configured: true },
    stripe: { configured: true, webhook_configured: true, plans_without_price: ["Starter", "Growth"] },
    bank_feeds: { configured: false },
    accounting: { xero: true, quickbooks: false, myob: false },
  };
  it("shows down integrations as down", () => {
    const email = liveOverride("email", h)!;
    expect(email.down).toBe(true);
    expect(email.detail).toMatch(/2 emails are waiting/);
    expect(liveOverride("bank_feeds", h)!.down).toBe(true);
    const stripe = liveOverride("stripe", h)!;
    expect(stripe.down).toBe(true);
    expect(stripe.detail).toMatch(/Starter, Growth/);
  });
  it("shows configured ones as configured and leaves unknown keys alone", () => {
    expect(liveOverride("sms", h)!.down).toBe(false);
    expect(liveOverride("accounting", h)!.detail).toMatch(/Xero/);
    expect(liveOverride("proda", h)).toBeNull();
    expect(liveOverride("email", null)).toBeNull();
  });
});

describe("auth bootstrap", () => {
  it("only a missing profile row means 'no workspace yet'", () => {
    expect(isNoProfileRow({ code: "PGRST116" })).toBe(true);
    expect(isNoProfileRow({ status: 406 })).toBe(true);
    expect(isNoProfileRow({ code: "08006", message: "connection failure" })).toBe(false);
    expect(isNoProfileRow({ message: "Failed to fetch" })).toBe(false);
    expect(isNoProfileRow(null)).toBe(false);
  });
  it("shows the loader for a new sign-in but not for token refreshes of the loaded user", () => {
    expect(startsNewSession("SIGNED_IN", "u1", null)).toBe(true);
    expect(startsNewSession("INITIAL_SESSION", "u1", null)).toBe(true);
    expect(startsNewSession("SIGNED_IN", "u1", "u1")).toBe(false);
    expect(startsNewSession("TOKEN_REFRESHED", "u2", "u1")).toBe(false);
    expect(startsNewSession("SIGNED_IN", "u2", "u1")).toBe(true);
    expect(startsNewSession("SIGNED_OUT", null, "u1")).toBe(false);
  });
  it("retries transient failures, then reports the last error", async () => {
    let n = 0;
    await expect(withRetry(async () => { n++; if (n < 3) throw new Error("blip"); return "ok"; }, 3, 1)).resolves.toBe("ok");
    const always = vi.fn(async () => { throw new Error("down"); });
    await expect(withRetry(always, 2, 1)).rejects.toThrow("down");
    expect(always).toHaveBeenCalledTimes(2);
  });
});

describe("edge function bodies", () => {
  it("reads the PRODA 412 body behind the generic supabase-js error", async () => {
    const body = { ok: false, error: "vendor_registration_required", message: "PRODA live submission requires Services Australia vendor registration." };
    const err = { message: "Edge Function returned a non-2xx status code", context: new Response(JSON.stringify(body), { status: 412 }) };
    await expect(edgeFunctionBody(err, null)).resolves.toEqual(body);
    await expect(edgeFunctionBody(null, { ok: true })).resolves.toEqual({ ok: true });
    await expect(edgeFunctionBody(null, null)).resolves.toBeNull();
  });
});

describe("dead pages are gone", () => {
  it("has no API Keys module and routes the webhook module to the working console", () => {
    expect(MODULE_REGISTRY.find((m) => m.id === "api-keys")).toBeUndefined();
    const wh = MODULE_REGISTRY.find((m) => m.id === "webhooks");
    expect(wh?.route).toBe("/api-integrations");
  });
});
