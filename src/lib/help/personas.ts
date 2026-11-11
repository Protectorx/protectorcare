// Which personas' screens the help assistant may answer from, for the person and page in front of it.
// An answer only ever uses screens of these personas (src/lib/help/screens.ts), so a support coordinator
// is never walked through an admin page and a worker never sees the payroll screen.
//
// Two answers per page: helpPersonasFor is who the panel is for (it decides whether the help button shows
// and who a hand-over comes from), helpAnswerPersonasFor is whose screens AI answers may be written from.
// They differ only on /entity, where a member of a firm that isn't active (invited, onboarding, suspended)
// still gets the panel and "Talk to a person" but no AI answers (RA-1, browser half). A member of a firm
// that was rejected or has exited gets neither: the server gives them no persona at all (N2).

import type { HelpPersona } from "./screens";

const MANAGER_ROLES = ["platform_admin", "company_admin", "manager"];

/** One of the person's firm memberships, as get_my_entities returns it. */
export type HelpEntityMembership = { entity_type: string; status?: string | null };

/**
 * Firm statuses whose members have nothing to ask as: the server's _help_personas (active firms) and
 * _help_applicant_personas (any status but active, rejected or exited) both leave them out, so
 * help_conversation_start / help_handover refuse them (persona_required) and help_handover_route answers
 * {to: null}. Exact, case-sensitive values, as the server compares them.
 */
export const HELP_CLOSED_ENTITY_STATUSES: readonly string[] = ["rejected", "exited"];

/**
 * The firm types the panel is for: every membership except those of a rejected or exited firm. A missing
 * status (business_entities.status is NOT NULL, so only an older row shape) is not known to be closed and
 * keeps the panel, as before; the server still decides what such a login may send.
 */
export function helpPanelEntityTypes(entities: readonly HelpEntityMembership[]): string[] {
  return entities.filter((e) => !(typeof e.status === "string" && HELP_CLOSED_ENTITY_STATUSES.includes(e.status))).map((e) => e.entity_type);
}

export function helpPersonasFor(opts: {
  pathname: string;
  roles: readonly string[];
  hasTenant: boolean;
  /** business_entities.entity_type of the person's memberships (get_my_entities), for /entity. */
  entityTypes: readonly string[];
  /**
   * The memberships themselves, with their firm's status (get_my_entities). When given they are used
   * instead of entityTypes, less any rejected or exited firm (helpPanelEntityTypes).
   */
  entities?: readonly HelpEntityMembership[];
}): HelpPersona[] {
  const path = opts.pathname.replace(/\/+$/, "") || "/";
  if (path === "/entity" || path.startsWith("/entity/")) {
    const types = opts.entities ? helpPanelEntityTypes(opts.entities) : opts.entityTypes;
    const out: HelpPersona[] = [];
    if (types.includes("plan_management")) out.push("plan_manager");
    if (types.includes("support_coordination")) out.push("support_coordinator");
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
