// Enterprise → Tenant Compliance Report rows, from tenant_security_posture(). Pure; unit-tested.

export type Posture = {
  rls_tables: number; total_tables: number;
  admins: number; admins_with_mfa: number; managers: number; managers_with_mfa: number;
  audit_chain: { verified_ok: boolean | null; anchored_at: string; hashed_entries: number } | null;
  audit_entries_30d: number;
  webhooks_active: number; webhooks_unsigned: number;
  sso_enabled: boolean; sso_enforced: boolean;
  checked_at: string;
};

export type PostureItem = { label: string; status: string; ok: boolean };

export function postureItems(p: Posture): PostureItem[] {
  const chain = p.audit_chain;
  return [
    { label: "Row-Level Security", ok: p.rls_tables === p.total_tables,
      status: p.rls_tables === p.total_tables ? `on for all ${p.total_tables} tables` : `${p.total_tables - p.rls_tables} of ${p.total_tables} tables without RLS` },
    { label: "MFA — company admins (enforced at sign-in)", ok: p.admins > 0 && p.admins_with_mfa === p.admins,
      status: p.admins === 0 ? "no admins" : `${p.admins_with_mfa} of ${p.admins} enrolled` },
    { label: "MFA — managers (optional)", ok: p.managers === 0 || p.managers_with_mfa === p.managers,
      status: p.managers === 0 ? "no managers" : `${p.managers_with_mfa} of ${p.managers} enrolled` },
    { label: "Audit log hash chain", ok: chain?.verified_ok === true,
      status: chain == null ? "not yet anchored" : chain.verified_ok === false ? "BREAK detected" : chain.verified_ok ? `verified ${new Date(chain.anchored_at).toLocaleDateString("en-AU")}` : "not verified" },
    { label: "Audit logging (last 30 days)", ok: p.audit_entries_30d > 0, status: `${p.audit_entries_30d.toLocaleString("en-AU")} entries` },
    { label: "Webhook signing", ok: p.webhooks_unsigned === 0,
      status: p.webhooks_active === 0 ? "no active endpoints" : p.webhooks_unsigned === 0 ? `all ${p.webhooks_active} signed` : `${p.webhooks_unsigned} of ${p.webhooks_active} unsigned` },
    { label: "Single sign-on", ok: p.sso_enabled,
      status: p.sso_enforced ? "enabled and enforced" : p.sso_enabled ? "enabled (not enforced)" : "not configured" },
  ];
}
