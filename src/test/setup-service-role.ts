/**
 * Service-role test harness for integration tests that exercise real
 * Postgres triggers / RPCs against the live Supabase project.
 *
 * Required env vars (set in CI and in the local sandbox):
 *   SUPABASE_URL or VITE_SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY
 *
 * If either is missing, `hasServiceRoleEnv` is false; tests should
 * `describe.skipIf(!hasServiceRoleEnv)` so the rest of the suite still runs.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const SUPABASE_URL =
  process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

export const hasServiceRoleEnv = Boolean(SUPABASE_URL && SERVICE_ROLE_KEY);

export const serviceRole: SupabaseClient | null = hasServiceRoleEnv
  ? createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    })
  : null;

function rid() {
  return Math.random().toString(36).slice(2, 10);
}

export async function createTestTenant(opts: {
  capabilities?: string[];
}): Promise<string> {
  if (!serviceRole) throw new Error("serviceRole not configured");
  const slug = `test-${Date.now()}-${rid()}`;
  const { data, error } = await serviceRole
    .from("tenants")
    .insert({ name: slug, slug })
    .select("id")
    .single();
  if (error) throw error;
  const tenantId = (data as any).id as string;

  for (const cap of opts.capabilities ?? []) {
    const { error: capErr } = await serviceRole
      .from("tenant_capabilities")
      .insert({ tenant_id: tenantId, capability: cap, enabled: true });
    if (capErr) throw capErr;
  }
  return tenantId;
}

export async function createTestEmployee(
  tenantId: string,
  opts: { graceUntil?: Date | null } = {},
): Promise<string> {
  if (!serviceRole) throw new Error("serviceRole not configured");
  const { data, error } = await serviceRole
    .from("employees")
    .insert({
      tenant_id: tenantId,
      full_name: `Test Worker ${rid()}`,
      email: `test-${rid()}@example.invalid`,
      compliance_grace_until: opts.graceUntil ?? null,
    })
    .select("id")
    .single();
  if (error) throw error;
  return (data as any).id as string;
}

export async function createTestClient(tenantId: string): Promise<string> {
  if (!serviceRole) throw new Error("serviceRole not configured");
  const { data, error } = await serviceRole
    .from("clients")
    .insert({ tenant_id: tenantId, name: `Test Client ${rid()}` })
    .select("id")
    .single();
  if (error) throw error;
  return (data as any).id as string;
}

export async function addQualification(
  employeeId: string,
  qualType: string,
  expiryDate: Date,
): Promise<void> {
  if (!serviceRole) throw new Error("serviceRole not configured");
  // RPC requires auth.uid(); call directly on the table with service-role.
  const { data: emp, error: empErr } = await serviceRole
    .from("employees")
    .select("tenant_id")
    .eq("id", employeeId)
    .single();
  if (empErr) throw empErr;
  const { error } = await serviceRole.from("employee_qualifications").insert({
    tenant_id: (emp as any).tenant_id,
    employee_id: employeeId,
    qualification_type: qualType,
    expiry_date: expiryDate.toISOString().split("T")[0],
  });
  if (error) throw error;
}

export async function cleanupTestTenant(tenantId: string): Promise<void> {
  if (!serviceRole || !tenantId) return;
  // Cascade FKs handle most rows; explicit delete on shifts first to avoid
  // any FK that doesn't cascade.
  await serviceRole.from("client_shifts").delete().eq("tenant_id", tenantId);
  await serviceRole.from("clients").delete().eq("tenant_id", tenantId);
  await serviceRole.from("employees").delete().eq("tenant_id", tenantId);
  await serviceRole.from("tenants").delete().eq("id", tenantId);
}
