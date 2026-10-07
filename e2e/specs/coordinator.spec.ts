// In-tenant coordinator (employee designation, no shifts) — /coordination in the browser.
import { authFile, landing, sweepNav, test, expect } from "../support/fixtures";

test.describe("coordinator — navigation", () => {
  test.use({ storageState: authFile("coordinator") });
  test("a pure coordinator lands on /coordination", async () => {
    expect(landing("coordinator")).toBe("/coordination");
  });
  test("every sidebar destination renders healthy", async ({ page, watch }, info) => {
    test.setTimeout(10 * 60_000);
    await sweepNav(page, watch, info, "coordinator", "/coordination", { exclude: /^\/(worker|install)$/ });
  });
});
