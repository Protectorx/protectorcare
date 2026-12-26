// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  NAVIGATION_FALLBACK_DENYLIST,
  serviceWorkerBypassFindings,
} from "../../scripts/service-worker-paths.mjs";

const denied = (path: string) => NAVIGATION_FALLBACK_DENYLIST.some((pattern: RegExp) => pattern.test(path));

describe("service-worker API navigation bypass", () => {
  it.each([
    "/~oauth/callback",
    "/auth/v1/user",
    "/auth/v1",
    "/rest/v1/clients",
    "/functions/v1/health",
    "/storage/v1/object/docs/a.pdf",
    "/v1/whoami",
    "/v1",
    "/health",
    "/calendar/synthetic-token.ics",
  ])("denies the app fallback for %s", (path) => {
    expect(denied(path)).toBe(true);
  });

  it.each(["/", "/dashboard", "/healthcheck", "/v1beta", "/calendar"])("keeps app navigation on %s", (path) => {
    expect(denied(path)).toBe(false);
  });

  it("checks the generated worker for every required denylist expression", () => {
    const generated = `registerRoute(new NavigationRoute(handler,{denylist:[${NAVIGATION_FALLBACK_DENYLIST.map(String).join(",")}]}));`;
    expect(serviceWorkerBypassFindings(generated)).toEqual([]);
    expect(serviceWorkerBypassFindings("")).toEqual(NAVIGATION_FALLBACK_DENYLIST.map(String));
  });
});
