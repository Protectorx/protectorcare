// P11: the calendar-feed edge function's pure parts (supabase/functions/calendar-feed/feed.ts).
import { describe, it, expect } from "vitest";
import { feedAnswer, feedToken, networkBucket } from "../../supabase/functions/calendar-feed/feed";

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
