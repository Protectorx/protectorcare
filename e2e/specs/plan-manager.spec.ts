// Plan-management firm owner: /entity workspace sections + their provisioned business workspace.
import { authFile, sweepNav, test } from "../support/fixtures";

test.describe("plan manager — navigation sweep", () => {
  test.use({ storageState: authFile("pmUser") });
  test("every /entity section and workspace destination renders healthy", async ({ page, watch }, info) => {
    test.setTimeout(30 * 60_000);
    await sweepNav(page, watch, info, "plan-manager", "/entity", {
      exclude: /^\/(worker|install)$/,
      expectPath: (href) => href.split("?")[0],
    });
  });
});
