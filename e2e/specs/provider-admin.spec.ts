// Provider / tenant admin (desktop): every sidebar destination, then the main actions end to end.
import { authFile, checkPage, fx, sweepNav, test, expect } from "../support/fixtures";

test.describe("provider tenant admin — navigation sweep", () => {
  test.use({ role: "tenantAdmin" });
  test("every sidebar destination renders healthy", async ({ page, watch }, info) => {
    test.setTimeout(30 * 60_000);
    // /auditor and /worker are other portals (covered by their own specs); /install is the PWA prompt.
    await sweepNav(page, watch, info, "provider-admin", "/dashboard", { exclude: /^\/(auditor|worker|install)$/ });
  });
});

import { apiRpc, sql, sqlJson } from "../support/env";
import { acceptInviteLink } from "../seed/seed";
import { mfaOptIn, mfaOptOut, pinLogin, rolePage, settle, snap } from "../support/fixtures";

test.describe("provider tenant admin — main actions", () => {
  test.use({ role: "tenantAdmin" });

  test("care plan intake: manager approves the staged chain", async ({ page, watch }, info) => {
    const f = fx() as any;
    await checkPage(page, watch, info, "/ops/care-plan", "provider-care-plan-intake", { expectText: "E2E Sam Second" });
    expect(sql(`select review_status from public.care_plans where id = '${f.carePlan2}'`)).toBe("pending_review");
    await page.getByRole("button", { name: "Approve chain & run" }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toBeVisible();
    await settle(page);
    await snap(page, info, "provider-care-plan-approved");
    expect(sql(`select review_status from public.care_plans where id = '${f.carePlan2}'`), "plan activated by the manager").toBe("active");
    expect(Number(sql(`select count(*) from public.service_agreements where care_plan_id = '${f.carePlan2}'`)), "agreement drafted from the plan").toBeGreaterThan(0);
  });

  test("registers: agreements, plan reviews and capacity show the fixture data", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/ops/agreements", "provider-agreements-register", { expectText: "E2E Pat Participant" });
    await checkPage(page, watch, info, "/ops/reviews", "provider-plan-reviews", { expectText: "E2E Pat Participant" });
    await checkPage(page, watch, info, "/ops/capacity", "provider-capacity", { expectText: "E2E Wendy Worker" });
  });

  test("roster builder: flags shown and the week publishes", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/ops/roster", "provider-roster-builder", { expectText: /E2E Wendy Worker/ });
    await expect(page.getByText(/Sunday rate|OK|blocking|warnings/).first()).toBeVisible();
    await page.getByRole("button", { name: "Publish roster" }).click();
    const t = page.locator("[data-sonner-toast]").first();
    await expect(t).toBeVisible();
    await snap(page, info, "provider-roster-published");
    expect(await t.getAttribute("data-type"), `publish result: ${await t.innerText()}`).not.toBe("error");
  });

  test("portals: invite a client, suspend/reactivate and remove family access", async ({ page, watch }, info) => {
    const f = fx() as any;
    await checkPage(page, watch, info, "/portals", "provider-portals");
    // Client portal → invite Sam (has an email, no login yet).
    await page.getByRole("tab", { name: "Client portal" }).or(page.getByRole("button", { name: "Client portal" })).first().click();
    await settle(page);
    const sam = page.locator("tr", { hasText: "E2E Sam Second" });
    await sam.getByRole("button", { name: "Invite" }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(/Portal invite sent/);
    expect(Number(sql(`select count(*) from auth.users where email = 'sam.second@e2e.test'`)), "invited login created").toBe(1);
    await snap(page, info, "provider-portals-client-invited");

    // Family portal → suspend + reactivate Ben.
    await page.getByRole("tab", { name: "Family portal" }).or(page.getByRole("button", { name: "Family portal" })).first().click();
    await settle(page);
    const ben = page.locator("tr", { hasText: "E2E Ben Careonly" });
    await ben.getByRole("button", { name: "Suspend" }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toBeVisible();
    await expect(ben.getByRole("button", { name: "Reactivate" })).toBeVisible();
    await snap(page, info, "provider-portals-family-suspended");
    await ben.getByRole("button", { name: "Reactivate" }).click();
    await expect(ben.getByRole("button", { name: "Suspend" })).toBeVisible();
    expect(sql(`select is_active from public.family_portal_users where id = '${f.familyCareId}'`)).toBe("t");

    // Client portal: Sam accepts the invite (mail link), then staff suspend, reactivate and remove access.
    await acceptInviteLink("sam.second@e2e.test");
    await page.reload();
    await page.getByRole("tab", { name: "Client portal" }).or(page.getByRole("button", { name: "Client portal" })).first().click();
    await settle(page);
    const samRow = page.locator("tr", { hasText: "E2E Sam Second" });
    await samRow.getByRole("button", { name: "Suspend" }).click();
    await expect(samRow.getByRole("button", { name: "Reactivate" })).toBeVisible();
    await snap(page, info, "provider-portals-client-suspended");
    await samRow.getByRole("button", { name: "Reactivate" }).click();
    await expect(samRow.getByRole("button", { name: "Suspend" })).toBeVisible();
    await samRow.getByRole("button", { name: "Remove" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove access" }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toBeVisible();
    await settle(page);
    await snap(page, info, "provider-portals-client-removed");
    expect(sql(`select coalesce(user_id::text, '') from public.clients where id = '${f.client2Id}'`), "client portal login unlinked").toBe("");
  });

  test("email domain: SES unconfigured is stated and no domain can be added", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/settings/email-domain", "provider-email-domain", { expectText: "Amazon SES is not configured" });
    const add = page.getByRole("button", { name: "Add domain" });
    if (await add.isEnabled()) {
      await page.getByLabel(/^Domain/).fill("e2e-harbour.example.com").catch(() => undefined);
      await add.click();
      await expect(page.locator("[data-sonner-toast][data-type=error], [role=alert]").first()).toBeVisible();
    }
    expect(Number(sql(`select count(*) from public.tenant_email_domains where tenant_id = '${fx().tenantId}'`))).toBe(0);
  });
});

test.describe("Tier 2: bank change needs MFA and two different approvers", () => {
  test("worker requests, admin 1 (aal2) approves 1 of 2, admin 2 (aal2) approves 2 of 2", async ({ browser }, info) => {
    const f = fx() as any;
    // 1) Worker 2 sends new bank details from the phone app.
    const { defaultBrowserType: _d, ...iphone } = (await import("@playwright/test")).devices["iPhone 14"];
    const ph = await (await browser.newContext({ ...iphone, bypassCSP: true, serviceWorkers: "block" })).newPage();
    await pinLogin(ph, f.emails.worker2, f.pins.w2);
    await ph.goto("/m/profile");
    await settle(ph);
    await ph.getByText("Bank & super", { exact: true }).first().click();
    await settle(ph);
    await ph.getByRole("button", { name: "Change bank" }).click();
    await ph.locator("#wm-accname").fill("E2E Will Worker");
    await ph.locator("#wm-bsb").fill("062-111");
    await ph.locator("#wm-acc").fill("98765432");
    await ph.getByRole("button", { name: "Send bank details" }).click();
    await expect(ph.locator("[data-sonner-toast]").first()).toBeVisible();
    await snap(ph, info, "tier2-worker-bank-change-sent");
    await ph.close();
    const req = () => sqlJson<{ id: string; status: string; first_approved_by: string | null }>(`select id, status, first_approved_by from public.profile_change_requests where employee_id = '${f.workers.w2}' and field_section = 'bank' order by created_at desc limit 1`)[0];
    expect(req()?.status, "bank change request pending").toBe("pending");

    // 2) Admin 1 without MFA → refused with an error; after step-up → first approval.
    const a1 = await rolePage(browser, "tenantAdmin");
    await a1.goto("/admin/profile-change-approvals");
    await settle(a1);
    const row1 = a1.locator("tr", { hasText: "E2E Will Worker" });
    await row1.getByRole("button", { name: /Approve/ }).click();
    await expect(a1.locator("[data-sonner-toast][data-type=error]").first()).toBeVisible();
    await snap(a1, info, "tier2-admin1-refused-without-mfa");
    expect(req().first_approved_by).toBeNull();
    // The step-up prompt routes an opted-out user to Settings → Security: turning MFA on with a code
    // verifies this session (aal2) — the real path a Tier 2 approver takes.
    await expect(a1.getByRole("link", { name: "Verify with MFA" })).toBeVisible();
    await mfaOptIn(a1, f.tenantAdminTotp);
    expect(sql(`select enabled from public.user_mfa_settings where user_id = (select id from auth.users where email = '${f.emails.tenantAdmin}')`), "MFA opt-in recorded").toBe("t");
    await a1.goto("/admin/profile-change-approvals");
    await settle(a1);
    await a1.locator("tr", { hasText: "E2E Will Worker" }).getByRole("button", { name: /Approve \(1 of 2\)|Approve/ }).click();
    await expect(a1.locator("tr", { hasText: "E2E Will Worker" }).getByText(/awaiting second approver/)).toBeVisible();
    await snap(a1, info, "tier2-admin1-first-approval");
    expect(req().first_approved_by, "first approval recorded").not.toBeNull();
    await expect(a1.locator("tr", { hasText: "E2E Will Worker" }).getByRole("button", { name: "Waiting for 2nd approver" })).toBeDisabled();

    // 3) Admin 2 (different Tier 2 user) with MFA → approved, cooling-off starts.
    const a2 = await rolePage(browser, "tenantAdmin2");
    await mfaOptIn(a2, f.tenantAdmin2Totp);
    await a2.goto("/admin/profile-change-approvals");
    await settle(a2);
    await a2.locator("tr", { hasText: "E2E Will Worker" }).getByRole("button", { name: /Approve \(2 of 2\)/ }).click();
    await expect(a2.locator("[data-sonner-toast]").first()).toContainText(/cooling-off|Approved/);
    await snap(a2, info, "tier2-admin2-second-approval");
    expect(req().status, "approved after two Tier 2 approvals").toBe("approved");
    // MFA opt-out (Settings → Security → Turn off, with a code) — leaves the fixtures as they were.
    await mfaOptOut(a2, f.tenantAdmin2Totp);
    await mfaOptOut(a1, f.tenantAdminTotp);
    expect(sql(`select enabled from public.user_mfa_settings where user_id = (select id from auth.users where email = '${f.emails.tenantAdmin}')`), "MFA opt-out recorded").toBe("f");
  });
});
