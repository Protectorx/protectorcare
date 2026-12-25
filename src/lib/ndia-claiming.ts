// PRODA1: "Send claims to NDIA from the app" is each organisation's choice (tenants.ndia_claiming_enabled), off by
// default. Only its company admins change it, through set_tenant_ndia_claiming, and every change is audited. The
// submit-proda-claims edge function refuses while it is off, and no claim can be queued for PRODA.

export const NDIA_CLAIMING_LABEL = "Send claims to NDIA from the app";

/** Direct lodgement still needs Services Australia software-vendor registration (task X07). */
export const DIRECT_LODGEMENT_NOT_AVAILABLE =
  "Direct PRODA lodgement isn't available yet: it needs Services Australia software-vendor registration. Until then, lodge claims with the Bulk Claim CSV in myplace.";

/** On only when the organisation's record says so; anything else (not loaded, missing) is off. */
export function ndiaClaimingOn(tenant: { ndia_claiming_enabled?: boolean | null } | null | undefined): boolean {
  return tenant?.ndia_claiming_enabled === true;
}

/** What to tell an admin when set_tenant_ndia_claiming refused. */
export function ndiaClaimingSaveError(message: string): string {
  if (/auditor_read_only/.test(message)) return "Auditor access is read-only, so this can't be changed.";
  if (/not_authenticated/.test(message)) return "Sign in again to change this.";
  if (/forbidden|42501/.test(message)) return "Only a company admin of your organisation can change this.";
  return `Couldn't save: ${message}`;
}
