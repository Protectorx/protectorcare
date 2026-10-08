// External auditor (live assignment): every read-only tab, an employee's qualifications & documents,
// and — with the auditor's own session — writes are refused by the database, not just hidden in the UI.
import { authFile, checkPage, fx, landing, settle, snap, test, expect } from "../support/fixtures";
import { ANON_KEY, API_URL, E2E_PASSWORD } from "../support/env";

const TABS = ["Dashboard", "Sections", "Shifts", "Participants", "Employees", "Incidents", "Audit log", "Evidence pack", "Result", "History"];

test.describe("auditor portal", () => {
  test.use({ role: "auditor" });

  test("lands on /auditor and every tab renders read-only data", async ({ page, watch }, info) => {
    expect(landing("auditor")).toBe("/auditor");
    await checkPage(page, watch, info, "/auditor", "auditor-home", { expectText: /Auditor Portal/, allowApi: /link_my_employee_record/ });
    // BUG #5 (low): every load fires a write the auditor is refused (link_my_employee_record → 403).
    expect.soft(watch.apiFailures().filter((i) => /link_my_employee_record/.test(i.url ?? "")).map((i) => i.detail), "auditor page loads fire a refused write").toEqual([]);
    for (const tab of TABS) {
      await test.step(`tab ${tab}`, async () => {
        watch.reset();
        await page.getByRole("tab", { name: tab }).click();
        await settle(page);
        await snap(page, info, `auditor-tab-${tab}`);
        expect.soft(watch.serverErrors().map((e) => e.detail), `auditor ${tab}: 5xx / uncaught`).toEqual([]);
      });
    }
    // Participants seeded for the audited provider are visible.
    await page.getByRole("tab", { name: "Participants" }).click();
    await expect(page.getByText("E2E Pat Participant").first()).toBeVisible();
  });

  test("employee qualifications & documents open read-only", async ({ page }, info) => {
    await page.goto("/auditor");
    await settle(page);
    await page.getByRole("tab", { name: "Employees" }).click();
    await settle(page);
    const row = page.locator("tr", { hasText: "E2E Wendy Worker" });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: /View/ }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toContainText("E2E Wendy Worker");
    await expect(sheet).toContainText(/First aid|first_aid/i);
    await snap(page, info, "auditor-employee-documents");
    // No edit/delete/upload affordances in the sheet.
    await expect(sheet.getByRole("button", { name: /delete|edit|upload|remove|save/i })).toHaveCount(0);
  });

  test("writes with the auditor's session are refused by the database", async () => {
    const f = fx();
    const tok = await (await fetch(`${API_URL}/auth/v1/token?grant_type=password`, {
      method: "POST", headers: { "Content-Type": "application/json", apikey: ANON_KEY }, body: JSON.stringify({ email: f.emails.auditor, password: E2E_PASSWORD }),
    })).json() as { access_token: string };
    const h = { "Content-Type": "application/json", apikey: ANON_KEY, Authorization: `Bearer ${tok.access_token}`, Prefer: "return=representation" };
    const upd = await fetch(`${API_URL}/rest/v1/clients?id=eq.${f.clientId}`, { method: "PATCH", headers: h, body: JSON.stringify({ name: "Hacked by auditor" }) });
    const updBody = await upd.text();
    expect(upd.status >= 400 || updBody === "[]", `auditor PATCH clients → ${upd.status} ${updBody}`).toBe(true);
    const ins = await fetch(`${API_URL}/rest/v1/client_notes`, { method: "POST", headers: h, body: JSON.stringify({ tenant_id: f.tenantId, client_id: f.clientId, content: "auditor note", note_type: "progress" }) });
    expect(ins.status, `auditor INSERT client_notes → ${await ins.text()}`).toBeGreaterThanOrEqual(400);
    const del = await fetch(`${API_URL}/rest/v1/client_shifts?client_id=eq.${f.clientId}`, { method: "DELETE", headers: h });
    const delBody = await del.text();
    expect(del.status >= 400 || delBody === "[]", `auditor DELETE client_shifts → ${del.status} ${delBody}`).toBe(true);
  });
});
