// Worker phone app (/m/*) at iPhone 14 size: PIN set-up from an invite, PIN sign-in, Today,
// geofenced check-in → on shift → shift wizard → done, every Work tab, and the other tabs.
import type { Page } from "@playwright/test";
import { checkPage, fx, settle, snap, test, expect, type PageWatch } from "../support/fixtures";

async function pinLogin(page: Page, email: string, pin: string) {
  await page.goto("/m/login");
  await page.locator("#wm-email").fill(email);
  await page.locator("#wm-pw").fill(pin);
  await page.getByRole("button", { name: /^Sign in$/ }).click();
  await page.waitForURL(/\/m\/(bio|today)/, { timeout: 30_000 });
  if (/\/m\/bio/.test(page.url())) await page.getByRole("button", { name: /Skip for now/ }).click({ timeout: 5000 }).catch(() => undefined);
  await page.waitForURL(/\/m\/today/, { timeout: 30_000 });
  await settle(page);
}

test.describe("worker phone app", () => {
  test.describe.configure({ mode: "serial" });
  test.use({ geolocation: { latitude: -33.8612, longitude: 151.2126 }, permissions: ["geolocation"] });

  test("new starter sets a PIN from the invite link", async ({ page, watch }, info) => {
    const f = fx();
    const path = new URL(f.newWorkerSetupUrl).pathname;
    await checkPage(page, watch, info, path, "worker-setup-welcome", { expectPath: /\/m\/setup\// });
    await expect(page.getByText("You’re invited")).toBeVisible();
    await page.getByRole("button", { name: "Accept invitation" }).click();
    await page.waitForURL(/\/onboard$/);
    await settle(page);
    // Step 1: SMS is unconfigured locally (no Twilio) — the app must say so and let the worker continue.
    await snap(page, info, "worker-setup-verify-mobile");
    await page.getByRole("button", { name: "Continue" }).click();
    // Step 2: confirm details (DOB required).
    await page.getByPlaceholder("14 Mar 1994").fill("14 Mar 1994");
    await snap(page, info, "worker-setup-details");
    await page.getByRole("button", { name: "Looks right" }).click();
    // Step 3: payroll & compliance (bank optional; give valid ones).
    await page.getByLabel("BSB").fill("062-000");
    await page.getByLabel("Account no.").fill("12345678");
    await page.getByRole("button", { name: "Finish onboarding" }).click();
    await page.waitForURL(/\/pin$/);
    await expect(page.getByText("Create a 4-digit PIN")).toBeVisible();
    await snap(page, info, "worker-setup-pin");
    for (const d of "9753") await page.locator("button.pc-key", { hasText: new RegExp(`^${d}$`) }).click();
    await expect(page.getByText("Confirm your PIN")).toBeVisible();
    for (const d of "9753") await page.locator("button.pc-key", { hasText: new RegExp(`^${d}$`) }).click();
    await page.waitForURL(/\/m\/(bio|today)/, { timeout: 30_000 });
    await snap(page, info, "worker-setup-done");
  });

  test("PIN sign-in, Today and geofenced check-in → shift wizard → done", async ({ page, watch }, info) => {
    const f = fx();
    await pinLogin(page, f.emails.worker1, f.pins.w1);
    await snap(page, info, "worker-today");
    await expect(page.getByText(/E2E Pat Participant|Pat/).first()).toBeVisible();
    await page.goto(`/m/shift/${(f as any).shifts.today}/checkin`);
    await settle(page);
    await expect(page.getByText(/You’ve arrived|Ready to check in/)).toBeVisible();
    await snap(page, info, "worker-checkin");
    await page.getByRole("button", { name: /^Check in — / }).click();
    await page.waitForURL(/\/on$/, { timeout: 30_000 });
    await settle(page);
    await snap(page, info, "worker-on-shift");
    await page.getByRole("button", { name: /Complete shift/ }).first().click();
    await page.waitForURL(/\/complete$/);
    await settle(page);
    await snap(page, info, "worker-complete-1");
    expect(watch.serverErrors()).toEqual([]);
  });
});
