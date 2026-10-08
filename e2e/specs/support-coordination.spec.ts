// Support-coordination firm owner (/entity): navigation sweep, then RFS inbox → accept → onboarding
// board → goals and report builder for the participant.
import { PageWatch, checkPage, rolePage, settle, snap, sweepNav, test, expect } from "../support/fixtures";
import { sqlJson } from "../support/env";

test.describe("support coordination — navigation sweep", () => {
  test.use({ role: "scUser" });
  test("every /entity section and workspace destination renders healthy", async ({ page, watch }, info) => {
    test.setTimeout(30 * 60_000);
    await sweepNav(page, watch, info, "support-coordination", "/entity", {
      exclude: /^\/(worker|install)$/,
      expectPath: (href) => href.split("?")[0],
    });
  });
});

test.describe("support coordination — RFS to onboarding, goals, reports", () => {
  test("log an NDIA RFS, accept it and move it along the onboarding board", async ({ browser }, info) => {
    test.setTimeout(5 * 60_000);
    const page = await rolePage(browser, "scUser");
    const watch = new PageWatch(page);
    await checkPage(page, watch, info, "/entity?s=rfs", "sc-rfs-inbox", { expectPath: "/entity" });
    await page.getByRole("button", { name: "+ Log a request" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.locator("#rfs-name").fill("E2E Rory Referral");
    await dlg.locator("#rfs-num").fill("430777001");
    await dlg.locator("#rfs-ref").fill("E2E-RFS-0001");
    await dlg.locator("#rfs-start").fill("2026-07-01");
    await dlg.locator("#rfs-end").fill("2027-06-30");
    await dlg.locator("#rfs-cb").fill("4200");
    await dlg.locator("#rfs-region").fill("Sydney");
    await dlg.locator("#rfs-details").fill("E2E: support coordination level 2, 48 hours");
    await snap(page, info, "sc-rfs-log-form");
    await dlg.getByRole("button", { name: /Log|Save|Add/ }).last().click();
    await expect(page.locator("[data-sonner-toast]").first()).toBeVisible();
    await expect(page.getByText("E2E Rory Referral").first()).toBeVisible();
    await snap(page, info, "sc-rfs-logged");
    await page.getByRole("button", { name: "Accept — start onboarding" }).first().click();
    await expect(page.locator("[data-sonner-toast]").last()).toBeVisible();
    await settle(page);
    await snap(page, info, "sc-rfs-accepted");

    await checkPage(page, watch, info, "/entity?s=onboarding", "sc-onboarding-board", { expectPath: "/entity" });
    await expect(page.getByText("E2E Rory Referral").first()).toBeVisible();
    const stage = () => sqlJson<{ stage: string }>(`select stage from public.sc_service_requests where participant_name = 'E2E Rory Referral' order by created_at desc limit 1`)[0]?.stage;
    // Drag the card from Referral to Consent (HTML5 drag & drop) …
    const card = page.getByRole("button", { name: /E2E Rory Referral, Referral/ });
    const consentCol = page.locator("div", { has: page.getByText("Consent", { exact: true }) }).filter({ has: page.locator(".min-h-\\[60px\\]") }).nth(0);
    await card.dragTo(page.getByText("Consent", { exact: true }));
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: /Moved to Consent/ }).or(page.locator("[data-sonner-toast][data-type=error]")).first()).toBeVisible();
    void consentCol;
    await snap(page, info, "sc-onboarding-dragged");
    info.annotations.push({ type: "sc-stage-after-drag", description: String(stage()) });
    // … then keyboard: ArrowRight moves a focused card one stage on (Agreement → Service booking → Active).
    for (let i = 0; i < 3; i++) {
      const c = page.getByRole("button", { name: /^E2E Rory Referral, / });
      await c.focus();
      await c.press("ArrowRight");
      await page.waitForTimeout(1200);
      await settle(page);
      const err = page.locator("[data-sonner-toast][data-type=error]");
      if (await err.count()) { info.annotations.push({ type: "sc-stage-refused", description: await err.first().innerText() }); break; }
    }
    await snap(page, info, "sc-onboarding-final");
    info.annotations.push({ type: "sc-stage-final", description: String(stage()) });
    expect(stage(), "card moved off Referral").not.toBe("referral");
    const rows = sqlJson<{ n: number }>(`select count(*)::int n from public.audit_logs where new_data::text ilike '%E2E Rory Referral%' or new_data::text ilike '%E2E-RFS-0001%'`);
    info.annotations.push({ type: "sc-audit-rows", description: JSON.stringify(rows) });
    for (const s of ["participants", "goals", "reports", "notes", "budgets", "agreements", "approvals", "billing", "providers"]) {
      await test.step(`section ${s}`, async () => {
        await checkPage(page, watch, info, `/entity?s=${s}`, `sc-${s}`, { expectPath: "/entity" });
      });
    }
    await page.context().close();
  });

  test("engaged participant: profile hub, goals and an NDIA report compiled", async ({ browser }, info) => {
    const page = await rolePage(browser, "scUser");
    const watch = new PageWatch(page);
    await checkPage(page, watch, info, "/entity?s=participants", "sc-participant-hub", { expectPath: "/entity", expectText: "E2E Una Umbrella" });
    await expect(page.getByText("E2E ClearPlan Management").first()).toBeVisible();
    await checkPage(page, watch, info, "/entity?s=goals", "sc-goals", { expectPath: "/entity", expectText: "E2E Una Umbrella" });
    await checkPage(page, watch, info, "/entity?s=reports", "sc-report-builder", { expectPath: "/entity" });
    await page.getByRole("button", { name: "Mid-term review" }).click();
    watch.reset();
    const popup = page.waitForEvent("popup", { timeout: 15_000 }).catch(() => null);
    await page.getByRole("button", { name: "Compile report" }).click();
    await settle(page);
    const win = await popup;
    await snap(page, info, "sc-report-compiled");
    const toast = page.locator("[data-sonner-toast]").first();
    const outcome = win ? `popup ${win.url()}` : (await toast.isVisible().catch(() => false)) ? `toast ${await toast.innerText()} (${await toast.getAttribute("data-type")})` : "inline";
    info.annotations.push({ type: "sc-report", description: outcome });
    expect(watch.serverErrors().map((e) => e.detail), "report compile: no 5xx").toEqual([]);
    if (await toast.isVisible().catch(() => false)) expect(await toast.getAttribute("data-type")).not.toBe("error");
    await page.context().close();
  });
});
