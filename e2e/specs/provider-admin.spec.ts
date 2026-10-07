// Provider / tenant admin (desktop): every sidebar destination, then the main actions end to end.
import { authFile, checkPage, fx, sweepNav, test, expect } from "../support/fixtures";

test.describe("provider tenant admin — navigation sweep", () => {
  test.use({ storageState: authFile("tenantAdmin") });
  test("every sidebar destination renders healthy", async ({ page, watch }, info) => {
    test.setTimeout(30 * 60_000);
    // /auditor and /worker are other portals (covered by their own specs); /install is the PWA prompt.
    await sweepNav(page, watch, info, "provider-admin", "/dashboard", { exclude: /^\/(auditor|worker|install)$/ });
  });
});
