// In-tenant coordinator (employee designation, no shifts) — /coordination in the browser.
import { checkPage, landing, settle, snap, sweepNav, test, expect } from "../support/fixtures";
import { sql } from "../support/env";

test.describe("coordinator — /coordination", () => {
  test.use({ role: "coordinator" });

  test("a pure coordinator lands on /coordination", async () => {
    expect(landing("coordinator")).toBe("/coordination");
  });

  test("every sidebar destination renders healthy", async ({ page, watch }, info) => {
    test.setTimeout(10 * 60_000);
    await sweepNav(page, watch, info, "coordinator", "/coordination", { exclude: /^\/(worker|install)$/ });
  });

  test("caseload → participant record tabs, add a goal", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/coordination", "coordinator-caseload", { expectText: "E2E Pat Participant" });
    await expect(page.getByText("Uploaded plan waiting for manager approval").or(page.getByText("E2E Sam Second")).first()).toBeVisible();
    await page.getByRole("button", { name: /E2E Pat Participant/ }).first().click();
    await settle(page);
    for (const tab of ["Care plan", "Goals & supports", "Medication chart", "Notes & timeline", "Funding"]) {
      await test.step(`record tab ${tab}`, async () => {
        watch.reset();
        await page.getByRole("button", { name: tab, exact: true }).or(page.getByRole("tab", { name: tab })).first().click();
        await settle(page);
        await snap(page, info, `coordinator-record-${tab}`);
        expect.soft(watch.serverErrors().map((e) => e.detail), `coordinator ${tab}`).toEqual([]);
      });
    }
    await page.getByRole("button", { name: "Goals & supports", exact: true }).or(page.getByRole("tab", { name: "Goals & supports" })).first().click();
    await settle(page);
    await page.getByRole("button", { name: "Add Goal" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.locator("input, textarea").first().fill("E2E coordinator goal: attend a cooking class");
    await dlg.getByRole("button", { name: "Add Goal" }).click();
    await expect(page.getByText("E2E coordinator goal: attend a cooking class")).toBeVisible();
    await snap(page, info, "coordinator-goal-added");
    // The list updates optimistically; the row lands a moment later.
    await expect.poll(() => Number(sql(`select count(*) from public.care_plan_goals where goal_text = 'E2E coordinator goal: attend a cooking class'`)), { message: "goal saved", timeout: 15_000 }).toBe(1);
  });
});
