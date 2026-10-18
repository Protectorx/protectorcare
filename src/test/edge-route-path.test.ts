import { describe, it, expect } from "vitest";
import { routeOf } from "../../supabase/functions/_shared/route-path";

describe("routeOf (grouped edge functions: /functions/v1/<group>/<route>)", () => {
  it("returns the segment after the group, with or without the /functions/v1 prefix", () => {
    expect(routeOf("/billing/invoices", "billing")).toBe("invoices");
    expect(routeOf("/functions/v1/billing/invoices", "billing")).toBe("invoices");
    expect(routeOf("https://ref.supabase.co/functions/v1/billing/invoices", "billing")).toBe("invoices");
    expect(routeOf("http://localhost:54321/billing/portal", "billing")).toBe("portal");
    expect(routeOf("/accounting/disconnect", "accounting")).toBe("disconnect");
  });

  it("ignores query strings, fragments, trailing slashes and extra segments", () => {
    expect(routeOf("/functions/v1/billing/grace-sms?x=1", "billing")).toBe("grace-sms");
    expect(routeOf("https://ref.supabase.co/functions/v1/billing/sync-seats?a=1&b=2#frag", "billing")).toBe("sync-seats");
    expect(routeOf("/billing/change-plan/", "billing")).toBe("change-plan");
    expect(routeOf("/billing//resync//", "billing")).toBe("resync");
    expect(routeOf("/billing/invoices/extra", "billing")).toBe("invoices");
  });

  it("is null when there is no route after the group", () => {
    expect(routeOf("/billing", "billing")).toBeNull();
    expect(routeOf("/billing/", "billing")).toBeNull();
    expect(routeOf("/functions/v1/billing?route=portal", "billing")).toBeNull();
    expect(routeOf("/", "billing")).toBeNull();
    expect(routeOf("", "billing")).toBeNull();
  });

  it("only matches its own group, by whole segment, first occurrence", () => {
    expect(routeOf("/accounting/sync", "billing")).toBeNull();
    expect(routeOf("/billing/portal", "accounting")).toBeNull();
    expect(routeOf("/billing-invoices", "billing")).toBeNull();
    expect(routeOf("/functions/v1/stripe-portal", "billing")).toBeNull();
    expect(routeOf("/xbilling/portal", "billing")).toBeNull();
    expect(routeOf("/billing/billing/portal", "billing")).toBe("billing");
    expect(routeOf("/accounting/billing/portal", "accounting")).toBe("billing");
  });

  it("keeps usign and usign-public apart (one group name is a prefix of the other)", () => {
    expect(routeOf("/functions/v1/usign/provision-key", "usign")).toBe("provision-key");
    expect(routeOf("https://ref.supabase.co/functions/v1/usign/seal", "usign")).toBe("seal");
    expect(routeOf("/usign/send", "usign")).toBe("send");
    expect(routeOf("/usign/verify", "usign")).toBe("verify");
    expect(routeOf("/functions/v1/usign-public/session", "usign-public")).toBe("session");
    expect(routeOf("https://ref.supabase.co/functions/v1/usign-public/sign", "usign-public")).toBe("sign");
    expect(routeOf("/usign-public/decline", "usign-public")).toBe("decline");

    for (const route of ["session", "sign", "decline", "seal"]) {
      expect(routeOf(`/functions/v1/usign-public/${route}`, "usign"), route).toBeNull();
      expect(routeOf(`https://ref.supabase.co/functions/v1/usign-public/${route}`, "usign"), route).toBeNull();
    }
    for (const route of ["provision-key", "send", "seal", "verify", "sign"]) {
      expect(routeOf(`/functions/v1/usign/${route}`, "usign-public"), route).toBeNull();
      expect(routeOf(`https://ref.supabase.co/functions/v1/usign/${route}`, "usign-public"), route).toBeNull();
    }
    // The old standalone slugs belong to neither group.
    expect(routeOf("/functions/v1/usign-seal", "usign")).toBeNull();
    expect(routeOf("/functions/v1/usign-sign", "usign-public")).toBeNull();
    expect(routeOf("/functions/v1/usign-public", "usign")).toBeNull();
    expect(routeOf("/functions/v1/usign", "usign-public")).toBeNull();
  });

  it("returns prototype-shaped names verbatim (router.ts resolves them with Object.hasOwn)", () => {
    expect(routeOf("/billing/constructor", "billing")).toBe("constructor");
    expect(routeOf("/billing/__proto__", "billing")).toBeNull();
    expect(routeOf("/billing/hasOwnProperty", "billing")).toBeNull();
  });

  it("rejects uppercase, encoded and malformed route segments", () => {
    for (const url of [
      "/billing/Invoices",
      "/billing/INVOICES",
      "/billing/-portal",
      "/billing/portal_v2",
      "/billing/invoices.ts",
      "/billing/%20portal",
      "/billing/portal%00",
      "/billing/a%2Fb",
      "/billing/%2E%2E%2Fadmin",
      "/billing/%E0%A4%A",
      "/billing/%ZZ",
      "/billing/%C3%A9",
      "/billing/inv%C3%B6ices",
    ]) expect(routeOf(url, "billing"), url).toBeNull();
  });

  it("decodes percent-escapes before validating", () => {
    expect(routeOf("/billing/grace%2Dsms", "billing")).toBe("grace-sms");
    expect(routeOf("/billing/%70ortal", "billing")).toBe("portal");
  });
});
