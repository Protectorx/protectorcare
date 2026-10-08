// Subcontractor (non-registered care provider) in a PRTCAS space: /provider-portal/*.
// Cross-portal steps (PRTCAS activating a client, verifying screening, verifying a registration) are
// done by the PRTCAS admin in their own browser session.
import type { Browser, Page } from "@playwright/test";
import { PageWatch, checkPage, fx, landing, rolePage, settle, snap, sweepNav, test, expect } from "../support/fixtures";
import { sql, sqlJson } from "../support/env";

const toast = (p: Page) => p.locator("[data-sonner-toast]").first();

async function prtcas(browser: Browser) { return rolePage(browser, "prtcasAdmin"); }

test.describe("subcontractor — routing and navigation", () => {
  test.use({ role: "subOwner" });
  test("an approved subcontractor owner lands on the provider portal", async () => {
    // BUG #2: invite-entity-member grants 'partner', and Login checks partner before provider.
    expect(landing("subOwner"), "approved subcontractor owner should land on /provider-portal").toMatch(/^\/provider-portal/);
  });
  test("provider portal home: space panel, coordination unlock 0 of 5, leave-PRTCAS panel", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/provider-portal", "subcontractor-home", { expectText: /Your PRTCAS space/ });
    await expect(page.getByText(/0 of 5 clients onboarded/).first()).toBeVisible();
    await expect(page.getByText("Registration — leave PRTCAS")).toBeVisible();
  });
  test("every space destination renders healthy", async ({ page, watch }, info) => {
    test.setTimeout(20 * 60_000);
    await sweepNav(page, watch, info, "subcontractor", "/provider-portal/clients", { exclude: /^\/(worker|install)$/ });
    await checkPage(page, watch, info, "/provider-portal/coordination", "subcontractor/provider-portal/coordination", { expectText: /in-house coordination unlocks at 5/ });
  });
});

test.describe("subcontractor — workers, clients, booking, money, messages, leaving PRTCAS", () => {
  test("workers: invite a worker and send screening to PRTCAS", async ({ browser }, info) => {
    const page = await rolePage(browser, "subOwner");
    await page.goto("/provider-portal/workers");
    await settle(page);
    await page.getByRole("button", { name: "+ Add worker" }).click();
    const dlg = page.getByRole("dialog");
    const email = `sub.worker2.${Date.now()}@e2e.test`;
    await dlg.locator("#wk-name").fill("E2E Sasha SubWorkerTwo");
    await dlg.locator("#wk-email").fill(email);
    await dlg.getByRole("button", { name: "Send invite" }).click();
    await expect(toast(page)).toContainText(/Invite sent|Invitation recorded/);
    await snap(page, info, "sub-worker-invited");
    expect(Number(sql(`select count(*) from auth.users where email = '${email}'`)), "worker login invited").toBe(1);

    const sol = page.locator("tr", { hasText: "E2E Sol SubWorker" });
    await sol.getByRole("button", { name: "Send screening to PRTCAS" }).click();
    const sd = page.getByRole("dialog");
    await sd.locator("#sc-num").fill("NDISWSD-E2E-12345");
    await sd.locator("#sc-exp").fill("2029-12-31");
    await sd.getByRole("button", { name: "Send to PRTCAS" }).click();
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: /Sent to PRTCAS/ })).toBeVisible();
    await snap(page, info, "sub-screening-sent");
    await page.context().close();
  });

  test("clients: onboard a client → PRTCAS verifies & activates → counter moves to 1 of 5", async ({ browser }, info) => {
    const page = await rolePage(browser, "subOwner");
    await page.goto("/provider-portal/clients");
    await settle(page);
    const onboarded = async () => Number((await page.getByText(/\d+ of 5 clients onboarded/).first().innerText()).match(/(\d+) of 5/)![1]);
    const before = await onboarded();
    await page.getByRole("button", { name: "+ Onboard client" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.locator("#so-name").fill("E2E Gina Garden");
    await dlg.locator("#so-dob").fill("1950-03-03");
    await dlg.locator("#so-addr").fill("10 Bridge St, Sydney NSW 2000");
    await dlg.locator("#so-service").fill("Garden maintenance");
    await dlg.locator("#so-sched").fill("Fortnightly · Tue am");
    await dlg.getByRole("combobox", { name: "Funding" }).click();
    await page.getByRole("option").first().click();
    await dlg.getByRole("button", { name: "Send to PRTCAS" }).click();
    await expect(toast(page)).toBeVisible();
    await settle(page);
    await snap(page, info, "sub-client-onboard-sent");
    await expect(page.getByText(/Awaiting PRTCAS activation/).first()).toBeVisible();

    const admin = await prtcas(browser);
    await admin.goto("/portals");
    await settle(admin);
    await admin.getByRole("tab", { name: "Subcontractor portal" }).or(admin.getByRole("button", { name: "Subcontractor portal" })).first().click();
    await settle(admin);
    await snap(admin, info, "prtcas-sub-onboarding-inbox");
    await admin.getByRole("button", { name: "Verify & activate" }).first().click();
    await admin.locator("#loc-ll").fill("-33.8610, 151.2100");
    await admin.getByRole("dialog").getByRole("button", { name: "Activate" }).click();
    await expect(admin.locator("[data-sonner-toast]").first()).toBeVisible();
    await snap(admin, info, "prtcas-sub-client-activated");
    await admin.context().close();

    await page.reload();
    await settle(page);
    await snap(page, info, "sub-client-active");
    expect(await onboarded(), "activated client counts towards the coordination unlock").toBe(before + 1);
    await page.context().close();
  });

  test("shifts: booking a visit needs a screening-cleared worker", async ({ browser }, info) => {
    const page = await rolePage(browser, "subOwner");
    const watch = new PageWatch(page);
    await checkPage(page, watch, info, "/provider-portal/shifts", "sub-shifts");
    await page.getByRole("button", { name: "+ Book service" }).click();
    await settle(page);
    await snap(page, info, "sub-book-service-open");
    await expect(page.getByText(/E2E Gina Garden/).first()).toBeVisible();
    await page.getByRole("button", { name: "Select", exact: true }).first().click();
    await settle(page);
    const d = new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10);
    await page.locator("#bk-date").fill(d);
    await page.locator("#bk-start").fill("09:00");
    const worker = page.getByRole("combobox").filter({ hasText: /worker|No cleared/i }).first();
    const workerText = (await worker.innerText().catch(() => "")).trim();
    info.annotations.push({ type: "sub-booking-worker-picker", description: workerText });
    await snap(page, info, "sub-book-service-form");
    if (/No cleared workers/.test(workerText)) {
      // Screening sent but not yet recorded by PRTCAS → no worker can be rostered, and the form says so.
      await expect(page.getByText(/No cleared workers/).first()).toBeVisible();
      await expect(page.getByRole("button", { name: /Book|Confirm/ }).last()).toBeDisabled();
    } else {
      await worker.click();
      await page.getByRole("option").first().click();
      await page.getByRole("button", { name: /Book|Confirm/ }).last().click();
      await expect(toast(page)).toBeVisible();
      await snap(page, info, "sub-booked");
    }
    await page.context().close();
  });

  test("invoices/remittance empty states, accounting not connected, message PRTCAS", async ({ browser }, info) => {
    const page = await rolePage(browser, "subOwner");
    const watch = new PageWatch(page);
    await checkPage(page, watch, info, "/provider-portal/invoices", "sub-invoices", { expectText: /You invoice PRTCAS only/ });
    await checkPage(page, watch, info, "/provider-portal/remittance", "sub-remittance", { expectText: /Payments from PRTCAS/ });
    await checkPage(page, watch, info, "/provider-portal/accounting", "sub-accounting", { expectText: "Not connected" });
    await page.getByRole("button", { name: "Connect" }).first().click();
    const t = toast(page);
    await expect(t).toBeVisible();
    await snap(page, info, "sub-accounting-connect-unconfigured");
    // Xero/QuickBooks/MYOB credentials are not configured locally: the app must say so, not pretend.
    expect(await t.getAttribute("data-type"), `accounting connect result: ${await t.innerText()}`).toBe("error");

    await checkPage(page, watch, info, "/provider-portal/messages", "sub-messages");
    await page.getByRole("button", { name: /Open your conversation with PRTCAS|New message/ }).first().click();
    const body = `E2E: question about Gina's next visit ${Date.now()}`;
    await page.getByPlaceholder(/Write a (message|reply)/).first().fill(body);
    await page.getByRole("button", { name: "Send" }).last().click();
    await expect(page.getByText(body)).toBeVisible();
    await snap(page, info, "sub-message-sent");
    await page.context().close();
  });

  test("leave PRTCAS: declare registration → PRTCAS verifies → choose plan (30-day notice) → cancel", async ({ browser }, info) => {
    const f = fx() as any;
    // Start from "no transition" (local fixture reset, so the test can be re-run).
    sql(`delete from public.subcontractor_transitions where entity_id = '${f.entities.sub}'`);
    const page = await rolePage(browser, "subOwner");
    await page.goto("/provider-portal");
    await settle(page);
    await page.locator("#tr-num").fill("4050099999");
    await page.getByRole("button", { name: "We're now registered" }).click();
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: /Registration declared/ })).toBeVisible();
    await snap(page, info, "sub-registration-declared");
    const tr = () => sqlJson<{ status: string }>(`select status from public.subcontractor_transitions where entity_id = '${f.entities.sub}' order by declared_at desc nulls last limit 1`)[0]?.status;
    info.annotations.push({ type: "transition-after-declare", description: String(tr()) });

    const admin = await prtcas(browser);
    await admin.goto("/admin");
    await settle(admin);
    await admin.getByRole("tab", { name: "Registration" }).click();
    await settle(admin);
    await snap(admin, info, "prtcas-transition-queue");
    await admin.getByRole("button", { name: "Verify" }).first().click();
    await expect.poll(() => tr(), { timeout: 20_000 }).not.toBe("declared");
    await settle(admin);
    await snap(admin, info, "prtcas-transition-verified");
    info.annotations.push({ type: "transition-after-verify", description: String(tr()) });
    await admin.context().close();

    await page.reload();
    await settle(page);
    await page.getByRole("button", { name: "Choose plan and start 30-day notice" }).click();
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: /30-day notice has started/ })).toBeVisible();
    await snap(page, info, "sub-transition-started");
    info.annotations.push({ type: "transition-after-choose", description: String(tr()) });
    await page.locator("#tr-reason").fill("E2E: staying with PRTCAS after all");
    await page.getByRole("button", { name: "Stay with PRTCAS" }).click();
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: /Cancelled — you stay with PRTCAS/ })).toBeVisible();
    await snap(page, info, "sub-transition-cancelled");
    expect(tr(), "transition cancelled").toMatch(/cancel/);
    await page.context().close();
  });
});
