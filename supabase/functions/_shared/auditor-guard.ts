// Tier 1 auditors are read-only everywhere (Access & roles: "Cannot alter records, approve payments or
// edit rosters"). The database refuses their writes (RLS + the trg_auditor_read_only trigger), but an
// edge function that authorises a caller by TENANT only and then writes with the service-role key runs
// with no JWT, so the database cannot see who asked. Those functions call this before writing.
//
// Mirrors public.current_user_is_auditor(): any user holding the auditor role.

// deno-lint-ignore no-explicit-any
type AdminClient = { from: (table: string) => any };

export async function callerIsAuditor(admin: AdminClient, userId: string): Promise<boolean> {
  const { data, error } = await admin
    .from("user_roles")
    .select("role")
    .eq("user_id", userId)
    .eq("role", "auditor")
    .limit(1);
  // Fail closed: if the role lookup fails we cannot prove the caller is not an auditor.
  if (error) return true;
  return Array.isArray(data) && data.length > 0;
}

export const AUDITOR_READ_ONLY_ERROR = {
  error: "auditor_read_only",
  message: "Tier 1 auditor access is read-only — this action cannot be performed.",
};
