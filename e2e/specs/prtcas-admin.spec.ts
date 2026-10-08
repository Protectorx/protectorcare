// PRTCAS platform admin (desktop): every sidebar destination incl. the PRTCAS-only sections.
import { authFile, sweepNav, test } from "../support/fixtures";

test.describe("PRTCAS admin — navigation sweep", () => {
  test.use({ role: "prtcasAdmin" });
  test("every sidebar destination renders healthy", async ({ page, watch }, info) => {
    test.setTimeout(40 * 60_000);
    await sweepNav(page, watch, info, "prtcas-admin", "/dashboard", { exclude: /^\/(auditor|worker|install)$/ });
  });
});

import type { Browser } from "@playwright/test";
import { PageWatch, checkPage, fx, mfaOptIn, mfaOptOut, rolePage, settle, snap, expect } from "../support/fixtures";
import { ANON_KEY, API_URL, APP_URL, sql, sqlJson } from "../support/env";
import { tinyPng } from "../support/docs";

const stamp = () => Date.now().toString(36);

async function publicPage(browser: Browser) {
  const ctx = await browser.newContext({ bypassCSP: true, serviceWorkers: "block" });
  return ctx.newPage();
}

test.describe("PRTCAS admin — operations", () => {
  test("sales enquiries: a Contact-sales enquiry from the public site is listed as a new lead", async ({ browser }, info) => {
    const email = `lead.${stamp()}@e2e.test`;
    // The public site's own endpoint (what /software/pricing → Contact sales calls).
    const res = await fetch(`${API_URL}/functions/v1/submit-demo-request`, {
      method: "POST", headers: { "Content-Type": "application/json", apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}`, Origin: APP_URL },
      body: JSON.stringify({ name: "E2E Lena Lead", company: "E2E Lead Co", email, phone: "+61 400 000 009", message: "E2E: interested in Enterprise", source: "contact_sales", plan_interest: "enterprise" }),
    });
    info.annotations.push({ type: "submit-demo-request", description: `${res.status} ${(await res.text()).slice(0, 200)}` });
    const page = await rolePage(browser, "prtcasAdmin");
    const watch = new PageWatch(page);
    await checkPage(page, watch, info, "/admin/sales-enquiries", "prtcas-sales-enquiries");
    await expect(page.getByText(/E2E Lead Co|E2E Lena Lead/).first()).toBeVisible();
    await snap(page, info, "prtcas-sales-enquiry-listed");
    await page.context().close();
  });

  test("submissions: a public reimbursement claim is approved, released and paid (record payment)", async ({ browser }, info) => {
    test.setTimeout(5 * 60_000);
    const pub = await publicPage(browser);
    await pub.goto("/reimbursement");
    await settle(pub);
    const ref = `E2E-RCPT-${stamp()}`;
    await pub.locator("#name").fill("E2E Karen Fullaccess");
    await pub.locator("#email").fill("family.full@e2e.test");
    await pub.locator("#participant_name").fill("E2E Una Umbrella");
    await pub.locator("#supplier").fill("E2E Pharmacy");
    await pub.locator("#receipt_number").fill(ref);
    await pub.locator("#service_date").fill("2026-10-01");
    await pub.locator("#amount").fill("42.50");
    await pub.locator("#description").fill("E2E: continence supplies");
    await pub.locator("#claim_file").setInputFiles({ name: "receipt.png", mimeType: "image/png", buffer: tinyPng() });
    await pub.getByRole("button", { name: /submit|send|claim/i }).last().click();
    await expect(pub.getByText(/Claim received/)).toBeVisible({ timeout: 30_000 });
    await snap(pub, info, "public-reimbursement-submitted");
    await pub.context().close();

    const page = await rolePage(browser, "prtcasAdmin");
    const watch = new PageWatch(page);
    await checkPage(page, watch, info, "/admin/submissions", "prtcas-submissions");
    await page.locator("tr", { hasText: "family.full@e2e.test" }).first().getByRole("button", { name: "Open" }).click();
    await settle(page);
    await snap(page, info, "prtcas-submission-open");
    // The receipt sits behind malware scanning (no AV provider locally) → manual release, then review.
    const release = page.getByRole("button", { name: /Release \(manual review\)/ });
    if (await release.isVisible().catch(() => false)) {
      await release.click();
      const t = page.locator("[data-sonner-toast]").first();
      await expect(t).toBeVisible();
      // BUG #17: the release fails for public uploads (audit row without a tenant).
      expect.soft(await t.innerText(), "manual release of a quarantined receipt").toMatch(/released after manual review/);
      await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
    }
    await page.getByRole("button", { name: "Start review" }).click();
    await settle(page);
    const checks = page.getByText("Document checks passed");
    if (await checks.isVisible().catch(() => false)) await checks.click();
    await snap(page, info, "prtcas-submission-in-review");
    await page.getByRole("button", { name: /^Approve/ }).first().click();
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: /Submission updated/ }).first()).toBeVisible();
    await settle(page);
    await snap(page, info, "prtcas-submission-approved");
    await page.getByRole("button", { name: "Queue for payment" }).click();
    await settle(page);
    await page.getByRole("button", { name: /Record payment/ }).first().click();
    const sydToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date());
    await page.getByLabel(/Amount paid/).fill("42.50");
    await page.getByLabel(/Payment date/).fill(sydToday);
    await page.getByLabel(/Payment reference/).fill(`EFT-${ref}`);
    await page.getByRole("button", { name: "Mark paid" }).click();
    await expect(page.locator("[data-sonner-toast]").last()).toBeVisible();
    await settle(page);
    await snap(page, info, "prtcas-submission-paid");
    const [p] = sqlJson<{ n: number }>(`select count(*)::int n from public.submission_payments where reference = 'EFT-${ref}' and amount_cents = 4250`);
    expect(p.n, "submission payment recorded").toBe(1);
    await page.context().close();
  });

  test("tenant email domains, inbound email card, Access & roles and Monitoring render their real state", async ({ browser }, info) => {
    const page = await rolePage(browser, "prtcasAdmin");
    const watch = new PageWatch(page);
    await checkPage(page, watch, info, "/admin/email-domains", "prtcas-tenant-email-domains", { expectText: /No tenant has connected a sending domain/ });
    await checkPage(page, watch, info, "/api-integrations", "prtcas-api-integrations-inbound-card", { expectText: /Accept invoices by email|Inbound domain/ });
    await checkPage(page, watch, info, "/admin/access", "prtcas-access-roles", { expectText: /TIER 2|Tier 2/ });
    await expect(page.getByText(/Disabling needs MFA/)).toBeVisible();
    await checkPage(page, watch, info, "/monitoring", "prtcas-monitoring", { expectText: /Scheduled jobs|SCHEDULED JOBS/i });
    await page.context().close();
  });

  test("audit export: request with MFA, second PRTCAS operator approves with MFA, requester exports", async ({ browser }, info) => {
    test.setTimeout(6 * 60_000);
    const f = fx() as any;
    const a = await rolePage(browser, "prtcasAdmin");
    await a.goto("/admin/audit-reports");
    await settle(a);
    await expect(a.getByText(/Audit exports need MFA — verify first/).first()).toBeVisible();
    await mfaOptIn(a, f.prtcasTotp);
    await a.goto("/admin/audit-reports");
    await settle(a);
    await a.getByRole("button", { name: "Request export" }).first().click();
    await a.locator("#export-reason").fill("E2E: NDIS Commission quarterly audit request");
    await a.getByRole("dialog").getByRole("button", { name: /Request approval|Approve & continue/ }).click();
    await expect(a.locator("[data-sonner-toast]").first()).toContainText(/Export requested|Approved/);
    await snap(a, info, "prtcas-audit-export-requested");

    const b = await rolePage(browser, "prtcasApprover");
    await mfaOptIn(b, f.prtcasApproverTotp);
    await b.goto("/admin/audit-reports");
    await settle(b);
    await b.getByRole("button", { name: "Approve", exact: true }).first().click();
    await expect(b.locator("[data-sonner-toast]").first()).toContainText(/Approved/);
    await snap(b, info, "prtcas-audit-export-approved");

    await a.reload();
    await settle(a);
    const dl = a.waitForEvent("download", { timeout: 20_000 }).catch(() => null);
    await a.getByRole("button", { name: /Export|Download/ }).filter({ hasNotText: /Request/ }).first().click();
    const file = await dl;
    await expect(a.locator("[data-sonner-toast]").filter({ hasText: /Exported/ })).toBeVisible();
    info.annotations.push({ type: "audit-export-file", description: file ? file.suggestedFilename() : "no download event" });
    await snap(a, info, "prtcas-audit-exported");
    await mfaOptOut(b, f.prtcasApproverTotp);
    await mfaOptOut(a, f.prtcasTotp);
    await a.context().close(); await b.context().close();
  });
});

void sql;
