// Coordinator phone portal (/m/c) at iPhone 14 size: home, caseload → case, approvals, messages, and
// approving a participant's extra-service request from the phone (it is matched and offered to a worker).
import type { Page } from "@playwright/test";
import { checkPage, fx, settle, snap, test, expect } from "../support/fixtures";
import { apiRpc, sql, sqlJson } from "../support/env";

async function phoneLogin(page: Page, email: string) {
  await page.goto("/m/login");
  await page.locator("#wm-email").fill(email);
  await page.locator("#wm-pw").fill(fx().password);
  await page.getByRole("button", { name: /^Sign in$/ }).click();
  await page.waitForURL((u) => !/\/m\/login$/.test(u.pathname), { timeout: 30_000 });
  await settle(page);
}

/** The phone portal opens to staff who coordinate a participant: the manager is assigned to Pat. */
async function ensureManagerCoordinates() {
  const f = fx();
  const mgr = sql(`select id from auth.users where email = '${f.emails.manager}'`);
  await apiRpc(f.emails.tenantAdmin, "assign_coordinator", { _client_id: f.clientId, _user_id: mgr, _start_date: "2026-07-01", _end_date: null, _notes: "E2E manager coordinator" })
    .catch((e) => { if (!/coordinator_already_assigned/.test(String(e))) throw e; });
}

test.describe("coordinator phone portal", () => {
  test("the designated (employee) coordinator can open the phone portal", async ({ page }, info) => {
    await phoneLogin(page, fx().emails.employeeUser);
    const shot = await snap(page, info, "coord-app-designated-login");
    // Bug #18: _mportal_viewer only admits is_tenant_staff(), so this coordinator is signed out instead.
    expect.soft(new URL(page.url()).pathname, `designated coordinator should land on /m/c — ${shot}`).toBe("/m/c");
  });

  test("home, caseload → case, approvals and messages render", async ({ page, watch }, info) => {
    await ensureManagerCoordinates();
    await phoneLogin(page, fx().emails.manager);
    await expect(page).toHaveURL(/\/m\/c$/);
    for (const p of ["/m/c", "/m/c/caseload", "/m/c/approvals", "/m/c/messages", "/m/me"]) {
      await test.step(p, async () => { await checkPage(page, watch, info, p, `coord-app${p}`); });
    }
    await page.goto("/m/c/caseload");
    await settle(page);
    await page.getByRole("button", { name: /E2E Pat Participant/ }).or(page.getByRole("link", { name: /E2E Pat Participant/ })).first().click();
    await expect(page).toHaveURL(/\/m\/c\/case\//);
    await settle(page);
    await checkPage(page, watch, info, new URL(page.url()).pathname, "coord-app-case", { expectText: "E2E Pat Participant" });
  });

  test("a participant's extra-service request is approved from the phone and offered to a worker", async ({ page }, info) => {
    const f = fx();
    await ensureManagerCoordinates();
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date(Date.now() + 12 * 86400_000));
    const home = await apiRpc<{ services: string[] }>(f.emails.participant, "mportal_home");
    const note = `E2E phone approval ${Date.now().toString(36)}`;
    // The participant's side of this flow (asking from /m/p) is a prerequisite here, made through the same RPC.
    const req = await apiRpc<{ id: string }>(f.emails.participant, "mportal_request_service", { _service: home.services[0] ?? "Community access", _date: day, _start: "10:00", _end: "12:00", _note: note });
    await phoneLogin(page, f.emails.manager);
    await expect(page.getByText(/Extra service — E2E Pat Participant/).first()).toBeVisible();
    await snap(page, info, "coord-app-new-request");
    await page.getByRole("button", { name: /Extra service — E2E Pat Participant/ }).first().click();
    await expect(page).toHaveURL(/\/m\/c\/approvals/);
    const card = page.locator("div", { hasText: note }).filter({ has: page.getByRole("button", { name: "Approve", exact: true }) }).last();
    await expect(card).toContainText(/budget check/);
    await snap(page, info, "coord-app-request-card");
    await card.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(/Approved/);
    await snap(page, info, "coord-app-request-approved");
    const [row] = sqlJson<{ status: string; shift_id: string | null }>(`select status, payload->>'shift_id' shift_id from public.portal_requests where id = '${req.id}'`);
    expect(row.status, "request approved").toBe("approved");
    expect(row.shift_id, "a shift was created for the request").toBeTruthy();
  });
});
