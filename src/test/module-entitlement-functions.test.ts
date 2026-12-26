// @vitest-environment node
// Board task SEC6: the server functions behind paid features check the organisation's entitlement themselves, before
// doing the work, with the same database checks the tables use (module_active_for_tenant, tenant_access_open; migration
// 20261226060300). The Deno edge functions cannot run here, so their source is read; the Rust payslip handlers are
// tested end to end in backend/tests/api/payslips.rs.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const at = (text: string, needle: string) => {
  const i = text.indexOf(needle);
  expect(i, `missing: ${needle}`).toBeGreaterThanOrEqual(0);
  return i;
};

describe("U-Sign send", () => {
  const s = src("supabase/functions/usign/send.ts");
  it("needs U-Sign now, after the staff and organisation checks and before the envelope is touched", () => {
    const check = at(s, 'admin.rpc("module_active_for_tenant", { _tenant_id: tenantId, _module_id: "usign" })');
    expect(at(s, '"forbidden"')).toBeLessThan(check);
    expect(at(s, '"no_tenant"')).toBeLessThan(check);
    expect(check).toBeLessThan(at(s, 'from("usign_envelopes")'));
    expect(s).toMatch(/if \(usignOn !== true\) return json\(\{ error: "module_not_enabled", module: "usign" \}, 403\)/);
    expect(s).toMatch(/if \(moduleErr\) return json\(\{ error: "entitlement_check_failed" \}, 500\)/);
  });
});

describe("sales agent", () => {
  const s = src("supabase/functions/sales-agent/index.ts");
  it("is for an organisation's staff with the sales agent, checked before anything reaches the AI provider", () => {
    const staff = at(s, 'aiAdmin.rpc("is_tenant_staff", { _uid: user.id })');
    const module = at(s, 'aiAdmin.rpc("module_active_for_tenant", { _tenant_id: tenantId, _module_id: "sales-agent" })');
    const firstAi = at(s, "chatFor(aiAdmin");
    expect(staff).toBeLessThan(firstAi);
    expect(module).toBeLessThan(firstAi);
    expect(s).toMatch(/if \(!tenantId\) return refuse\(403, "no_tenant"\)/);
    expect(s).toMatch(/if \(isStaff !== true\) return refuse\(403, "forbidden"\)/);
    expect(s).toMatch(/if \(moduleOn !== true\) return refuse\(403, "module_not_enabled"\)/);
  });
});

describe("payslip (edge function)", () => {
  const s = src("supabase/functions/generate-payslip/index.ts");
  it("needs payroll readable (also in the read-only window), for every caller, before the payslip is built", () => {
    const check = at(s, 'supabase.rpc("module_readable_for_tenant", { _tenant_id: entry.tenant_id, _module_id: "payroll" })');
    expect(s).not.toContain('"module_active_for_tenant"');
    expect(check).toBeGreaterThan(at(s, "auditUserId = user.id;"));
    expect(check).toBeLessThan(at(s, "payslipDataFromEntry("));
    expect(s).toMatch(/if \(payrollOn !== true\) return json\(403, \{ error: "module_not_enabled" \}\)/);
  });
});

describe("payslip (Rust)", () => {
  const s = src("backend/src/functions/payslips.rs");
  it("checks payroll in both handlers: readable to open a payslip, active to email them", () => {
    expect(s.match(/if !payroll_active\(&mut tx, /g)?.length).toBe(1);
    expect(s.match(/if !payroll_readable\(&mut tx, /g)?.length).toBe(1);
    expect(s).toContain("select public.module_active_for_tenant($1, 'payroll')");
    expect(s).toContain("select public.module_readable_for_tenant($1, 'payroll')");
    // generate: before the payslip is built; deliver: before the run is read
    expect(at(s, "if !payroll_readable(&mut tx, found.tenant_id)")).toBeLessThan(at(s, "let data = data_from_entry("));
    expect(at(s, "if !payroll_active(&mut tx, tenant)")).toBeLessThan(at(s, "from public.payroll_runs r where r.id = $1"));
  });
});

describe("SMS", () => {
  const s = src("supabase/functions/send-sms/index.ts");
  it("refuses a signed-in caller whose organisation has lapsed, before sending, and leaves server jobs alone", () => {
    const check = at(s, 'supabase.rpc("tenant_access_open", { _tenant_id: tenantId })');
    const userBranch = at(s, "if (userId) {");
    const serviceBranch = at(s, "const bodyTenant =");
    expect(check).toBeGreaterThan(userBranch);
    expect(check).toBeLessThan(serviceBranch);
    expect(check).toBeLessThan(at(s, "Rate limit (per tenant per minute)"));
    expect(s).toMatch(/if \(accessOpen !== true\) return json\(403, \{ error: "subscription_inactive" \}\)/);
  });
});

describe("payslip delivery (edge function)", () => {
  const s = src("supabase/functions/deliver-payslips/index.ts");
  it("needs payroll now, after the role and organisation checks and before any payroll row is read", () => {
    const check = at(s, 'admin.rpc("module_active_for_tenant", { _tenant_id: tenantId, _module_id: "payroll" })');
    expect(at(s, '"Admin/manager only"')).toBeLessThan(check);
    expect(at(s, '"No tenant"')).toBeLessThan(check);
    expect(check).toBeLessThan(at(s, '.from("payroll_runs")'));
    expect(s).toMatch(/if \(entErr\) return json\(\{ error: "entitlement_check_failed" \}, 500\)/);
    expect(s).toMatch(/if \(payrollOn !== true\) return json\(\{ error: "module_not_enabled", module: "payroll" \}, 403\)/);
  });
});

describe("super batch submission (edge function, SEC6B)", () => {
  const s = src("supabase/functions/submit-super-batch/index.ts");
  it("needs payroll now, after the caller, organisation and auditor checks and before any payroll row is read", () => {
    const check = at(s, 'admin.rpc("module_active_for_tenant", { _tenant_id: tenantId, _module_id: "payroll" })');
    expect(at(s, "const tenantId = profile.tenant_id as string;")).toBeLessThan(check);
    expect(at(s, "if (await callerIsAuditor(admin, user.id)) return json(403, AUDITOR_READ_ONLY_ERROR);")).toBeLessThan(check);
    // before the replay lookup and the pay run: a batch is payroll data either way
    expect(check).toBeLessThan(at(s, '.from("super_batches")'));
    expect(check).toBeLessThan(at(s, '.from("payroll_runs")'));
    expect(s).toMatch(/if \(entErr\) \{\s*console\.error\([^)]*\);\s*return json\(500, \{ error: "entitlement_check_failed" \}\);\s*\}/);
    expect(s).toMatch(/if \(payrollOn !== true\) return json\(403, \{ error: "module_not_enabled", module: "payroll" \}\)/);
  });
});

describe("NDIS claim submission", () => {
  const s = src("supabase/functions/submit-proda-claims/index.ts");
  it("refuses an organisation whose trial or payment grace has run out, before the PRODA credential is read", () => {
    const check = at(s, 'adminClient.rpc("tenant_access_open", { _tenant_id: tenantId })');
    expect(at(s, "const tenantId = gate.tenantId;")).toBeLessThan(check);
    expect(check).toBeLessThan(at(s, "if (!LIVE_LODGEMENT_WIRED)"));
    expect(check).toBeLessThan(at(s, '.from("tenant_proda_credentials")'));
    expect(s).toMatch(/if \(accessErr\) return jsonResponse\(\{ error: "entitlement_check_failed" \}, 500\)/);
    expect(s).toMatch(/if \(accessOpen !== true\) return jsonResponse\(\{ error: "subscription_inactive" \}, 403\)/);
  });
});

describe("AI agents", () => {
  const s = src("supabase/functions/agent-engine/index.ts");
  it("need the agents or ai module now, for signed-in and scheduled calls alike, before agent data is read", () => {
    const check = at(s, 'aiAdmin.rpc("module_active_for_tenant", { _tenant_id: tenantId, _module_id: m })');
    expect(s).toContain('["agents", "ai"].map((m) =>');
    expect(at(s, 'JSON.stringify({ error: "no_tenant" })')).toBeLessThan(check);
    expect(check).toBeLessThan(at(s, "const tenant = await fetchTenantContext(supabase, tenantId);"));
    expect(s).toMatch(/if \(checks\.some\(\(c\) => c\.error\)\)/);
    expect(s).toMatch(/if \(!checks\.some\(\(c\) => c\.data === true\)\)/);
    expect(s).toContain('JSON.stringify({ error: "module_not_enabled", module: "agents" })');
  });
});

describe("workflows", () => {
  const s = src("supabase/functions/execute-workflow/index.ts");
  it("need the workflows module now, for browser and dispatcher calls alike, before a workflow is read", () => {
    const check = at(s, 'supabase.rpc("module_active_for_tenant", { _tenant_id: tenant_id, _module_id: "workflows" })');
    expect(at(s, '"Forbidden: tenant mismatch"')).toBeLessThan(check);
    expect(check).toBeLessThan(at(s, '.from("workflows")'));
    // not inside the browser-only branch: the dispatcher's service calls are checked too
    expect(check).toBeGreaterThan(at(s, "AUDITOR_READ_ONLY_ERROR"));
    expect(s).toContain('JSON.stringify({ error: "entitlement_check_failed" })');
    expect(s).toContain('JSON.stringify({ error: "module_not_enabled", module: "workflows", executed: 0 })');
  });
});

describe("subcontractor agreement signing", () => {
  const s = src("supabase/functions/start-agreement-esign/index.ts");
  it("needs U-Sign in the entity's organisation before the agreement or any envelope is made", () => {
    const check = at(s, 'admin.rpc("module_active_for_tenant", { _tenant_id: entity.tenant_id, _module_id: "usign" })');
    expect(at(s, '"Entity not found"')).toBeLessThan(check);
    expect(check).toBeLessThan(at(s, "PDFDocument.create()"));
    expect(check).toBeLessThan(at(s, 'from("usign_envelopes")'));
    expect(s).toMatch(/if \(entErr\) return json\(500, \{ error: "entitlement_check_failed" \}\)/);
    expect(s).toMatch(/if \(usignOn !== true\) return json\(403, \{ error: "module_not_enabled", module: "usign" \}\)/);
  });
});
