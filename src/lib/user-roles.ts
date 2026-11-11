/**
 * Staff role changes (20261029130000_two_person_identity).
 *
 * Signed-in users can no longer write user_roles directly. Every grant and removal goes through the
 * audited definer RPCs grant_user_role / revoke_user_role, which keep the authority the old RLS policies
 * had and add the two-person-control rules:
 *   - an auditor login is a dedicated, permanently read-only account: it can hold no other role, and
 *     the auditor role itself is given only by creating a new auditor login (create-auditor);
 *   - manager / company_admin / platform_admin need a login that belongs to an organisation;
 *   - only a platform admin can give (or take away) platform_admin.
 * Each change is written to the role history and the audit log by the database, on every path.
 */
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { isReadOnlyMode, READ_ONLY_MESSAGE } from "@/lib/readonly-mode";

export type AppRole = Database["public"]["Enums"]["app_role"];

/** What a refusal from grant_user_role / revoke_user_role (or the user_roles triggers) means, in words. */
export const ROLE_CHANGE_ERRORS: Record<string, string> = {
  not_authorised:
    "You don't have permission to change this person's roles. A company admin can change roles only for people in their own organisation.",
  cannot_grant_platform_admin: "Only a platform admin can give or remove the platform admin role.",
  cannot_revoke_platform_admin: "Only a platform admin can give or remove the platform admin role.",
  auditor_login_cannot_hold_role:
    "This is an auditor login. Auditor logins stay read-only and can't hold any other role — this person needs a separate login for staff work.",
  role_requires_tenant:
    "This login doesn't belong to an organisation yet, so it can't be made a manager or admin. Add them to the organisation first.",
  auditor_role_via_create_auditor_only:
    "The auditor role can't be added here. Create a new auditor login under Admin → Auditors instead.",
  auditor_login_not_dedicated:
    "A login that holds another role can't be an auditor login. Create a new, dedicated auditor login instead.",
  user_not_found: "That login no longer exists.",
  invalid_request: "Choose a person and a role, then try again.",
  LAST_COMPANY_ADMIN: "This is the organisation's only company admin. Make someone else a company admin first.",
  auditor_read_only: "You have read-only (auditor) access — roles can't be changed.",
};

/** The machine code a role-change error carries: the whole message, or the part before the first ":". */
export function roleChangeCode(message: string | null | undefined): string | null {
  const m = (message ?? "").trim();
  if (!m) return null;
  if (ROLE_CHANGE_ERRORS[m]) return m;
  const head = m.split(":")[0].trim();
  return ROLE_CHANGE_ERRORS[head] ? head : null;
}

/**
 * A sentence for a role-change error. An unknown code falls back to the server's own sentence (the RPCs put
 * one in the error's detail), then to the message as it is — never a blank.
 */
export function roleChangeMessage(message: string | null | undefined, details?: string | null): string {
  const code = roleChangeCode(message);
  if (code) return ROLE_CHANGE_ERRORS[code];
  const d = (details ?? "").trim();
  if (d) return d;
  const m = (message ?? "").trim();
  return m || "The role change failed.";
}

/** A refused or unconfirmed role change. `code` is the server's code when it sent a known one. */
export class RoleChangeError extends Error {
  constructor(message: string, public readonly code: string | null = null) {
    super(message);
    this.name = "RoleChangeError";
  }
}

type RpcError = { message: string; code?: string; details?: string | null } | null;

function failure(error: NonNullable<RpcError>): RoleChangeError {
  // PostgREST answers PGRST202 when the function isn't in its schema cache (the database update that
  // adds it hasn't been applied). Say that, rather than the raw "Could not find the function…".
  if (error.code === "PGRST202") {
    return new RoleChangeError("Role changes are unavailable until the latest server update is applied. Try again later.");
  }
  return new RoleChangeError(roleChangeMessage(error.message, error.details), roleChangeCode(error.message));
}

export interface GrantResult { already: boolean }
export interface RevokeResult { missing: boolean }

/**
 * Give `role` to `userId`. Resolves `{ already: true }` when they already held it. Throws a RoleChangeError
 * when the server refuses, and also when it answers without confirming either outcome — a change is
 * reported only when the database says it happened.
 */
export async function grantUserRole(userId: string, role: AppRole, reason?: string): Promise<GrantResult> {
  if (isReadOnlyMode()) throw new RoleChangeError(READ_ONLY_MESSAGE, "auditor_read_only");
  const { data, error } = await supabase.rpc("grant_user_role", {
    _user_id: userId,
    _role: role,
    ...(reason ? { _reason: reason } : {}),
  });
  if (error) throw failure(error);
  const r = (data ?? null) as { granted?: unknown; already?: unknown } | null;
  if (r?.granted === true) return { already: false };
  if (r?.already === true) return { already: true };
  throw new RoleChangeError("The role was not added — the server did not confirm the change. Refresh and check before trying again.");
}

/**
 * Take `role` away from `userId`. Resolves `{ missing: true }` when they no longer held it. Throws a
 * RoleChangeError when the server refuses or does not confirm either outcome.
 */
export async function revokeUserRole(userId: string, role: AppRole, reason?: string): Promise<RevokeResult> {
  if (isReadOnlyMode()) throw new RoleChangeError(READ_ONLY_MESSAGE, "auditor_read_only");
  const { data, error } = await supabase.rpc("revoke_user_role", {
    _user_id: userId,
    _role: role,
    ...(reason ? { _reason: reason } : {}),
  });
  if (error) throw failure(error);
  const r = (data ?? null) as { revoked?: unknown; missing?: unknown } | null;
  if (r?.revoked === true) return { missing: false };
  if (r?.missing === true) return { missing: true };
  throw new RoleChangeError("The role was not removed — the server did not confirm the change. Refresh and check before trying again.");
}
