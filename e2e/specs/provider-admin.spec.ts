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
    // The chain also invites the client (email on file) to the client portal.
    const result = (await page.locator("[data-sonner-toast]").allInnerTexts()).join(" | ");
    info.annotations.push({ type: "intake-result", description: result });
    await expect.poll(() => Number(sql(`select count(*) from auth.users where email = 'sam.second@e2e.test'`)), { message: `client portal invite sent by the chain (${result})`, timeout: 15_000 }).toBe(1);
    // BUG #14: nothing ever classifies the engagement, so bill_completed_shift answers no_classification for
    // every shift of this plan (the seed classifies Pat's plan through the RPC to be able to test billing).
    expect.soft(Number(sql(`select count(*) from public.engagement_classifications where care_plan_id = '${f.carePlan2}'`)), "an approved plan has an engagement classification (else its shifts can never be billed)").toBeGreaterThan(0);
  });

  test("registers: agreements, plan reviews and capacity show the fixture data", async ({ page, watch }, info) => {
    // BUG #3: onboarding said "Demo workspace ready", but the demo seed's shifts were all refused.
    await checkPage(page, watch, info, "/dashboard", "provider-dashboard-demo-banner");
    const banner = (await page.locator("div", { hasText: /Demo mode active/ }).filter({ hasText: /shifts/ }).last().innerText().catch(() => "")).replace(/\s+/g, " ");
    info.annotations.push({ type: "demo-banner", description: banner });
    if (banner) expect.soft(banner, "the demo workspace the onboarding reported as ready has shifts and invoices").not.toMatch(/· 0 shifts · 0 invoices/);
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
    // Client portal → Sam (has an email). Approving Sam's care plan (intake chain) already invites the
    // client; when that has happened the row shows the login, otherwise staff invite from here.
    await page.getByRole("tab", { name: "Client portal" }).or(page.getByRole("button", { name: "Client portal" })).first().click();
    await settle(page);
    const sam = page.locator("tr", { hasText: "E2E Sam Second" });
    await expect(sam.getByRole("button", { name: /^(Invite|Suspend|Resend)/ }).first()).toBeVisible();
    if (await sam.getByRole("button", { name: "Invite", exact: true }).isVisible()) {
      await sam.getByRole("button", { name: "Invite", exact: true }).click();
      await expect(page.locator("[data-sonner-toast]").first()).toContainText(/Portal invite sent/);
    } else {
      info.annotations.push({ type: "client-portal", description: `Sam already invited by the care-plan approval chain: ${(await sam.innerText()).replace(/\s+/g, " ")}` });
    }
    expect(Number(sql(`select count(*) from auth.users where email = 'sam.second@e2e.test'`)), "client portal login exists").toBe(1);
    await snap(page, info, "provider-portals-client-invited");

    // Family portal → suspend + reactivate Ben.
    await page.getByRole("tab", { name: "Family portal" }).or(page.getByRole("button", { name: "Family portal" })).first().click();
    await settle(page);
    // BUG #10: full access (budget, statements, agreement) must be distinguishable from care-only access.
    const karenRow = (await page.locator("tr", { hasText: "E2E Karen" }).first().innerText()).replace(/\s+/g, " ");
    const benRow = (await page.locator("tr", { hasText: "E2E Ben Careonly" }).first().innerText()).replace(/\s+/g, " ");
    expect.soft(karenRow, `family portal: Karen's full access isn't shown (care-only Ben reads "${benRow}")`).toMatch(/full access|budget|statement/i);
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

test.describe("provider tenant admin — finance, data and communications", () => {
  test.use({ role: "tenantAdmin" });

  test("data migration: shifts CSV dry-run reports per-row errors, then commits only valid rows", async ({ page, watch }, info) => {
    const f = fx() as any;
    const d = new Date(Date.now() + 9 * 86400_000);
    const iso = (x: Date) => x.toISOString().slice(0, 10);
    const csv = [
      "client,worker,shift_date,start_time,end_time,notes",
      `E2E Pat Participant,E2E Wendy Worker,${iso(d)},08:00,10:00,E2E import row 1`,
      `E2E Sam Second,E2E Will Worker,${iso(new Date(d.getTime() + 86400_000))},14:00,16:00,E2E import row 2`,
      `Nobody Known,E2E Will Worker,${iso(d)},09:00,10:00,E2E import bad client`,
    ].join("\n");
    await checkPage(page, watch, info, "/data-migration", "provider-data-migration");
    await page.getByRole("tab", { name: "Shifts" }).click();
    await page.locator('input[type=file][aria-label="Shifts CSV file"]').setInputFiles({ name: "e2e-shifts.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await page.getByRole("button", { name: "Check every row" }).click();
    await expect(page.getByText("Dry run — nothing has been imported yet")).toBeVisible();
    await snap(page, info, "provider-data-migration-dry-run");
    expect(Number(sql(`select count(*) from public.client_shifts where notes like 'E2E import%'`)), "dry run imports nothing").toBe(0);
    await page.getByRole("button", { name: /Import the 2 ready rows, skip 1/ }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(/Imported 2 shifts/);
    await snap(page, info, "provider-data-migration-committed");
    expect(Number(sql(`select count(*) from public.client_shifts where notes like 'E2E import row%' and tenant_id = '${f.tenantId}'`))).toBe(2);
  });

  test("invoices: completed shifts bill into one weekly invoice per participant", async ({ page, watch }, info) => {
    const f = fx() as any;
    await checkPage(page, watch, info, "/finance", "provider-finance");
    // BUG #12: with no invoices yet the tab bar (and "From Shifts") is not rendered at all.
    const fromShifts = page.getByRole("tab", { name: "From Shifts" });
    const tabVisible = await fromShifts.isVisible().catch(() => false);
    expect.soft(tabVisible, "Finance → From Shifts must be reachable before the first invoice exists").toBe(true);
    if (tabVisible) {
      await fromShifts.click();
      await settle(page);
      await snap(page, info, "provider-finance-from-shifts");
      const rows = page.locator("tr", { hasText: "E2E Pat Participant" }).filter({ has: page.getByRole("checkbox") });
      for (let i = 0; i < await rows.count(); i++) await rows.nth(i).getByRole("checkbox").check();
      await page.getByRole("button", { name: /^Generate \(\d+\)/ }).click();
      await page.getByRole("button", { name: "Generate Invoices" }).click();
      await expect(page.locator("[data-sonner-toast]").first()).toBeVisible();
    } else {
      // Same server path the tab uses (bill_selected_shifts), as the tenant admin.
      const ids = [f.shifts.past1, f.shifts.past2, f.shifts.lastMonth];
      const r = await apiRpc<{ billed: number; not_billed: number }>(f.emails.tenantAdmin, "bill_selected_shifts", { _shift_ids: ids });
      info.annotations.push({ type: "bill_selected_shifts", description: JSON.stringify(r) });
      await page.reload();
      await settle(page);
      await expect(page.getByRole("tab", { name: "From Shifts" })).toBeVisible();
    }
    await snap(page, info, "provider-finance-invoices-generated");
    const weeks = sqlJson<{ week: string; lines: number }>(`select i.billing_week_start::text week, (select count(*)::int from public.invoice_line_items li where li.invoice_id = i.id) lines
      from public.invoices i where i.tenant_id = '${f.tenantId}' and i.source_type = 'participant_week' and i.billing_client_id = '${f.clientId}' and i.deleted_at is null`);
    expect(weeks.length, "participant_week invoices created").toBeGreaterThan(0);
    const byWeek = new Map<string, number>();
    for (const w of weeks) byWeek.set(w.week, (byWeek.get(w.week) ?? 0) + 1);
    expect([...byWeek.values()].every((n) => n === 1), `one invoice per participant-week: ${JSON.stringify(weeks)}`).toBe(true);
    await checkPage(page, watch, info, "/ops/costing", "provider-costing");
  });

  test("payroll: SCHADS award cutover (confirm every worker), then a dry run and a draft pay run", async ({ page, watch }, info) => {
    test.setTimeout(6 * 60_000);
    await checkPage(page, watch, info, "/payroll", "provider-payroll");
    await page.getByRole("tab", { name: "Award Cutover" }).click();
    await settle(page);
    await snap(page, info, "provider-payroll-award-cutover");
    for (let i = 0; i < 20; i++) {
      const confirm = page.getByRole("button", { name: "Confirm", exact: true }).and(page.locator(":enabled")).first();
      if (!(await confirm.isVisible().catch(() => false))) break;
      await confirm.click();
      await settle(page);
    }
    const cut = page.getByRole("button", { name: "Cut over to award rates" });
    if (await cut.isEnabled().catch(() => false)) {
      await cut.click();
      await page.getByRole("button", { name: /Confirm cutover/ }).click();
      await expect(page.locator("[data-sonner-toast]").filter({ hasText: /Cut over to award rates/ })).toBeVisible();
      await snap(page, info, "provider-payroll-cutover-done");
    } else {
      await snap(page, info, "provider-payroll-cutover-blocked");
      expect.soft(false, "award cutover could not be enabled (unconfirmable worker classifications)").toBe(true);
    }
    await page.goto("/payroll");
    await settle(page);
    await page.getByRole("button", { name: "Generate Payroll Run" }).click();
    await settle(page);
    await snap(page, info, "provider-payroll-generate-dialog");
    // Dry run first (nothing saved), then create the draft run for the last 14 days.
    const dlg = page.getByRole("dialog");
    const dates = dlg.locator("input[type=date]");
    const end = new Date(); const start = new Date(Date.now() - 13 * 86400_000);
    await dates.nth(0).fill(start.toISOString().slice(0, 10));
    await dates.nth(1).fill(end.toISOString().slice(0, 10));
    const before = Number(sql(`select count(*) from public.payroll_runs where tenant_id = '${fx().tenantId}'`));
    await dlg.getByRole("button", { name: /Preview \(dry run/ }).click();
    await settle(page);
    await snap(page, info, "provider-payroll-dry-run");
    // BUG #13: the block message tells the user to "re-run with allowLegacyRates", an option they can't set.
    const payrollSaid = (await page.locator("[data-sonner-toast], [role=alert]").allInnerTexts()).join(" | ");
    expect.soft(payrollSaid, "payroll messages don't name internal options").not.toMatch(/allowLegacyRates/);
    expect(Number(sql(`select count(*) from public.payroll_runs where tenant_id = '${fx().tenantId}'`)), "dry run saves nothing").toBe(before);
    const create = dlg.getByRole("button", { name: /Create payroll run/ });
    if (await create.isEnabled()) {
      await create.click();
      const t = page.locator("[data-sonner-toast]").first();
      await expect(t).toBeVisible();
      info.annotations.push({ type: "payroll", description: await t.innerText() });
      expect(Number(sql(`select count(*) from public.payroll_runs where tenant_id = '${fx().tenantId}'`)), "draft payroll run created").toBe(before + 1);
    } else {
      info.annotations.push({ type: "payroll", description: "dry run had no entries — Create stayed disabled" });
      expect.soft(false, "payroll dry run found no pay for completed shifts in the period").toBe(true);
    }
    await snap(page, info, "provider-payroll-generated");
    await checkPage(page, watch, info, "/timesheets", "provider-timesheets");
    await checkPage(page, watch, info, "/admin/timesheet-approvals", "provider-timesheet-approvals");
  });

  test("helpdesk: log a request for a participant", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/helpdesk", "provider-helpdesk");
    await page.getByRole("button", { name: "+ Log a request" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.locator("#hd-who").fill("E2E Pat");
    await dlg.getByText("E2E Pat Participant").first().click();
    await dlg.locator("#hd-subject").fill("E2E: participant called about a missed visit");
    await dlg.locator("#hd-desc").fill("E2E: Pat said the Tuesday visit didn't happen.");
    await dlg.getByRole("button", { name: /log|save|create/i }).last().click();
    await expect(page.locator("[data-sonner-toast]").first()).toBeVisible();
    await expect(page.getByText("E2E: participant called about a missed visit").first()).toBeVisible();
    await snap(page, info, "provider-helpdesk-logged");
    expect(Number(sql(`select count(*) from public.helpdesk_tickets where subject = 'E2E: participant called about a missed visit'`))).toBe(1);
  });

  test("team chat: join #general and post a message", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/discuss", "provider-team-chat");
    await page.getByRole("button", { name: "Join" }).click().catch(() => undefined);
    const msg = `E2E hello team ${Date.now()}`;
    await page.getByRole("textbox").last().fill(msg);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText(msg)).toBeVisible();
    await snap(page, info, "provider-team-chat-sent");
  });

  test("knowledge base: write and publish an article", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/knowledge-base", "provider-knowledge-base");
    await page.getByRole("button", { name: "+ New article" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.locator("#kb-title").fill("E2E Medication handover procedure");
    await dlg.locator("#kb-body").fill("E2E: always sign the medication chart at handover.");
    await dlg.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(/Draft saved|Saved/);
    await page.getByRole("button", { name: "Publish" }).click();
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: /Published/ })).toBeVisible();
    await snap(page, info, "provider-kb-published");
  });

  test("email campaigns: draft and send — honest about delivery without SES", async ({ page, watch }, info) => {
    await checkPage(page, watch, info, "/email-marketing", "provider-email-campaigns");
    await page.getByRole("button", { name: "New campaign" }).first().click();
    const dlg = page.getByRole("dialog");
    await dlg.locator("#ec-name").fill("E2E October newsletter");
    await dlg.locator("#ec-subject").fill("E2E: what's new this month");
    await dlg.locator("#ec-body").fill("<p>E2E newsletter body</p>");
    await dlg.getByRole("checkbox").first().check();
    await dlg.getByRole("button", { name: "Save draft" }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(/saved as a draft/);
    const row = page.locator("tr", { hasText: "E2E October newsletter" });
    await row.getByRole("button", { name: "Send now" }).click();
    await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: /Send/ }).last().click();
    const t = page.locator("[data-sonner-toast]").first();
    await expect(t).toBeVisible();
    await snap(page, info, "provider-campaign-send");
    const sent = await t.innerText();
    info.annotations.push({ type: "campaign-send", description: sent });
    // BUG #11: with SES not configured nothing is delivered — the result must say so, not "Queued N emails".
    const warned = await page.getByText(/not (be )?delivered|isn.t set up|not configured|no email is being delivered/i).first().isVisible().catch(() => false);
    expect.soft(warned, `campaign send with SES unconfigured said "${sent}" and no delivery warning`).toBe(true);
  });

  test("help assistant widget: guides answer, and the AI stub answers free questions", async ({ page }, info) => {
    await page.goto("/dashboard");
    await settle(page);
    await page.getByRole("button", { name: "Open the help assistant" }).click();
    await snap(page, info, "provider-help-assistant-open");
    await page.getByPlaceholder("How do I…?").fill("How do I approve a timesheet?");
    await page.getByRole("button", { name: "Ask" }).click();
    await settle(page);
    await snap(page, info, "provider-help-assistant-answer");
    await expect(page.getByText(/Take me there|I don't have a guide|E2E stub answer/).first()).toBeVisible();
  });
});
