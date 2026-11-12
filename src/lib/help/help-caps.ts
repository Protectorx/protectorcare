// What a portal person may do in their firm or provider space, for the help assistant: which /entity
// sections they can open and whether they hold the owner/admin capabilities some guides need
// (HelpGuide.entitySection / entityCap). Worked out exactly as the pages themselves work it out, so the
// assistant never offers a guide to a section or action the person's own workspace hides:
//   - /entity: EntityPortal (and AppSidebar for partners with their own tenant) — hasPM/hasSC from any
//     membership, pmAdmin = owner/admin of an active plan-management firm, owner = owner/admin of any
//     active firm;
//   - /provider-portal: owner = owner/admin of the provider's PRTCAS space. get_my_space returns a row only
//     for them (_my_space_entity), the same RPC SubcontractorSpacePanel renders the space from.
// Pure functions; the panel does the fetching.

import { entitySections, type EntityCaps } from "../entity-sections";
import type { HelpEntityMembership } from "./personas";

/** A membership as get_my_entities returns it, with the person's role in that firm. */
export type HelpCapsMembership = HelpEntityMembership & { member_role?: string | null };

/** business_entity_members roles that administer a firm. */
const ADMIN_MEMBER_ROLES: readonly string[] = ["owner", "admin"];

const administers = (m: HelpCapsMembership) =>
  m.status === "active" && typeof m.member_role === "string" && ADMIN_MEMBER_ROLES.includes(m.member_role);

export function helpEntityCaps(
  memberships: readonly HelpCapsMembership[],
  opts: {
    /** get_my_space returned a row: the person owns or administers their provider space. */
    spaceOwner?: boolean;
  } = {},
): EntityCaps {
  return {
    hasPM: memberships.some((m) => m.entity_type === "plan_management"),
    hasSC: memberships.some((m) => m.entity_type === "support_coordination"),
    pmAdmin: memberships.some((m) => m.entity_type === "plan_management" && administers(m)),
    owner: memberships.some(administers) || opts.spaceOwner === true,
  };
}

/**
 * The /entity section ids the person can open. Nobody without a plan-management or support-coordination
 * membership has an /entity workspace, so they get none — entitySections() alone would still list the
 * sections every workspace has (Organisation).
 */
export function helpEntitySectionIds(memberships: readonly HelpCapsMembership[], caps: EntityCaps): string[] {
  const partner = memberships.some((m) => m.entity_type === "plan_management" || m.entity_type === "support_coordination");
  return partner ? entitySections(caps).map((s) => s.id) : [];
}
