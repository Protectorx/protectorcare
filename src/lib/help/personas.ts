// Which personas' screens the help assistant may answer from, for the person and page in front of it.
// An answer only ever uses screens of these personas (src/lib/help/screens.ts), so a support coordinator
// is never walked through an admin page and a worker never sees the payroll screen.
//
// Two answers per page: helpPersonasFor is who the panel is for (it decides whether the help button shows
// and who a hand-over comes from), helpAnswerPersonasFor is whose screens AI answers may be written from.
// They differ only on /entity, where a member of a firm that isn't active (invited, onboarding, suspended)
// still gets the panel and "Talk to a person" but no AI answers (RA-1, browser half).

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

/** One of the person's firm memberships, as get_my_entities returns it. */
export type HelpEntityMembership = { entity_type: string; status?: string | null };

/** Only these firms get AI answers: ai-assistant's help_answer refuses members of any other (persona_required). */
export const HELP_ANSWER_ENTITY_STATUS = "active";

/**
 * The personas AI answers may be written for on this page: helpPersonasFor's, except that on /entity a firm
 * counts only when its status is active — the same check ai-assistant's help_answer makes
 * (supabase/functions/ai-assistant/help.ts), so the browser never offers an answer the server refuses.
 */
export function helpAnswerPersonasFor(opts: {
  pathname: string;
  roles: readonly string[];
  hasTenant: boolean;
  entities: readonly HelpEntityMembership[];
}): HelpPersona[] {
  const entityTypes = opts.entities.filter((e) => e.status === HELP_ANSWER_ENTITY_STATUS).map((e) => e.entity_type);
  return helpPersonasFor({ pathname: opts.pathname, roles: opts.roles, hasTenant: opts.hasTenant, entityTypes });
}
