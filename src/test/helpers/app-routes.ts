// The route table, parsed from src/App.tsx. Shared by the documentation test (platform-docs.test.ts)
// and, once WP1a switches it over, the help-guide test. It is the parser help-guides.test.ts has
// always used (one <Route> per line), plus the <PrtcasOnly> wrapper and `:param` matching.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export type RouteInfo = {
  /** Roles the route's gate admits (`roles=` / `requiredRoles=`). null = no role gate. */
  roles: string[] | null;
  /** The route's `moduleId`, or null. */
  moduleId: string | null;
  /** The element is wrapped in <PrtcasOnly>: only PRTCAS operators get in. */
  prtcasOnly: boolean;
};

export const MANAGER_ROLES = ["platform_admin", "company_admin", "manager"];

/** Repository root (this file is src/test/helpers/app-routes.ts). */
export const REPO_ROOT = resolve(__dirname, "../../..");

/** Parse App.tsx source into path → gate. Relative paths only occur inside the /m block. */
export function parseAppRoutes(source: string): Map<string, RouteInfo> {
  const out = new Map<string, RouteInfo>();
  for (const line of source.split("\n")) {
    const m = line.match(/<Route path="([^"]+)"/);
    if (!m || m[1] === "*") continue;
    const path = m[1].startsWith("/") ? m[1] : `/m/${m[1]}`;
    let roles: string[] | null = null;
    if (/roles=\{MANAGER_ROLES\}/.test(line)) roles = MANAGER_ROLES;
    const rm = line.match(/(?:requiredRoles|roles)=\{\[([^\]]*)\]\}/);
    if (rm) roles = Array.from(rm[1].matchAll(/"([a-z_]+)"/g)).map((x) => x[1]);
    const mm = line.match(/moduleId="([a-z-]+)"/);
    out.set(path, { roles, moduleId: mm ? mm[1] : null, prtcasOnly: /<PrtcasOnly>/.test(line) });
  }
  return out;
}

export function appRoutes(root: string = REPO_ROOT): Map<string, RouteInfo> {
  return parseAppRoutes(readFileSync(resolve(root, "src/App.tsx"), "utf8"));
}

/** The path part of a link: no query string, no #anchor. */
export const pathOf = (link: string): string => link.split(/[?#]/)[0];

/**
 * Find the route a link lands on. Exact path first; otherwise segment by segment, where a route's
 * `:param` segment matches any value and a link's own `:param` only matches a route `:param`.
 * A link ending in `/*` (for example `/m/*`) matches when any route lives under that prefix.
 */
export function matchRoute(
  routes: Map<string, RouteInfo>,
  link: string,
): { path: string; info: RouteInfo } | null {
  let p = pathOf(link);
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  const exact = routes.get(p);
  if (exact) return { path: p, info: exact };
  if (p.endsWith("/*")) {
    const prefix = p.slice(0, -1);
    for (const [path, info] of routes) if (path.startsWith(prefix)) return { path, info };
    return null;
  }
  const want = p.split("/");
  for (const [path, info] of routes) {
    const have = path.split("/");
    if (have.length !== want.length) continue;
    let ok = true;
    for (let i = 0; i < have.length && ok; i++) {
      if (have[i] === want[i]) continue;
      ok = have[i].startsWith(":") && want[i] !== "";
    }
    if (ok) return { path, info };
  }
  return null;
}
