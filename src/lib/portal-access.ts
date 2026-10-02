// G18 — Portals → suspend / reactivate / remove worker-app and client-portal access without touching
// the employee or client record (server: set_portal_access). Pure helpers for the copy.
export type PortalAccessKind = "worker_app" | "client_portal";
export type PortalAccessAction = "suspend" | "reactivate" | "remove";

const WHAT: Record<PortalAccessKind, string> = { worker_app: "worker app", client_portal: "client portal" };

/** The toast for set_portal_access's result. `ok` false = nothing changed (already in that state). */
export function portalAccessToast(kind: PortalAccessKind, name: string, result: string): { ok: boolean; text: string } {
  switch (result) {
    case "suspended": return { ok: true, text: `${name}’s ${WHAT[kind]} access is suspended — ${kind === "worker_app" ? "signed out on every phone" : "they can’t sign in"} until reactivated` };
    case "reactivated": return { ok: true, text: `${name} can use the ${WHAT[kind]} again` };
    case "removed": return { ok: true, text: `${name}’s ${WHAT[kind]} access removed — send a new invite to restore it` };
    case "already_suspended": return { ok: false, text: `${name}’s ${WHAT[kind]} access was already suspended` };
    case "not_suspended": return { ok: false, text: `${name}’s ${WHAT[kind]} access wasn’t suspended — nothing changed` };
    default: return { ok: false, text: `Unexpected answer from the server (${result || "empty"}) — refresh to check ${name}’s access` };
  }
}

export function portalAccessError(message: string): string {
  if (message.includes("not_authorised")) return "Only managers and admins can change portal access.";
  if (message.includes("read_only")) return "Read-only access — changes aren’t allowed.";
  if (message.includes("no_portal_login")) return "This client has no portal login to suspend.";
  if (message.includes("not_found")) return "That record isn’t in your organisation (it may have been deleted).";
  return "Portal access couldn’t be changed — please try again.";
}
