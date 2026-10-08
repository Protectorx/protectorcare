// Key desktop (back-office) pages at phone width — Pixel 7 emulation (412×915, touch, Android UA).
// Per role: a reload on a phone keeps the signed-in staff member in the back-office, every key page
// renders without a horizontal scroll, the top-bar account menu stays on screen, and the sidebar
// drawer opens and navigates. Phone-only apps (/m/*) are covered by the iphone14-app project.
import type { Page, TestInfo } from "@playwright/test";
import { checkPage, expect, landing, noSideScroll, settle, snap, test, type PageWatch } from "../support/fixtures";

type Portal = { role: string; name: string; pages: string[]; drawer?: boolean; allowApi?: RegExp };

const PORTALS: Portal[] = [
  {
    role: "tenantAdmin", name: "provider-admin", drawer: true,
    pages: ["/dashboard", "/planning", "/client-management", "/portals", "/finance", "/payroll", "/hr", "/documents", "/admin/billing-ops", "/reporting", "/settings"],
  },
  { role: "coordinator", name: "coordinator", drawer: true, pages: ["/coordination"] },
  { role: "pmUser", name: "plan-manager", drawer: true, pages: ["/entity?s=pmonboard", "/entity?s=invoices", "/entity?s=claims", "/entity?s=statements", "/client-management"] },
  { role: "scUser", name: "support-coordination", drawer: true, pages: ["/entity?s=overview", "/entity?s=rfs", "/entity?s=participants", "/entity?s=onboarding", "/entity?s=reports"] },
  { role: "prtcasAdmin", name: "prtcas-admin", drawer: true, pages: ["/admin", "/prtcas-approvals", "/admin/submissions", "/portals", "/ops-inbox"] },
  { role: "subOwner", name: "subcontractor", pages: ["/entity", "/provider-portal"] },
  // Auditor: link_my_employee_record 403 on every load is recorded as bug #5 by auditor.spec.
  { role: "auditor", name: "auditor", pages: ["/auditor"], allowApi: /link_my_employee_record/ },
  { role: "participant", name: "participant-web", pages: ["/client"] },
  { role: "familyFull", name: "family-web", pages: ["/family"] },
];

const STAFF = new Set(["tenantAdmin", "coordinator", "pmUser", "scUser", "prtcasAdmin"]);

async function sweepAtPhoneWidth(page: Page, watch: PageWatch, info: TestInfo, p: Portal) {
  for (const path of p.pages) {
    await test.step(`${p.name} ${path} at phone width`, async () => {
      const label = `${p.name}-phone${path.replace(/[^a-z0-9]+/gi, "-")}`;
      await checkPage(page, watch, info, path, label, { expectPath: path.split("?")[0], allowApi: p.allowApi });
      await noSideScroll(page, info, label);
    });
  }
}

for (const p of PORTALS) {
  test.describe(`${p.name} at phone width`, () => {
    test.use({ role: p.role });

    test(`${p.name}: key pages render on a phone`, async ({ page, watch }, info) => {
      test.setTimeout(8 * 60_000);
      const home = landing(p.role) ?? p.pages[0];
      await settle(page);

      if (STAFF.has(p.role)) {
        await test.step("reloading a back-office page on a phone keeps the staff member there", async () => {
          await page.goto(home);
          await settle(page);
          await page.reload();
          await settle(page);
          const after = new URL(page.url()).pathname;
          const shot = await snap(page, info, `${p.name}-phone-reload`);
          // Bug #19: MobileRedirector runs before the session is restored and sends staff to the worker PIN login.
          expect.soft(after, `${p.name}: reload of ${home} on a phone bounced a signed-in ${p.role} to ${after} — ${shot}`).not.toMatch(/^\/m\//);
        });
        // The app's documented phone escape hatch (sticky for the tab) so the rest of the pages can be checked.
        await page.goto(`${home}${home.includes("?") ? "&" : "?"}desktop=1`);
        await settle(page);
      }

      await sweepAtPhoneWidth(page, watch, info, p);

      if (p.drawer) {
        await test.step("account menu is on screen and opens", async () => {
          await page.goto(p.pages[0]);
          await settle(page);
          const menu = page.getByRole("button", { name: "Account menu" });
          await expect(menu).toBeAttached();
          const box = await menu.boundingBox();
          const vw = page.viewportSize()!.width;
          const shot = await snap(page, info, `${p.name}-phone-topbar`);
          expect.soft((box?.x ?? 0) + (box?.width ?? 0), `${p.name}: account menu is pushed off the ${vw}px screen — ${shot}`).toBeLessThanOrEqual(vw);
          // With the top bar wider than the screen, a tap at the avatar's position can land on the
          // notifications bell; fall back to the keyboard so the menu itself is still checked.
          const tapped = await menu.click({ timeout: 5000 }).then(() => true, () => false);
          if (!tapped) {
            await info.attach(`${p.name}-account-menu-tap`, { body: "tap on Account menu was intercepted by a neighbouring control; opened with keyboard instead", contentType: "text/plain" });
            await menu.focus();
            await page.keyboard.press("Enter");
          }
          await expect(page.getByRole("menu")).toBeVisible();
          await snap(page, info, `${p.name}-phone-account-menu`);
          await page.keyboard.press("Escape");
        });

        await test.step("sidebar drawer opens, navigates and gets out of the way", async () => {
          await page.goto(p.pages[0]);
          await settle(page);
          await page.getByRole("button", { name: "Toggle sidebar" }).first().click();
          const drawer = page.getByRole("dialog");
          await expect(drawer).toBeVisible();
          const here = new URL(page.url()).pathname;
          const hrefs = await drawer.locator("a[href^='/']").evaluateAll((els) => els.map((e) => e.getAttribute("href") || ""));
          expect(hrefs.length, `${p.name}: drawer shows navigation links`).toBeGreaterThan(2);
          await snap(page, info, `${p.name}-phone-drawer`);
          // A page that lives inside the back-office layout (not a full-screen page such as /install).
          const href = hrefs.find((h) => h.split("?")[0] !== here && !/^\/(install|apps|settings\/(subscription|integrations))/.test(h))!;
          await drawer.locator(`a[href="${href}"]`).first().click();
          await expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).search).toContain(href.split("#")[0]);
          await settle(page);
          const shot = await snap(page, info, `${p.name}-phone-drawer-navigated`);
          // Bug #21: AppSidebar never closes the mobile sheet on navigation, so it stays over the new page.
          await expect.soft(drawer, `${p.name}: after tapping "${href}" in the phone menu the drawer still covers the page — ${shot}`).toBeHidden({ timeout: 5000 });
          if (await drawer.isVisible()) await page.keyboard.press("Escape");
          await expect(drawer).toBeHidden();
        });
      }
    });
  });
}
