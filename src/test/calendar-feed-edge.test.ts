// P11: the calendar-feed edge function's pure parts (supabase/functions/calendar-feed/feed.ts).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { feedAnswer, feedNetwork, feedToken, networkBucket } from "../../supabase/functions/calendar-feed/feed";

const TOKEN = "pcf_" + "a".repeat(43);

describe("the calendar-feed edge function", () => {
  it("takes the token from exactly one segment after calendar-feed", () => {
    expect(feedToken(`/calendar-feed/${TOKEN}.ics`)).toBe(TOKEN);
    expect(feedToken(`/functions/v1/calendar-feed/${TOKEN}`)).toBe(TOKEN);
    expect(feedToken("/calendar-feed")).toBeNull();
    expect(feedToken("/calendar-feed/")).toBeNull();
    expect(feedToken(`/calendar-feed/x/${TOKEN}.ics`)).toBeNull();
    expect(feedToken("/calendar-feed/.ics")).toBeNull();
  });

  it("counts an IPv6 caller by its /64 and an IPv4 caller by address", () => {
    expect(networkBucket("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(networkBucket("2001:0db8:0001:0002:ffff:eeee:dddd:cccc")).toBe("2001:db8:1:2::/64");
    expect(networkBucket("2001:db8::")).toBe("2001:db8:0:0::/64");
    expect(networkBucket("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(networkBucket("203.0.113.9")).toBe("203.0.113.9");
    expect(networkBucket("not:an:address")).toBe("unknown");
    expect(networkBucket("")).toBe("unknown");
  });

  it("answers the same 404 for anything but a served feed, and never lets a cache keep an error", () => {
    const missing = feedAnswer({ status: "not_found" }, false, "GET");
    expect(missing).toEqual(feedAnswer(null, false, "GET"));
    expect(missing.status).toBe(404);
    expect(missing.headers["cache-control"]).toBe("no-store");
    const limited = feedAnswer({ status: "rate_limited" }, false, "GET");
    expect([limited.status, limited.headers["cache-control"], limited.headers["retry-after"]]).toEqual([429, "no-store", "3600"]);
    const failed = feedAnswer(null, true, "GET");
    expect([failed.status, failed.headers["cache-control"]]).toEqual([503, "no-store"]);
    expect(feedAnswer({ status: "ok" }, false, "GET").status).toBe(503); // no body is a failure, not an empty calendar
  });

  it("serves the calendar privately, and HEAD without a body", () => {
    const ok = feedAnswer({ status: "ok", body: "BEGIN:VCALENDAR\r\n" }, false, "GET");
    expect(ok.status).toBe(200);
    expect(ok.headers["content-type"]).toBe("text/calendar; charset=utf-8");
    expect(ok.headers["cache-control"]).toBe("private, max-age=300");
    expect(ok.body).toBe("BEGIN:VCALENDAR\r\n");
    expect(feedAnswer({ status: "ok", body: "x" }, false, "HEAD").body).toBeNull();
  });
});

describe("whose address counts for the miss limit (P11B)", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  it("is the platform's address unless the request proves it came through the app's proxy", () => {
    const spoofed = h({ "x-forwarded-for": "198.51.100.7" });
    expect(feedNetwork(spoofed, "203.0.113.1", undefined)).toBe("203.0.113.1");
    expect(feedNetwork(h({ "x-forwarded-for": "198.51.100.7", "x-calendar-proxy-secret": "anything" }), "203.0.113.1", undefined)).toBe("203.0.113.1");
    expect(feedNetwork(h({ "x-forwarded-for": "198.51.100.7", "x-calendar-proxy-secret": "wrong-one" }), "203.0.113.1", "right-one")).toBe("203.0.113.1");
    expect(feedNetwork(spoofed, "203.0.113.1", "right-one")).toBe("203.0.113.1");
    // a prefix of the secret, or more than it, is not the secret
    for (const given of ["right", "right-on", "right-one-and-more", ""]) {
      expect(feedNetwork(h({ "x-forwarded-for": "198.51.100.7", "x-calendar-proxy-secret": given }), "203.0.113.1", "right-one")).toBe("203.0.113.1");
    }
  });

  it("is the forwarded caller, by /64 for IPv6, when the proxy secret matches", () => {
    expect(feedNetwork(h({ "x-forwarded-for": "198.51.100.7, 76.76.21.21", "x-calendar-proxy-secret": "right-one" }), "76.76.21.21", "right-one"))
      .toBe("198.51.100.7");
    expect(feedNetwork(h({ "x-forwarded-for": "2001:db8:5:6:1::9", "x-calendar-proxy-secret": "right-one" }), "76.76.21.21", "right-one"))
      .toBe("2001:db8:5:6::/64");
    expect(feedNetwork(h({ "x-calendar-proxy-secret": "right-one" }), "76.76.21.21", "right-one")).toBe("76.76.21.21");
  });
});

describe("the app's rewrite to the feed function (P11B)", () => {
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as {
    rewrites: { source: string; destination: string }[];
    redirects: { source: string }[];
    headers: { source: string; headers: { key: string; value: string }[] }[];
  };
  const i = vercel.rewrites.findIndex((r) => r.source.startsWith("/calendar/:token("));
  it("proxies /calendar/<token> to this app's own Supabase project's calendar-feed function, before the catch-all", () => {
    const catchAll = vercel.rewrites.findIndex((r) => r.source === "/(.*)");
    expect(i).toBeGreaterThanOrEqual(0);
    expect(i).toBeLessThan(catchAll);
    const project = /^project_id\s*=\s*"([a-z0-9]+)"/m.exec(readFileSync("supabase/config.toml", "utf8"))?.[1];
    expect(project).toBeTruthy();
    expect(vercel.rewrites[i].destination).toBe(`https://${project}.supabase.co/functions/v1/calendar-feed/:token`);
  });

  it("proxies only the token's own shape, so no other path reaches the project through the app's origin", () => {
    const pattern = /^\/calendar\/:token\((.*)\)$/.exec(vercel.rewrites[i].source)?.[1] ?? "";
    const matches = (segment: string) => new RegExp(`^(?:${pattern})$`).test(segment);
    expect(matches(TOKEN)).toBe(true);
    expect(matches(`${TOKEN}.ics`)).toBe(true);
    for (const bad of ["x", "..%2F..%2Fstorage%2Fv1%2Fobject", `${TOKEN}.icsx`, `${TOKEN}A`, "PCF_" + "a".repeat(43), `${TOKEN}%2F..`]) {
      expect(matches(bad)).toBe(false);
    }
  });

  it("is not redirected first, and not cached by the proxy", () => {
    // a redirect captures /calendar/<token> if its source is /calendar... or opens with a parameter or a pattern
    expect(vercel.redirects.filter((r) => r.source.startsWith("/calendar") || /^\/[:(]/.test(r.source))).toEqual([]);
    const h = vercel.headers.find((x) => x.source === "/calendar/(.*)");
    expect(h?.headers).toContainEqual({ key: "x-vercel-enable-rewrite-caching", value: "0" });
  });
});

describe("the installed app leaves feed links alone (P11B)", () => {
  it("keeps /calendar/ out of the service worker's navigation fallback", () => {
    const config = readFileSync("vite.config.ts", "utf8");
    const deny = /navigateFallbackDenylist:\s*\[([^\]]*)\]/.exec(config)?.[1] ?? "";
    expect(deny).toContain("/^\\/calendar\\//");
  });
});
