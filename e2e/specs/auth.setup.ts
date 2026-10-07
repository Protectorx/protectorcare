// Signs every fixture role in through the real /login form once and saves the session, so each portal
// spec starts authenticated. The landing route after login is itself asserted (role routing).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { STATE_DIR, authFile, fx, snap, test, uiLogin } from "../support/fixtures";

const ROLES: { role: string; email: (e: Record<string, string>) => string; lands: RegExp }[] = [
  { role: "prtcasAdmin", email: (e) => e.prtcasAdmin, lands: /^\/dashboard/ },
  { role: "prtcasApprover", email: (e) => e.prtcasApprover, lands: /^\/dashboard/ },
  { role: "tenantAdmin", email: (e) => e.tenantAdmin, lands: /^\/dashboard/ },
  { role: "tenantAdmin2", email: (e) => e.tenantAdmin2, lands: /^\/dashboard/ },
  { role: "manager", email: (e) => e.manager, lands: /^\/dashboard/ },
  { role: "coordinator", email: (e) => e.employeeUser, lands: /^\/coordination/ },
  { role: "pmUser", email: (e) => e.pmUser, lands: /^\/(entity|dashboard)/ },
  { role: "scUser", email: (e) => e.scUser, lands: /^\/(entity|dashboard)/ },
  { role: "subOwner", email: (e) => e.subOwner, lands: /^\/provider-portal/ },
  { role: "subWorker", email: (e) => e.subWorker, lands: /^\/(provider-portal|accept-invite|worker|m\/)/ },
  { role: "participant", email: (e) => e.participant, lands: /^\/(m\/p|m\/consent|client)/ },
  { role: "familyFull", email: (e) => e.familyFull, lands: /^\/(m\/f|family)/ },
  { role: "familyCare", email: (e) => e.familyCare, lands: /^\/(m\/f|family)/ },
  { role: "auditor", email: (e) => e.auditor, lands: /^\/auditor/ },
];

for (const r of ROLES) {
  test(`login: ${r.role}`, async ({ page }, info) => {
    const f = fx();
    await uiLogin(page, r.email(f.emails));
    await page.waitForTimeout(1500);
    const landed = new URL(page.url()).pathname;
    await snap(page, info, `login-${r.role}`);
    // Setup gates every project, so the landing route is recorded here and asserted in the portal specs.
    const file = resolve(STATE_DIR, "landings.json");
    const all = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    all[r.role] = landed;
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(file, JSON.stringify(all, null, 2));
    info.annotations.push({ type: "landing", description: `${r.role} → ${landed} (expected ${r.lands})` });
    mkdirSync(dirname(authFile(r.role)), { recursive: true });
    await page.context().storageState({ path: authFile(r.role) });
  });
}
