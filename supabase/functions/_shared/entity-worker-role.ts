// Which membership role an entity worker invite may create (invite-entity-worker).
//
// Pure module (no Deno globals, no remote imports) so vitest can import it directly.
//
// invite-entity-worker used to take a free-text `role` (up to 40 characters) from the caller and hand it to
// _provision_entity_worker, which stores it as the business_entity_members role of a plan-management or
// support-coordination worker. An owner or admin calling the function directly could therefore create
// another 'admin', or even an 'owner' (gap NEW-firms-25). Owners and admins pass every
// `m.role in ('owner','admin')` gate in the database, and set_my_worker_active refuses to deactivate an
// owner, so this minted management access that the business could not take back.
//
// Neither caller in the app sends a role: the Team page (TeamPanel) and My workers (SubWorkers) send only
// entity_id, email and full_name. The rule is now that an invite adds a worker, nothing else:
//   * no role (absent, null or blank)     -> accepted; provisioning picks the entity type's worker role
//   * the entity type's own worker role   -> accepted (the same result)
//   * 'owner' or 'admin'                  -> 403, whoever is calling
//   * anything else                       -> 400
// Appointing an owner or admin is not something a worker invite can do (an owner decision, recorded with
// the change that added this file).

/** The membership role _provision_entity_worker gives a worker of this entity type. */
export function workerRoleFor(entityType: string): string {
  if (entityType === "provider") return "provider_worker"; // provisioning always writes this for providers
  if (entityType === "plan_management") return "pm_worker";
  return "sc_worker";
}

const MANAGEMENT_ROLES = new Set(["owner", "admin"]);

export type WorkerInviteRoleCheck =
  | { ok: true; role: string | null }
  | { ok: false; status: 400 | 403; error: string };

/**
 * Checks the `role` an invite-entity-worker caller asked for. On success `role` is what to pass on as the
 * worker role: null (let provisioning decide) or the entity type's own worker role.
 */
export function checkWorkerInviteRole(requested: unknown, entityType: string): WorkerInviteRoleCheck {
  if (requested === undefined || requested === null) return { ok: true, role: null };
  if (typeof requested !== "string") return { ok: false, status: 400, error: "role must be text" };
  const role = requested.trim().toLowerCase();
  if (role === "") return { ok: true, role: null };
  if (MANAGEMENT_ROLES.has(role)) {
    return {
      ok: false,
      status: 403,
      error: "An invite can only add a worker. It can't make someone an owner or admin of the business.",
    };
  }
  const worker = workerRoleFor(entityType);
  if (role === worker) return { ok: true, role: worker };
  return { ok: false, status: 400, error: `Unknown role. Leave the role out to add a worker (role "${worker}").` };
}
