// PRTCAS platform admin (desktop): every sidebar destination incl. the PRTCAS-only sections.
import { authFile, sweepNav, test } from "../support/fixtures";

test.describe("PRTCAS admin — navigation sweep", () => {
  test.use({ storageState: authFile("prtcasAdmin") });
  test("every sidebar destination renders healthy", async ({ page, watch }, info) => {
    test.setTimeout(40 * 60_000);
    await sweepNav(page, watch, info, "prtcas-admin", "/dashboard", { exclude: /^\/(auditor|worker|install)$/ });
  });
});
