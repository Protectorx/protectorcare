// Public website on a phone (Pixel 7 emulation): the header menu opens and navigates, every menu and
// footer destination renders without sideways scrolling, and the main public forms work with touch
// (contact form, provider registration on /join).
import { checkPage, expect, navLinks, noSideScroll, settle, snap, test } from "../support/fixtures";
import { sqlJson } from "../support/env";

const stamp = () => Date.now().toString(36);

test.describe("public website on a phone", () => {
  test("header menu opens, navigates and closes", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/", "public-phone-home", { expectText: /Your NDIS plan, in your hands/ });
    await noSideScroll(page, info, "public-phone-home");
    const open = page.getByRole("button", { name: "Open menu" });
    await expect(open).toBeVisible();
    await open.click();
    await expect(page.getByRole("button", { name: "Close menu" })).toHaveAttribute("aria-expanded", "true");
    const menuLinks = page.locator("header nav a[href^='/']:visible");
    expect(await menuLinks.count(), "menu lists the site sections").toBeGreaterThan(8);
    await snap(page, info, "public-phone-menu-open");
    await menuLinks.filter({ hasText: /^Pricing$/ }).first().click();
    await page.waitForURL(/\/pricing$/);
    await settle(page);
    await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible();
    await expect(page.locator("header nav a[href='/faqs']:visible")).toHaveCount(0);
    await snap(page, info, "public-phone-menu-navigated");
  });

  test("every menu and footer destination renders at phone width", async ({ page, watch }, info) => {
    test.setTimeout(15 * 60_000);
    await page.goto("/");
    await settle(page);
    await page.getByRole("button", { name: "Open menu" }).click();
    const links = (await navLinks(page, "header nav, footer")).filter((l) => !/^\/(login|signup|m\/)/.test(l.href) && !l.href.includes("#"));
    expect(links.length).toBeGreaterThan(10);
    for (const l of links) {
      await test.step(`phone → ${l.href}`, async () => {
        const label = `public-phone${l.href.replace(/[^a-z0-9]+/gi, "-")}`;
        await checkPage(page, watch, info, l.href, label, { expectPath: (/^\/(referrals|bills)/.test(l.href) ? /.*/ : l.href.split("?")[0]) as string | RegExp });
        await noSideScroll(page, info, label);
      });
    }
  });

  test("contact form works on a phone", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/contact", "public-phone-contact");
    await page.getByLabel(/Your name/).fill("E2E Phoebe Phone");
    await page.getByLabel(/^Email/).fill(`phone.contact.${stamp()}@e2e.test`);
    await page.getByLabel(/How can we help/).fill("E2E: asked from a phone");
    await page.getByRole("button", { name: "Send message" }).tap();
    await expect(page.getByText(/received it|Thanks|got your message/i).first()).toBeVisible();
    await snap(page, info, "public-phone-contact-sent");
  });

  test("/join registration dialog fits the screen and submits", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/join?as=provider", "public-phone-join", { expectPath: "/join" });
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    const vw = page.viewportSize()!.width;
    const shot = await snap(page, info, "public-phone-join-dialog");
    expect.soft((box?.x ?? 0) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= vw + 1, `registration dialog fits the ${vw}px screen — ${shot}`).toBe(true);
    const legal = `E2E Phone Join ${stamp()} Pty Ltd`;
    await dialog.locator("input").nth(0).fill(legal);
    await dialog.locator("input[type=email]").fill(`phone.join.${stamp()}@e2e.test`);
    await dialog.getByRole("button", { name: "Submit registration" }).tap();
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(/Registration submitted/);
    await snap(page, info, "public-phone-join-submitted");
    const [ent] = sqlJson<{ status: string }>(`select status from public.business_entities where legal_name = '${legal}'`);
    expect(ent, "registration stored").toBeTruthy();
  });
});
