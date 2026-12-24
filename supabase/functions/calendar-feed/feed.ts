// P11: the calendar-feed edge function's pure parts (no Deno imports), so vitest can test them
// (src/test/calendar-feed-edge.test.ts). index.ts is the wrapper.

/** The token from exactly /calendar-feed/<token> or /calendar-feed/<token>.ics (any prefix); null otherwise. */
export function feedToken(pathname: string): string | null {
  const m = /\/calendar-feed\/([^/]+)$/.exec(pathname);
  if (!m) return null;
  const token = m[1].endsWith(".ics") ? m[1].slice(0, -4) : m[1];
  return token || null;
}

/**
 * The caller's network for the miss limit: an IPv4 address as it is, an IPv6 address as its /64 (one home or phone
 * network can use the whole /64, so counting addresses would let it rotate freely).
 */
export function networkBucket(ip: string): string {
  const addr = ip.trim().toLowerCase();
  if (!addr.includes(":")) return addr || "unknown";
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/.test(addr)) return addr.slice(7); // IPv4-mapped
  const [head, tail = ""] = addr.split("::");
  const left = head ? head.split(":") : [];
  const right = addr.includes("::") && tail ? tail.split(":") : [];
  const groups = addr.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return "unknown";
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

export type FeedAnswer = { status: number; headers: Record<string, string>; body: string | null };

const NO_STORE = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" };

/** What calendar_feed_ics said (or its error), as the response the calendar app gets. */
export function feedAnswer(data: unknown, failed: boolean, method: string): FeedAnswer {
  if (failed) {
    return { status: 503, headers: { ...NO_STORE, "retry-after": "300" }, body: "Calendar unavailable, try again later\n" };
  }
  const result = data as { status?: string; body?: unknown } | null;
  if (result?.status === "rate_limited") {
    return { status: 429, headers: { ...NO_STORE, "retry-after": "3600" }, body: "Too many requests\n" };
  }
  if (result?.status === "ok") {
    if (typeof result.body !== "string") {
      return { status: 503, headers: { ...NO_STORE, "retry-after": "300" }, body: "Calendar unavailable, try again later\n" };
    }
    return {
      status: 200,
      headers: {
        "content-type": "text/calendar; charset=utf-8",
        "content-disposition": 'inline; filename="protectorcare.ics"',
        // a private feed: never kept by a shared cache
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      },
      body: method === "HEAD" ? null : result.body,
    };
  }
  return { status: 404, headers: NO_STORE, body: "Not found\n" };
}
