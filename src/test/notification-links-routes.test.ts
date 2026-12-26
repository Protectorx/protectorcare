// @vitest-environment node
// Board task Q61: a worker's phone timesheet entry notified managers with a link to /timesheet-approvals, which the app
// does not route (the page is /admin/timesheet-approvals). supabase/tests/notification_links_regression.sql (N4) checks
// that every page link in a database function that writes notifications is in its list of app pages; this test holds
// that list to src/App.tsx, so a page that the list names and the app does not route fails here.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (f: string) => readFileSync(join(process.cwd(), f), "utf8");

/** The pages listed between the suite's "app pages: begin" and "app pages: end" markers. */
function listedPages(): string[] {
  const sql = read("supabase/tests/notification_links_regression.sql");
  const block = /-- app pages: begin\n([\s\S]*?)-- app pages: end/.exec(sql.replace(/\r\n/g, "\n"));
  if (!block) throw new Error("the suite's app pages markers are missing");
  return Array.from(block[1].matchAll(/\('([^']*)'\)/g)).map((m) => m[1]);
}

/** Every route path in App.tsx; a relative one is a child of the phone app's /m route, as in help-screens.test.ts. */
function appRoutes(): string[] {
  return Array.from(read("src/App.tsx").matchAll(/<Route\s+path="([^"]+)"/g)).map((m) =>
    m[1].startsWith("/") ? m[1] : `/m/${m[1]}`,
  );
}

/** A listed page is routed: exactly, or (ending in '/') followed by one route parameter. */
function routed(page: string, routes: string[]): boolean {
  if (page.endsWith("/") && page !== "/") return routes.some((r) => r.startsWith(page) && /^:[A-Za-z_]+$/.test(r.slice(page.length)));
  return routes.includes(page);
}

describe("notification links (Q61)", () => {
  it("reads the suite's list and App.tsx's routes", () => {
    expect(listedPages().length).toBeGreaterThan(50);
    expect(appRoutes().length).toBeGreaterThan(200);
  });

  it("lists only pages the app routes", () => {
    const routes = appRoutes();
    const unrouted = listedPages().filter((p) => !routed(p, routes));
    expect(unrouted).toEqual([]);
  });

  it("would catch the links Q61 fixed", () => {
    const routes = appRoutes();
    for (const old of ["/timesheet-approvals", "/billing-ops", "/clients"]) expect(routed(old, routes), old).toBe(false);
    for (const now of ["/admin/timesheet-approvals", "/admin/billing-ops", "/client-management", "/hr/employees/"]) {
      expect(routed(now, routes), now).toBe(true);
    }
  });
});
