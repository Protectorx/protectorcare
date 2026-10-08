// Plan-management firm owner (/entity) — navigation sweep, then the money path end to end:
// onboard a client from their NDIS plan (AI extraction is the deterministic E2E stub) → PRTCAS, which
// holds participant records, confirms the onboarding → invoice intake from a provider's invoice photo
// (stubbed reader) → claims board → statements / remittance.
import { PageWatch, checkPage, rolePage, settle, snap, sweepNav, test, expect } from "../support/fixtures";
import { sql, sqlJson } from "../support/env";
import { PLAN_PDF_LINES, textPdf, tinyPng } from "../support/docs";


test.describe("plan manager — navigation sweep", () => {
  test.use({ role: "pmUser" });
  test("every /entity section and workspace destination renders healthy", async ({ page, watch }, info) => {
    test.setTimeout(30 * 60_000);
    await sweepNav(page, watch, info, "plan-manager", "/entity", {
      exclude: /^\/(worker|install)$/,
      expectPath: (href) => href.split("?")[0],
    });
  });
});

test.describe("plan manager — onboarding, intake, claims", () => {
  test("onboard a client: the plan is read by the (stub) AI, checked, and sent to the provider", async ({ browser }, info) => {
    const page = await rolePage(browser, "pmUser");
    await page.goto("/entity?s=pmonboard");
    await settle(page);
    await page.getByRole("button", { name: "+ Onboard client" }).first().click();
    await page.locator("#pmo-plan").setInputFiles({ name: "erin-ndis-plan.pdf", mimeType: "application/pdf", buffer: textPdf(PLAN_PDF_LINES) });
    await page.getByRole("button", { name: "Read details from the plan" }).click();
    await expect(page.getByText("Read from the plan — check before using")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Erin Extracted").first()).toBeVisible();
    await snap(page, info, "pm-onboard-extracted");
    await page.getByRole("button", { name: /Use ticked values/ }).click();
    await expect(page.locator("#pmo-name")).toHaveValue("Erin Extracted");
    await expect(page.locator("#pmo-start")).toHaveValue("2026-07-01");
    await page.locator("#pmo-email").fill("erin.extracted@e2e.test");
    await page.locator("#pmo-notes").fill("E2E: new plan-managed client");
    await page.getByRole("button", { name: "Send to provider" }).click();
    const t = page.locator("[data-sonner-toast]").first();
    await expect(t).toBeVisible();
    await settle(page);
    await snap(page, info, "pm-onboard-sent");
    if ((await t.getAttribute("data-type")) === "error") {
      // BUG #16: the plan upload to storage is refused for an approved PM (RLS). Record it, then send
      // the request without the attachment so the rest of the chain can still be exercised.
      expect.soft(await t.innerText(), "sending the onboarding with its plan attached must succeed").toBe("Sent to the provider — you’ll be notified when they confirm");
      await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
      await page.locator("#pmo-plan").setInputFiles([]);
      await page.getByRole("button", { name: "Send to provider" }).click();
      await expect(page.locator("[data-sonner-toast]").first()).toContainText(/Sent to the provider/);
      await snap(page, info, "pm-onboard-sent-without-plan");
    }
    const [req] = sqlJson<{ status: string; staged: unknown }>(`select status, staged_budgets staged from public.pm_onboarding_requests where participant_name = 'Erin Extracted'`);
    expect(req, "onboarding request stored").toBeTruthy();
    info.annotations.push({ type: "pm-onboarding", description: JSON.stringify(req) });
    await page.context().close();
  });

  test("PRTCAS confirms the onboarding (Portals → Plan Manager portal)", async ({ browser }, info) => {
    const page = await rolePage(browser, "prtcasAdmin");
    await page.goto("/portals");
    await settle(page);
    await page.getByRole("tab", { name: "Plan Manager portal" }).or(page.getByRole("button", { name: "Plan Manager portal" })).first().click();
    await settle(page);
    await snap(page, info, "prtcas-pm-onboarding-inbox");
    await expect(page.getByText("Erin Extracted").first()).toBeVisible();
    await page.getByRole("button", { name: "Confirm", exact: true }).first().click();
    await page.getByRole("button", { name: /Confirm & onboard/ }).click();
    await expect.poll(() => sqlJson<{ status: string }>(`select status from public.pm_onboarding_requests where participant_name = 'Erin Extracted'`)[0]?.status, { timeout: 30_000 }).not.toBe("pending");
    await settle(page);
    await snap(page, info, "prtcas-pm-onboarding-confirmed");
    const [c] = sqlJson<{ id: string }>(`select client_id id from public.pm_onboarding_requests where participant_name = 'Erin Extracted'`);
    expect(c?.id, "client record created/linked by the confirmation").toBeTruthy();
    await page.context().close();
  });

  test("invoice intake: a provider's invoice photo is read, checked and entered; claims, statements, remittance", async ({ browser }, info) => {
    test.setTimeout(5 * 60_000);
    const page = await rolePage(browser, "pmUser");
    const watch = new PageWatch(page);
    await checkPage(page, watch, info, "/entity?s=invoices", "pm-invoice-intake", { expectPath: "/entity" });
    await expect(page.getByText(/Email intake isn’t switched on/)).toBeVisible();
    await page.locator("#pm-invoice-file").setInputFiles({ name: "e2e-therapy-invoice.png", mimeType: "image/png", buffer: tinyPng() });
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: /Invoice received|read from the document/ }).first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => sqlJson<{ s: string }>(`select extraction_status s from public.pm_invoice_intake order by created_at desc limit 1`)[0]?.s, { timeout: 30_000 }).toMatch(/ok|done|extracted/);
    await page.reload();
    await settle(page);
    await snap(page, info, "pm-invoice-received");
    const [intake] = sqlJson<{ invoice_number: string; total: number; provider_name: string }>(`select invoice_number, total, provider_name from public.pm_invoice_intake order by created_at desc limit 1`);
    expect(intake?.invoice_number, "stub reader's invoice number stored").toBe("E2E-INV-001");
    await expect(page.getByText(/over cap/)).toBeVisible();
    await page.getByRole("button", { name: /Add to claims board|Review flagged/ }).first().click();
    const dlg = page.getByRole("dialog");
    await expect(dlg.getByText("Check the invoice before entering it")).toBeVisible();
    await snap(page, info, "pm-invoice-check");
    const participant = dlg.getByRole("combobox").first();
    if (await participant.isVisible().catch(() => false) && !/Erin/.test(await participant.innerText())) {
      await participant.click();
      await page.getByRole("option", { name: /Erin Extracted/ }).first().click();
    }
    await dlg.getByRole("button", { name: "Enter invoice" }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toBeVisible();
    await snap(page, info, "pm-invoice-entered");
    await expect.poll(() => sqlJson<{ id: string | null }>(`select invoice_id id from public.pm_invoice_intake where invoice_number = 'E2E-INV-001' order by created_at desc limit 1`)[0]?.id ?? null, { timeout: 20_000 }).not.toBeNull();

    await page.goto("/entity?s=claims");
    await settle(page);
    await snap(page, info, "pm-claims-board");
    await expect(page.getByText(/E2E Therapy Co|E2E-INV-001/).first()).toBeVisible();
    for (const s of ["validation", "submissions", "rejections", "remittance", "risk", "statements"]) {
      await test.step(`section ${s}`, async () => {
        await checkPage(page, watch, info, `/entity?s=${s}`, `pm-${s}`, { expectPath: "/entity" });
      });
    }
    await expect(page.getByText("Erin Extracted").first()).toBeVisible();

    // The provider re-sends the same invoice: the second upload must be called out as a duplicate (the
    // intake has a provider-ABN + invoice-number dedupe index for exactly this), never quietly staged again.
    await page.goto("/entity?s=invoices");
    await settle(page);
    const rowsBefore = Number(sql(`select count(*) from public.pm_invoice_intake where invoice_number = 'E2E-INV-001' or extraction_status = 'pending'`));
    await page.locator("#pm-invoice-file").setInputFiles({ name: "e2e-therapy-invoice-again.png", mimeType: "image/png", buffer: tinyPng(65) });
    const readToast = page.locator("[data-sonner-toast]").filter({ hasText: /read from the document|couldn.t be read|Couldn.t read|isn.t set up|duplicate|already/i }).first();
    await expect(readToast).toBeVisible({ timeout: 45_000 });
    const readSaid = await readToast.innerText();
    await expect.poll(() => Number(sql(`select count(*) from public.pm_invoice_intake where invoice_number = 'E2E-INV-001' or extraction_status = 'pending'`)), { timeout: 20_000 }).toBeGreaterThan(rowsBefore);
    const [second] = sqlJson<{ extraction_status: string; invoice_number: string | null }>(`select extraction_status, invoice_number from public.pm_invoice_intake order by created_at desc limit 1`);
    await page.reload();
    await settle(page);
    const shotDup = await snap(page, info, "pm-invoice-duplicate-upload");
    info.annotations.push({ type: "duplicate-upload", description: JSON.stringify({ toast: readSaid, row: second }) });
    const flagged = await page.getByText(/duplicate of|already (been )?(received|entered|paid|on the claims board)|same invoice|possible duplicate/i).first().isVisible().catch(() => false);
    expect.soft(flagged, `the re-sent invoice E2E-INV-001 should be flagged as a duplicate (reader said "${readSaid}", row ${JSON.stringify(second)}) — ${shotDup}`).toBe(true);
    if (/read from the document/i.test(readSaid)) {
      expect.soft(second?.extraction_status, `reader said "${readSaid}" but nothing was saved on the upload — ${shotDup}`).not.toBe("pending");
    }
    expect(Number(sql(`select count(*) from public.invoices where invoice_number = 'E2E-INV-001' and deleted_at is null`)), "the invoice exists once — never entered twice").toBe(1);
    await page.context().close();
  });
});
