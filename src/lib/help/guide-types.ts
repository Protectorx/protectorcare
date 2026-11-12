// The shape of an in-app help guide, shared by the hand-written library (guides.ts) and the guides
// generated from the platform documentation (src/lib/help/generated/*.ts, built from docs/platform by
// scripts/docs/build-guides.mjs). Types only, plus the closed list of portal personas the test checks
// guides against. Nothing here renders text: every word a reader sees comes from a guide.

import type { EntitySectionId } from "../entity-sections";

/** Signed-in web roles a staff guide can be written for. */
export type HelpRole = "platform_admin" | "company_admin" | "manager" | "employee" | "viewer";

export type HelpSurface = "desktop" | "mobile";

export interface HelpStep {
  text: string;
  /** Optional deep link for this step ("Take me there"). */
  route?: string;
}

/**
 * Portal audiences: people who use ProtectorCare outside the staff back office. The worker portal
 * (/worker), plan-management and support-coordination firms (/entity) and care-provider subcontractors
 * (/provider-portal). These are help personas (src/lib/help/personas.ts), not web roles.
 */
export type HelpPortalPersona = "worker" | "provider" | "plan_manager" | "support_coordinator";
export const HELP_PORTAL_PERSONAS: readonly HelpPortalPersona[] = ["worker", "provider", "plan_manager", "support_coordinator"];

/**
 * Owner/admin-only actions inside a portal: "pmAdmin" = owner or admin of an active plan-management firm;
 * "owner" = owner or admin of any active firm, or of the provider's subcontractor space.
 */
export type HelpEntityCap = "pmAdmin" | "owner";

/** A message people see when the task goes wrong, what it means, and what to do about it. */
export interface HelpGuideError {
  /** The message exactly as the app shows it; dynamic parts written as {placeholder}. */
  message: string;
  meaning: string;
  fix: string;
}

export interface HelpGuide {
  id: string;
  version: number;
  title: string;
  summary: string;
  /** Extra search words people actually type ("prices", "rates", "2fa" …). */
  keywords: string[];
  /** Staff audience (signed-in web roles). Mobile guides use "employee". Empty when the guide is for
   *  portal personas only. */
  roles: HelpRole[];
  /** Portal audience. A guide may have both roles and personas (an account guide also shown to workers
   *  on /worker); it is visible when EITHER matches. */
  personas?: HelpPortalPersona[];
  /** /entity guides: the workspace section the task happens in (src/lib/entity-sections.ts). */
  entitySection?: EntitySectionId;
  /** Owner/admin-only actions (see HelpEntityCap). */
  entityCap?: HelpEntityCap;
  /** Only PRTCAS operators (usePrtcasOperator(): a platform_admin, or a company_admin of the PRTCAS
   *  tenant) see it. */
  prtcasOnly?: boolean;
  /** Module ids (src/lib/modules.ts) the tenant must have enabled. Empty = always available. Applies to
   *  the staff (roles) audience only: portal pages have no module gate. */
  modules: string[];
  surface: HelpSurface;
  /** The page the task happens on — the guide's "Take me there" link. */
  route: string;
  /** One line shown above the steps when the question assumes something the app doesn't do. */
  lead?: string;
  /** "Before you start": preconditions and time windows, shown above the steps. */
  when?: string[];
  /** The steps; for an explainer, the paragraphs shown verbatim. */
  steps: HelpStep[];
  notes?: string[];
  /** Messages people see when it goes wrong. Searchable, and each one is backed by a check. */
  errors?: HelpGuideError[];
  /** "task" (the default) or "explainer" (authored paragraphs, no steps; at least one paragraph). */
  kind?: "task" | "explainer";
  /** The documentation section this guide was generated from: docs/platform/<path>.md#<task-slug>. */
  doc?: string;
  /** UI text each step relies on, and the file that renders it (verified by the test). */
  checks: Array<{ file: string; text: string }>;
}
