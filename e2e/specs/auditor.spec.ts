// External auditor (live assignment): read-only portal.
import { authFile, checkPage, settle, snap, test, expect } from "../support/fixtures";

test.describe("auditor portal", () => {
  test.use({ storageState: authFile("auditor") });
  test("every tab renders read-only data", async ({ page, watch }, info) => {
    test.setTimeout(10 * 60_000);
    await checkPage(page, watch, info, "/auditor", "auditor-home", { expectText: /Auditor Portal/ });
    for (const tab of ["Dashboard", "Sections", "Shifts", "Participants", "Employees", "Incidents", "Audit log", "Evidence pack", "Result", "History"]) {
      await test.step(`tab ${tab}`, async () => {
        watch.reset();
        await page.getByRole("button", { name: tab, exact: true }).first().click();
        await settle(page);
        await snap(page, info, `auditor-tab-${tab}`);
        expect.soft(watch.serverErrors().map((e) => e.detail), `auditor ${tab}: 5xx / uncaught`).toEqual([]);
      });
    }
  });
});
