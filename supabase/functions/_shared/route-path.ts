// Route extraction for grouped edge functions (see router.ts).
//
// Pure module (no Deno globals, no remote imports) so vitest can import it directly.
//
// The project is at Supabase's edge-function cap, so related endpoints are served as routes of one
// function: /functions/v1/<group>/<route>. The edge runtime may hand the function either the full
// path or one with the /functions/v1 prefix stripped, so we look for the group segment rather than
// a fixed position.

const ROUTE_RE = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Returns the route segment that follows the FIRST `group` segment of `url`'s path, or null.
 *
 *   routeOf("/billing/invoices", "billing")                   -> "invoices"
 *   routeOf("https://x.supabase.co/functions/v1/billing/grace-sms?x=1", "billing") -> "grace-sms"
 *   routeOf("/billing/", "billing")                           -> null
 *
 * The segment is percent-decoded and must be lowercase kebab-case ([a-z0-9][a-z0-9-]*); anything
 * else (uppercase, dots, slashes, malformed escapes) is null. Note that "constructor" is a valid
 * route name here — the router resolves it with Object.hasOwn, so prototype keys never match.
 */
export function routeOf(url: string, group: string): string | null {
  let pathname: string;
  try {
    pathname = new URL(url, "http://local").pathname;
  } catch {
    return null;
  }
  const segments = pathname.split("/").filter((s) => s !== "");
  const i = segments.indexOf(group);
  if (i === -1 || i + 1 >= segments.length) return null;
  let route: string;
  try {
    route = decodeURIComponent(segments[i + 1]);
  } catch {
    return null; // malformed escape, e.g. "%E0%A4%A"
  }
  return ROUTE_RE.test(route) ? route : null;
}
