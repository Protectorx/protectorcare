// Which personas' screens the help assistant may answer from, for the person and page in front of it.
// An answer only ever uses screens of these personas (src/lib/help/screens.ts), so a support coordinator
// is never walked through an admin page and a worker never sees the payroll screen.

import type { HelpPersona } from "./screens";

const MANAGER_ROLES = ["platform_admin", "company_admin", "manager"];

export function helpPersonasFor(opts: {
  pathname: string;
  roles: readonly string[];
  hasTenant: boolean;
  /** business_entities.entity_type of the person's memberships (get_my_entities), for /entity. */
  entityTypes: readonly string[];
}): HelpPersona[] {
  const path = opts.pathname.replace(/\/+$/, "") || "/";
  if (path === "/entity" || path.startsWith("/entity/")) {
    const out: HelpPersona[] = [];
    if (opts.entityTypes.includes("plan_management")) out.push("plan_manager");
    if (opts.entityTypes.includes("support_coordination")) out.push("support_coordinator");
    return out;
  }
  if (path === "/provider-portal" || path.startsWith("/provider-portal/")) return ["provider"];
  // The worker portal lives at /worker (/worker-portal redirects there).
  if (path === "/worker" || path === "/worker-portal" || path.startsWith("/worker-portal/")) return ["worker"];
  if (!opts.hasTenant) return [];
  if (opts.roles.some((r) => MANAGER_ROLES.includes(r))) return ["staff_admin"];
  if (opts.roles.some((r) => r === "employee" || r === "viewer")) return ["staff_employee"];
  return [];
}
