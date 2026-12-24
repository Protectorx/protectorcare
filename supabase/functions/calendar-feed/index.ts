// P11: a private calendar feed (ICS) at /functions/v1/calendar-feed/<token>.ics, reached through the app's own host
// (vercel.json rewrites /calendar/<token> here; P11B). Calendar apps subscribe to the URL and
// fetch it without signing in (verify_jwt = false in config.toml), so the token in the path is the only key. All the
// work is in the database (calendar_feed_ics, service role only): it checks the token's hash, the feed's maker and
// calendar, and the rate limits, and builds the ICS. This wrapper only passes the token and the caller's network, and
// answers (feed.ts): 200 text/calendar; 404 for any token that does not open a feed (unknown, revoked, malformed: never
// which); 429 when rate-limited; 503 when the database fails. The Rust service serves the same path after the cut-over
// (backend/src/functions/calendar_feed.rs).

import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { clientIp } from "../_shared/compliance-identity.ts";
import { feedAnswer, feedNetwork, feedToken } from "./feed.ts";

function respond(a: { status: number; headers: Record<string, string>; body: string | null }): Response {
  return new Response(a.body, { status: a.status, headers: a.headers });
}

serveWithSentry("calendar-feed", async (req: Request) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response("Method not allowed\n", { status: 405, headers: { allow: "GET, HEAD", "cache-control": "no-store" } });
  }
  const token = feedToken(new URL(req.url).pathname);
  if (!token) return respond(feedAnswer(null, false, req.method));

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const network = feedNetwork(req.headers, clientIp(req), Deno.env.get("CALENDAR_FEED_PROXY_SECRET") || undefined);
  const { data, error } = await admin.rpc("calendar_feed_ics", { p_token: token, p_network: network });
  // never log the token or the URL: the token is the key to the calendar
  if (error) console.error("calendar-feed: lookup failed", error.code ?? "");
  return respond(feedAnswer(data, Boolean(error), req.method));
});
