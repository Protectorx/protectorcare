// Participant (/m/p) and family (/m/f) phone portals at iPhone 14 size. One file (run in order) because
// the participant and the legal nominee sign versions of the same service agreement.
import type { Page } from "@playwright/test";
import { checkPage, fx, settle, snap, test, expect } from "../support/fixtures";
import { apiRpc, sql, sqlJson } from "../support/env";

const lastMonth = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth() - 1, 1).toISOString().slice(0, 7);
};

/** Phone sign-in through /m/login ("one login for everyone"). Each test signs in afresh: the phone
 *  app rotates the refresh token at start-up (offline sync), so a shared saved session would be revoked. */
async function phoneLogin(page: Page, email: string, home: RegExp) {
  await page.goto("/m/login");
  await page.locator("#wm-email").fill(email);
  await page.locator("#wm-pw").fill(fx().password);
  await page.getByRole("button", { name: /^Sign in$/ }).click();
  await page.waitForURL(home, { timeout: 30_000 });
  await settle(page);
}

async function bottomTabs(page: Page) {
  return page.locator("nav a[href^='/m/'], [role=navigation] a[href^='/m/']").evaluateAll((els) => els.map((e) => e.getAttribute("href")!));
}

// Not serial: a recorded bug (soft assertion) must not skip the rest. Tests in a file still run in order.

test.describe("participant phone portal", () => {
  test.beforeEach(async ({ page }) => { await phoneLogin(page, fx().emails.participant, /\/m\/(p|consent)/); });

  test("every tab and page renders", async ({ page, watch }, info) => {
    for (const p of ["/m/p", "/m/p/notes", "/m/p/budget", "/m/p/messages", "/m/p/plan", "/m/p/docs", "/m/p/speak", "/m/p/help", "/m/inbox", "/m/me"]) {
      await test.step(p, async () => { await checkPage(page, watch, info, p, `participant${p}`); });
    }
    await page.goto("/m/p/plan");
    await settle(page);
    await expect(page.getByText("Build confidence using public transport")).toBeVisible();
    await expect(page.getByText("Join a weekly community group")).toBeVisible();
  });

  test("agreement: preferred name is refused, legal name signs", async ({ page }, info) => {
    const f = fx() as any;
    await page.goto("/m/p/agreement");
    await settle(page);
    // BUG #8: every line is priced "$0.00" while the total shown is the plan budget, not the sum of the lines.
    const zeroLines = await page.getByText(/\/h · \$0\.00/).count();
    const shotAg = await snap(page, info, "participant-agreement-before-signing");
    expect.soft(zeroLines, `agreement offered for signature prices ${zeroLines} line(s) at $0.00 — ${shotAg}`).toBe(0);
    await page.locator("#sa-name").fill("Pat");
    await page.getByRole("checkbox").or(page.locator("input[type=checkbox]")).first().check().catch(async () => {
      await page.getByText(/I have read this service agreement/).click();
    });
    await page.getByRole("button", { name: "Sign the agreement" }).click();
    await settle(page);
    await snap(page, info, "participant-agreement-preferred-name-refused");
    const accepted = () => sqlJson<{ n: number }>(`select count(*)::int n from public.service_agreement_acceptances where agreement_id = '${f.agreementId}'`)[0].n;
    expect(accepted(), "a preferred name must not sign the agreement").toBe(0);
    // The refusal is shown as an error (toast or inline), never silently.
    const refusal = page.locator("[data-sonner-toast][data-type=error]").or(page.getByRole("alert")).first();
    await expect(refusal).toBeVisible();
    info.annotations.push({ type: "refusal", description: await refusal.innerText() });
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });

    await page.locator("#sa-name").fill("E2E Pat Participant");
    await page.getByRole("button", { name: "Sign the agreement" }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(/Signed/);
    await snap(page, info, "participant-agreement-signed");
    expect(accepted(), "acceptance recorded").toBe(1);
    expect(sql(`select status from public.service_agreements where id = '${f.agreementId}'`)).toBe("signed");
  });

  test("budget → last month's statement → print sheet and email resend", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/m/p/budget", "participant-budget");
    const month = lastMonth();
    await checkPage(page, watch, info, `/m/p/statement/${month}`, "participant-statement", { expectPath: `/m/p/statement/${month}` });
    await expect(page.getByText("No completed services this month.")).toHaveCount(0);
    await page.getByRole("button", { name: /Print or save as PDF/ }).click();
    const frame = page.locator('iframe[title="Print preview"]');
    await expect(frame).toHaveCount(1);
    expect(await frame.getAttribute("srcdoc"), "statement print sheet names the participant").toContain("E2E Pat Participant");
    watch.reset();
    await page.getByRole("button", { name: /Email it to me/ }).click();
    const toast = page.locator("[data-sonner-toast]").first();
    await expect(toast).toBeVisible();
    await snap(page, info, "participant-statement-resend");
    // SES is not configured locally: the app must not claim the email was sent.
    expect(await toast.innerText(), "statement resend with no email delivery configured must say so").toMatch(/email isn’t set up|another way/);
  });

  test("documents: ask for a copy", async ({ page }, info) => {
    await page.goto("/m/p/docs");
    await settle(page);
    await page.getByRole("button", { name: "Ask for a document" }).click();
    await page.getByRole("radio").first().click();
    await page.locator("#doc-note").fill("E2E: copy of my service agreement please");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(/Sent/);
    await snap(page, info, "participant-doc-request");
    const n = sqlJson<{ n: number }>(`select count(*)::int n from public.portal_requests where message ilike '%E2E: copy%' or payload::text ilike '%E2E: copy%'`)[0]?.n ?? 0;
    expect(n, "document request saved").toBeGreaterThan(0);
  });

  test("settings: nominate a family member and change a contact's sharing", async ({ page }, info) => {
    const f = fx();
    await page.goto("/m/me");
    await settle(page);
    await page.getByRole("button", { name: "Nominate a family member or carer" }).click();
    await page.locator("#nom-name").fill("E2E Nora Nominated");
    await page.locator("#nom-email").fill(`nora.${Date.now()}@e2e.test`);
    await page.locator("#nom-rel").fill("Aunt");
    await page.getByRole("button", { name: "Nominate" }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(/Sent/);
    await snap(page, info, "participant-nominate");
    const [nom] = sqlJson<{ approval_status: string }>(`select approval_status from public.family_portal_users where name = 'E2E Nora Nominated' order by created_at desc limit 1`);
    expect(nom, "nomination recorded (family_portal_users)").toBeTruthy();

    // Ben is care-only; give full access, check the DB, then put it back.
    const scope = () => sql(`select access_scope from public.family_portal_users where id = '${f.familyCareId}'`);
    const ben = page.locator("div", { hasText: "E2E Ben Careonly" }).filter({ has: page.getByRole("radio", { name: "Full access" }) }).last();
    await ben.getByRole("radio", { name: "Full access" }).click();
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Full access saved" })).toBeVisible();
    expect(scope()).toBe("full");
    await ben.getByRole("radio", { name: "Care updates only" }).click();
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Care updates only saved" })).toBeVisible();
    expect(scope()).toBe("care");
  });
});

test.describe("family phone portal — full access vs care only", () => {
  test("full-access family sees budget and statements; nominee signs a new agreement version", async ({ browser }, info) => {
    const f = fx() as any;
    const ctx = await browser.newContext({ ...info.project.use } as any);
    const page = await ctx.newPage();
    await phoneLogin(page, f.emails.familyFull, /\/m\/f/);
    const watch = new (await import("../support/fixtures")).PageWatch(page);
    for (const p of ["/m/f", "/m/f/notes", "/m/f/budget", "/m/f/messages", "/m/f/plan", "/m/f/docs", "/m/me"]) {
      await test.step(p, async () => { await checkPage(page, watch, info, p, `family-full${p}`); });
    }
    expect(await bottomTabs(page)).toContain("/m/f/budget");
    await checkPage(page, watch, info, `/m/f/statement/${lastMonth()}`, "family-full-statement", { expectPath: `/m/f/statement/${lastMonth()}` });

    // Staff issue a variation (the participant already signed v1) so the nominee has something to sign.
    const v2 = await apiRpc<string>(f.emails.manager, "create_service_agreement_variation", { _agreement_id: f.agreementId, _reason: "E2E variation for nominee signing" });
    await apiRpc(f.emails.manager, "send_service_agreement", { _agreement_id: v2 });
    await page.goto("/m/f/agreement");
    await settle(page);
    if (await page.getByRole("button", { name: "Sign the agreement" }).isVisible().catch(() => false)) {
      await page.locator("#sa-name").fill("Karen Anne Fullaccess");
      await page.getByText(/I have read this service agreement/).click();
      await page.getByRole("button", { name: "Sign the agreement" }).click();
      await expect(page.locator("[data-sonner-toast]").first()).toContainText(/Signed/);
      await snap(page, info, "family-nominee-signed");
      const [acc] = sqlJson<{ role: string; on_behalf_of_name: string }>(`select accepted_role role, on_behalf_of_name from public.service_agreement_acceptances x join public.service_agreements a on a.id = x.agreement_id where a.client_id = '${f.clientId}' order by x.accepted_at desc limit 1`);
      expect(acc.role).toBe("nominee");
    } else {
      await snap(page, info, "family-nominee-nothing-to-sign");
      expect.soft(false, "a sent variation should be signable by the legal nominee").toBe(true);
    }
    await ctx.close();
  });

  test("care-only family has no budget, statements or agreement", async ({ browser }, info) => {
    const ctx = await browser.newContext({ ...info.project.use } as any);
    const page = await ctx.newPage();
    await phoneLogin(page, fx().emails.familyCare, /\/m\/f/);
    const watch = new (await import("../support/fixtures")).PageWatch(page);
    for (const p of ["/m/f", "/m/f/notes", "/m/f/messages", "/m/f/plan", "/m/me"]) {
      await test.step(p, async () => { await checkPage(page, watch, info, p, `family-care${p}`); });
    }
    expect(await bottomTabs(page)).not.toContain("/m/f/budget");
    await page.goto("/m/f/budget");
    await settle(page);
    expect(new URL(page.url()).pathname, "care-only family is turned away from Budget").toBe("/m/f");
    await page.goto("/m/f/agreement");
    await settle(page);
    await expect(page.getByText(/shared with family contacts who have full access/)).toBeVisible();
    await page.goto(`/m/f/statement/${lastMonth()}`);
    await settle(page);
    await snap(page, info, "family-care-statement-refused");
    await expect(page.getByText("E2E Pat Participant").and(page.locator("table"))).toHaveCount(0);
    await ctx.close();
  });
});
