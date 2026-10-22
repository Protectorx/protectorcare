// Portals page (Desktop design → Tenant Admin → Portals): who can reach each portal this tenant
// runs, and where they stand. Pure shaping of rows the page already reads — access itself is
// granted by the existing flows (worker-mobile-issue-invite, portal-invite, family approval).

export type PortalKey = "worker" | "client" | "family" | "sc" | "pm" | "sub";
export type PortalStatus = "Active" | "Invited" | "Suspended" | "Pending" | "No access";

export interface PortalUserRow {
  id: string;
  name: string;
  role: string;
  access: string;
  status: PortalStatus;
  /** Record the row is managed from (worker/client/entity id). */
  refId: string;
  /** Portal access suspended from the Portals page (the employee / client record is unchanged). */
  portalSuspended?: boolean;
  /** Worker rows: the worker app is set up (a PIN exists) — Suspend / Remove apply to it. */
  appSetUp?: boolean;
}

export interface PortalStats { active: number; invited: number; paused: number; noAccess: number }

export function portalStats(rows: PortalUserRow[]): PortalStats {
  return {
    active: rows.filter((r) => r.status === "Active").length,
    invited: rows.filter((r) => r.status === "Invited").length,
    paused: rows.filter((r) => r.status === "Suspended" || r.status === "Pending").length,
    noAccess: rows.filter((r) => r.status === "No access").length,
  };
}

const dateAu = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-AU") : "");

export interface EmployeeLike {
  id: string; full_name: string | null; position: string | null; schads_level?: string | null;
  user_id: string | null; is_active: boolean | null; onboarding_status?: string | null;
  /** Undefined = not read; null/"" = none on file (an invite needs one). */
  email?: string | null;
}
export interface InviteLike { employee_id: string; created_at: string; used_at: string | null; expires_at: string | null }

export interface WorkerAppStatus { employee_id: string; has_pin: boolean; suspended: boolean }

export function workerRows(employees: EmployeeLike[], invites: InviteLike[], now = new Date(), app?: Map<string, WorkerAppStatus>): PortalUserRow[] {
  const liveInvite = new Map<string, InviteLike>();
  for (const i of invites) {
    if (i.used_at || (i.expires_at && new Date(i.expires_at) < now)) continue;
    const prev = liveInvite.get(i.employee_id);
    if (!prev || prev.created_at < i.created_at) liveInvite.set(i.employee_id, i);
  }
  return employees.map((e) => {
    const inv = liveInvite.get(e.id);
    const a = app?.get(e.id);
    const appSuspended = !!a?.suspended && e.is_active !== false;
    const status: PortalStatus = e.is_active === false || appSuspended ? "Suspended" : e.user_id ? "Active" : inv ? "Invited" : "No access";
    const role = [e.position || "Support worker", e.schads_level ? `SCHADS ${e.schads_level}` : null].filter(Boolean).join(" · ");
    const access = appSuspended ? "Worker app suspended — employee record unchanged"
      : status === "Active" ? (a && !a.has_pin ? (inv ? `Portal login · app invite sent ${dateAu(inv.created_at)}` : "Portal login · worker app not set up") : "Portal + mobile app")
      : status === "Invited" ? `Invited ${dateAu(inv!.created_at)} — not yet accepted`
      : status === "Suspended" ? "Deactivated — no portal access"
      : e.email === null || e.email === "" ? "No email on file — add one to invite"
      : "Not invited yet";
    return { id: e.id, refId: e.id, name: e.full_name || "Unnamed worker", role, access, status, portalSuspended: appSuspended, appSetUp: a ? a.has_pin : undefined };
  });
}

export interface ClientLike {
  id: string; name: string; segment: string | null; plan_management_type: string | null;
  user_id: string | null; email: string | null; status: string | null;
}
const MGMT: Record<string, string> = { plan_managed: "plan-managed", self_managed: "self-managed", ndia_managed: "NDIA-managed" };

export function clientRows(clients: ClientLike[], familyCountByClient: Map<string, number>, portalSuspended: Set<string> = new Set()): PortalUserRow[] {
  return clients.map((c) => {
    const suspendedHere = portalSuspended.has(c.id) && !(c.status && c.status !== "active");
    const status: PortalStatus = (c.status && c.status !== "active") || suspendedHere ? "Suspended" : c.user_id ? "Active" : "No access";
    const seg = (c.segment || "").toUpperCase() === "NDIS" ? "NDIS" : c.segment === "aged_care" ? "Aged care" : c.segment || "Client";
    const fam = familyCountByClient.get(c.id) ?? 0;
    const access = suspendedHere ? "Portal access suspended — client record unchanged"
      : status === "Active"
      ? `Portal login${fam ? ` · ${fam} family member${fam === 1 ? "" : "s"} with access` : ""}`
      : status === "Suspended" ? `Client ${c.status}` : c.email ? "Not invited yet" : "No email on file — add one to invite";
    return { id: c.id, refId: c.id, portalSuspended: suspendedHere, name: c.name, role: [seg, c.plan_management_type ? MGMT[c.plan_management_type] ?? c.plan_management_type : null].filter(Boolean).join(" · "), access, status };
  });
}

export interface FamilyLike {
  id: string; client_id: string | null; name: string | null; relationship: string | null; user_id: string | null;
  is_active: boolean | null; approval_status: string | null; revoked_at: string | null; verified_at: string | null;
  /** The participant's sharing choice: 'full' or 'care' (20260928150000). */
  access_scope: string | null;
  /** When the choice was made (participant in the app, or staff recording a paper consent); null = not made yet. */
  access_scope_set_at: string | null;
}

export type FamilyScope = "full" | "care" | "undecided";

/**
 * What a family contact can see, as the server decides it: until the participant (or staff recording
 * their paper / verbal consent) makes the sharing choice, family see visits only; 'care' adds care
 * notes and wellbeing; 'full' adds budget, statements, invoices & approvals, requests and the agreement.
 */
export function familyScope(f: Pick<FamilyLike, "access_scope" | "access_scope_set_at">): FamilyScope {
  if (!f.access_scope_set_at) return "undecided";
  return f.access_scope === "full" ? "full" : "care";
}

export const FAMILY_SCOPE_ACCESS: Record<FamilyScope, string> = {
  full: "Full access — care updates, budget, statements, invoices & approvals",
  care: "Care updates only — visits, care notes & wellbeing (no budget or invoices)",
  undecided: "Visits only — the participant hasn't chosen what to share yet",
};
const FAMILY_SCOPE_SHORT: Record<FamilyScope, string> = {
  full: "full access agreed",
  care: "care updates only",
  undecided: "sharing not chosen yet",
};

export function familyRows(family: FamilyLike[], clientName: Map<string, string>): PortalUserRow[] {
  return family.map((f) => {
    const status: PortalStatus = f.revoked_at || f.is_active === false ? "Suspended"
      : f.approval_status && f.approval_status !== "approved" ? "Pending"
      : f.user_id || f.verified_at ? "Active" : "Invited";
    const of = f.client_id ? clientName.get(f.client_id) : null;
    const scope = familyScope(f);
    const access = status === "Pending" ? "Awaiting approval / client consent — no access yet"
      : status === "Suspended" ? (f.revoked_at ? `Revoked ${dateAu(f.revoked_at)}` : "Suspended")
      : status === "Active" ? FAMILY_SCOPE_ACCESS[scope] : `Access link sent — not yet opened · ${FAMILY_SCOPE_SHORT[scope]}`;
    return { id: f.id, refId: f.client_id ?? f.id, name: f.name || "Family member", role: [f.relationship || "Family", of ? `of ${of}` : null].filter(Boolean).join(" "), access, status };
  });
}

export interface CoordinatorLike { user_id: string; full_name: string | null; clients: number }
export interface EntityLike {
  id: string; name: string; entity_type: string; status: string; onboarding_status: string | null;
  engaged: number; own_tenant_id?: string | null;
}

export function coordinatorRows(inHouse: CoordinatorLike[], firms: EntityLike[]): PortalUserRow[] {
  return [
    ...inHouse.map((c) => ({
      id: `u-${c.user_id}`, refId: c.user_id, name: c.full_name || "Coordinator",
      role: `Support coordinator · caseload ${c.clients}`, access: "Approvals + caseload", status: "Active" as PortalStatus,
    })),
    ...firms.map((e) => entityRow(e, "Support coordination firm", "RFS, approvals and caseload for engaged participants")),
  ];
}

export function entityRow(e: EntityLike, kind: string, activeAccess: string): PortalUserRow {
  // onboarding_status: invited → onboarding → submitted → approved/active (or suspended).
  const ob = e.onboarding_status ?? "active";
  const status: PortalStatus = e.status !== "active" || ob === "suspended" ? "Suspended"
    : ob === "invited" ? "Invited"
    : ob === "active" || ob === "approved" ? "Active" : "Pending";
  // engaged < 0 = not counted for this kind of entity (subcontractors carry their own clients).
  const access = status === "Active" ? `${activeAccess}${e.engaged >= 0 ? ` · ${e.engaged} participant${e.engaged === 1 ? "" : "s"}` : ""}`
    : status === "Invited" ? "Invited — onboarding not started"
    : status === "Pending" ? (ob === "submitted" ? "Onboarding submitted — awaiting PRTCAS review" : "Onboarding in progress") : "Access paused";
  return { id: e.id, refId: e.id, name: e.name, role: kind, access, status };
}
