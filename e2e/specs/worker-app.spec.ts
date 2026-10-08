// Worker phone app (/m/*) at iPhone 14 size: PIN set-up from an invite, PIN sign-in, Today,
// geofenced check-in → on shift → shift wizard → done, every Work tab, and the other tabs.
import { checkPage, fakeGps, fx, pinLogin, settle, snap, test, expect } from "../support/fixtures";
import { apiRpc, sql, sqlJson } from "../support/env";
import { tinyPng } from "../support/docs";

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
    await fakeGps(page);
    await pinLogin(page, f.emails.worker1, f.pins.w1);
    await snap(page, info, "worker-today");
    await expect(page.getByText(/E2E Pat Participant|Pat/).first()).toBeVisible();
    await page.goto(`/m/shift/${(f as any).shifts.today}/checkin`);
    await settle(page);
    await expect(page.getByText(/You’ve arrived|Ready to check in/)).toBeVisible();
    await snap(page, info, "worker-checkin");
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes("/rpc/worker_mobile_check_in")),
      page.getByRole("button", { name: /^Check in — / }).click(),
    ]);
    const body = await resp.json().catch(() => null);
    await info.attach("check-in-response", { body: JSON.stringify({ status: resp.status(), body }, null, 2), contentType: "application/json" });
    expect(resp.status(), `check-in RPC: ${JSON.stringify(body)}`).toBeLessThan(400);
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(/Checked in|.+/);
    const toast = await page.locator("[data-sonner-toast]").first().innerText();
    expect(toast, `check-in toast (RPC body ${JSON.stringify(body)})`).toMatch(/Checked in/);
    // BUG #7: the app should now show "On shift"; it bounces back to Check in (stale shift cache).
    await page.waitForTimeout(3000);
    await snap(page, info, "worker-after-checkin");
    expect.soft(new URL(page.url()).pathname, "after a successful check-in the worker should be On shift").toMatch(/\/on$/);
    // Continue the real flow from a fresh load of the On shift screen.
    await page.goto(`/m/shift/${(f as any).shifts.today}/on`);
    await settle(page);
    await expect(page.getByText("On shift").first()).toBeVisible();
    await snap(page, info, "worker-on-shift");
    await page.getByRole("button", { name: /Complete shift/ }).first().click();
    await page.waitForURL(/\/complete$/);
    await settle(page);
    await snap(page, info, "worker-complete-1");
    // Walk the wizard: supports → progress note → wellbeing → travel + declaration → submit.
    for (let i = 0; i < 6; i++) {
      const note = page.locator("textarea").first();
      if (await note.isVisible().catch(() => false) && !(await note.inputValue())) {
        await note.fill("E2E progress note: Pat went to the library and chose two books. Mood good, ate lunch.");
      }
      if (await page.getByRole("button", { name: /Submit & check out/ }).isVisible().catch(() => false)) break;
      // Unticked supports need a reason; tick every listed support instead.
      for (const cb of await page.locator("button[role=checkbox][aria-checked=false]").all()) {
        if (!(await page.getByText(/I declare|declare/i).first().isVisible().catch(() => false))) await cb.click().catch(() => undefined);
      }
      await page.getByRole("button", { name: "Next" }).click();
      await settle(page);
    }
    await page.locator("#wm-km").fill("4").catch(() => undefined);
    // The note pre-fill may already tick the declaration; tick it only if Submit is still blocked.
    if (await page.getByRole("button", { name: /Submit & check out/ }).isDisabled()) {
      await page.locator("button[role=checkbox][aria-checked=false]").last().click();
    }
    await snap(page, info, "worker-complete-submit");
    await page.getByRole("button", { name: /Submit & check out/ }).click();
    await page.waitForURL(/\/done$/, { timeout: 30_000 });
    await expect(page.getByText("Shift complete.")).toBeVisible();
    await snap(page, info, "worker-shift-done");
    const [row] = sqlJson<{ status: string; notes: number }>(`select cs.status, (select count(*) from public.client_notes n where n.shift_id = cs.id)::int notes from public.client_shifts cs where cs.id = '${(f as any).shifts.today}'`);
    expect(row.status, "shift status after check-out").toBe("completed");
    expect(row.notes, "progress note saved against the shift").toBeGreaterThan(0);
    expect(watch.serverErrors()).toEqual([]);
  });
});

test.describe("worker phone app — Work hub and profile", () => {
  test.describe.configure({ mode: "serial" });

  test("every Work tab, Messages tabs and Profile sections render", async ({ page, watch }, info) => {
    const f = fx();
    await fakeGps(page);
    await pinLogin(page, f.emails.worker1, f.pins.w1);
    for (const tab of ["offers", "board", "roster", "timesheets", "unav", "leave", "pay", "expenses"]) {
      await test.step(`Work › ${tab}`, async () => {
        await checkPage(page, watch, info, `/m/work?tab=${tab}`, `worker-work-${tab}`, { expectPath: "/m/work" });
      });
    }
    await checkPage(page, watch, info, "/m/messages", "worker-messages", { expectPath: "/m/messages" });
    // BUG #6: a PIN-only worker sees the raw error code "no_account" next to the friendly explanation.
    const leaked = await page.getByText(/no_account/).first().waitFor({ timeout: 8000 }).then(() => true, () => false);
    expect.soft(leaked, `worker Messages shows the raw error code "no_account" — ${await snap(page, info, "worker-messages-raw-error")}`).toBe(false);
    for (const t of ["Team chat", "Knowledge"]) {
      await test.step(`Messages › ${t}`, async () => {
        await page.getByRole("button", { name: t, exact: true }).or(page.getByRole("tab", { name: t })).first().click();
        await settle(page);
        await snap(page, info, `worker-messages-${t}`);
      });
    }
    await checkPage(page, watch, info, "/m/profile", "worker-profile", { expectPath: "/m/profile" });
    for (const sec of ["My details", "Payment summaries", "Bank & super", "Tax declaration", "Emergency contacts", "Qualifications", "Other documents", "Help & how-to"]) {
      await test.step(`Profile › ${sec}`, async () => {
        await page.goto("/m/profile");
        await settle(page);
        await page.getByText(sec, { exact: true }).first().click();
        await settle(page);
        await snap(page, info, `worker-profile-${sec}`);
        expect.soft(watch.serverErrors().map((e) => e.detail), `profile ${sec}`).toEqual([]);
      });
    }
  });

  test("leave request and expense claim are saved", async ({ page }, info) => {
    const f = fx();
    await fakeGps(page);
    await pinLogin(page, f.emails.worker1, f.pins.w1);
    await page.goto("/m/work?tab=leave");
    await settle(page);
    await page.getByRole("button", { name: "+ Request" }).click();
    await page.getByRole("radio").first().click();
    await snap(page, info, "worker-leave-form");
    await page.getByRole("button", { name: "Submit request" }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(/Leave request sent|Saved/);
    const leave = sqlJson<{ n: number }>(`select count(*)::int n from public.leave_requests where employee_id = '${f.workers.w1}'`);
    expect(leave[0].n, "leave_requests row").toBeGreaterThan(0);

    await page.goto("/m/work?tab=expenses");
    await settle(page);
    await page.getByRole("button", { name: "+ Claim" }).click();
    await page.getByRole("radio").first().click();
    await page.locator("#ex-amt").fill("12.50");
    await page.locator("#ex-note").fill("E2E activity entry fee");
    await page.getByRole("button", { name: "Submit claim" }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toBeVisible();
    await snap(page, info, "worker-expense-saved");
    const exp = sqlJson<{ n: number }>(`select count(*)::int n from public.expenses where amount = 12.50 and coalesce(description,'') ilike '%E2E activity%'`);
    expect(exp[0].n, "expense row saved").toBeGreaterThan(0);
  });

  test("shift swap: worker 1 asks, worker 2 accepts", async ({ browser }, info) => {
    const f = fx();
    const a = await browser.newPage();
    await fakeGps(a);
    await pinLogin(a, f.emails.worker1, f.pins.w1);
    await a.goto("/m/work?tab=roster");
    await settle(a);
    // The upcoming shift may fall in next week's view.
    if (!(await a.getByRole("button", { name: "Swap", exact: true }).first().isVisible().catch(() => false))) {
      await a.getByRole("button", { name: /Next week/ }).click();
      await settle(a);
    }
    await a.getByRole("button", { name: "Swap", exact: true }).first().click();
    await a.locator("#sw-who").selectOption({ label: "E2E Will Worker" }).catch(async () => {
      const opts = await a.locator("#sw-who option").allTextContents();
      await a.locator("#sw-who").selectOption({ label: opts.find((o) => /Will/.test(o)) ?? opts[1] });
    });
    await a.locator("#sw-note").fill("E2E: can you cover this one?");
    await snap(a, info, "worker-swap-request");
    await a.getByRole("button", { name: "Send request" }).click();
    await expect(a.getByText(/Swap pending|pending/i).first()).toBeVisible();
    await a.close();

    const b = await browser.newPage();
    await fakeGps(b);
    await pinLogin(b, f.emails.worker2, f.pins.w2);
    await b.goto("/m/work?tab=roster");
    await settle(b);
    await snap(b, info, "worker2-swap-incoming");
    await b.getByRole("button", { name: "Accept", exact: true }).first().click();
    await settle(b);
    await snap(b, info, "worker2-swap-accepted");
    const [sw] = sqlJson<{ status: string }>(`select status from public.shift_swap_requests where shift_id = '${(f as any).shifts.w1Future}' order by created_at desc limit 1`);
    expect(sw?.status, "swap request status after colleague accepts").toMatch(/accepted|approved|awaiting|pending_manager|colleague_accepted/);
    await b.close();
  });
});

test.describe("worker phone app — offers and documents", () => {
  test("a participant's request, approved by the coordinator, is offered to the regular worker who accepts it", async ({ page }, info) => {
    const f = fx() as any;
    // Prerequisites through the portals' own RPCs: the participant asks for extra support, the coordinator approves.
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date(Date.now() + 8 * 86400_000));
    const home = await apiRpc<{ services: string[] }>(f.emails.participant, "mportal_home");
    const service = home.services[0];
    info.annotations.push({ type: "plan-services", description: JSON.stringify(home.services) });
    const req = await apiRpc<{ id: string }>(f.emails.participant, "mportal_request_service", { _service: service ?? "Community access", _date: day, _start: "13:00", _end: "15:00", _note: "E2E: extra outing" });
    // The designated (employee) coordinator can't decide portal requests (report bug #18), so a manager-role
    // coordinator is assigned and approves — the role the phone coordinator portal accepts.
    await apiRpc(f.emails.tenantAdmin, "assign_coordinator", { _client_id: f.clientId, _user_id: sql(`select id from auth.users where email = '${f.emails.manager}'`), _start_date: "2026-07-01", _end_date: null, _notes: "E2E manager coordinator" }).catch((e) => info.annotations.push({ type: "assign-manager-coordinator", description: String(e) }));
    const decided = await apiRpc<{ stage: string; worker: string; shift_id: string }>(f.emails.manager, "mportal_coord_decide_request", { _request_id: req.id, _approve: true, _note: null });
    info.annotations.push({ type: "coordinator-decision", description: JSON.stringify(decided) });
    await fakeGps(page);
    await pinLogin(page, f.emails.worker1, f.pins.w1);
    await page.goto("/m/work?tab=offers");
    await settle(page);
    await snap(page, info, "worker-offer-received");
    // The offer card reads "Fri 16 Oct · 1:00 – 3:00 PM" (other offers may be open at the same time).
    const d = new Date(`${day}T00:00:00Z`);
    const when = `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()]} ${d.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]} · 1:00 – 3:00 PM`;
    const offer = page.locator(".card").filter({ hasText: when }).filter({ has: page.getByRole("button", { name: "Accept", exact: true }) }).first();
    await offer.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(page.getByText(/Accepted — added to Today/).first()).toBeVisible();
    await snap(page, info, "worker-offer-accepted");
    expect(sql(`select coalesce(employee_id::text,'') from public.client_shifts where id = '${decided.shift_id}'`), "shift now rostered to the worker").toBe(f.workers.w1);
    await page.goto("/m/work?tab=board");
    await settle(page);
    await snap(page, info, "worker-job-board");
  });

  test("documents: upload a document from Profile → Other documents", async ({ page }, info) => {
    const f = fx() as any;
    await fakeGps(page);
    await pinLogin(page, f.emails.worker1, f.pins.w1);
    await page.goto("/m/profile");
    await settle(page);
    await page.getByText("Other documents", { exact: true }).first().click();
    await settle(page);
    await page.locator("button.btn-secondary").first().click();
    await page.locator("#od-type").selectOption({ index: 1 });
    await page.locator("#od-name").fill("E2E First aid certificate copy").catch(() => undefined);
    await page.locator("#od-file").setInputFiles({ name: "certificate.png", mimeType: "image/png", buffer: tinyPng() });
    await page.locator("form button[type=submit]").click();
    await expect(page.locator("[data-sonner-toast]").first()).toBeVisible({ timeout: 30_000 });
    await snap(page, info, "worker-document-uploaded");
    const t = page.locator("[data-sonner-toast]").first();
    info.annotations.push({ type: "worker-doc-upload", description: await t.innerText() });
    expect(await t.getAttribute("data-type")).not.toBe("error");
  });

  test("pay slips: the tax-basis block shows on a pay slip (needs a pay run)", async ({ page }, info) => {
    const f = fx() as any;
    await fakeGps(page);
    await pinLogin(page, f.emails.worker1, f.pins.w1);
    await page.goto("/m/work?tab=pay");
    await settle(page);
    await snap(page, info, "worker-pay-slips");
    const hasSlip = !(await page.getByText("No pay slips yet").isVisible().catch(() => false));
    // A pay run cannot be created for this tenant (report bug #15), so no slip exists to show its tax basis.
    test.skip(!hasSlip, "no pay slip: payroll is blocked for new tenants (bug #15) — tax-basis block not reachable");
    await page.getByRole("button").filter({ hasText: /\$/ }).first().click();
    await expect(page.getByText(/tax|PAYG|withholding/i).first()).toBeVisible();
  });
});
