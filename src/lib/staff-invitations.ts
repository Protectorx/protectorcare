// Staff invitations (board task Q05): a company admin invites an email to join the organisation with a role, and
// shares the link; the invitee signs up or in with that email and accepts before the new-workspace wizard. The
// server functions are in supabase/migrations/20261224235500_staff_invitations.sql and decide everything: who may
// invite, which roles, and whether this login may accept (the token, the invited and confirmed email, a login in
// no organisation yet). No email is sent: there is no email service for it, so the admin shares the link.
import { dbRpc } from "@/integrations/supabase/db";

export const INVITABLE_ROLES = ["manager", "viewer", "employee", "company_admin"] as const;
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

export const INVITE_ROLE_LABEL: Record<string, string> = {
  company_admin: "Company admin",
  manager: "Manager",
  viewer: "Office viewer",
  employee: "Employee (worker login)",
};

export interface CreatedInvitation { id: string; token: string; email: string; role: string; expires_at: string }
export interface StaffInvitationRow {
  id: string; email: string; role: string; status: string; created_at: string; expires_at: string; invited_by_name: string | null;
}
export type InvitationState =
  | "ready" | "accepted" | "revoked" | "expired" | "wrong_email" | "email_not_confirmed" | "already_member" | "not_found";
export interface InvitationView { state: InvitationState; organisation?: string | null; role?: string; email?: string; expires_at?: string }

type RpcError = { message: string; details?: string | null; code?: string } | null;

/** The server's own sentence for a refusal (it puts one in the error's detail), else a plain one. */
export function invitationErrorMessage(error: RpcError): string {
  if (!error) return "The invitation could not be processed.";
  if (error.code === "PGRST202") return "Staff invitations are unavailable until the latest server update is applied. Try again later.";
  const d = (error.details ?? "").trim();
  if (d) return d;
  return (error.message ?? "").trim() || "The invitation could not be processed.";
}

async function call<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(fn, args);
  if (error) throw new Error(invitationErrorMessage(error as RpcError));
  return data as T;
}

export async function createStaffInvitation(email: string, role: InvitableRole): Promise<CreatedInvitation> {
  const r = await call<CreatedInvitation | null>("create_staff_invitation", { _email: email, _role: role });
  if (!r || typeof r.token !== "string" || !r.token) throw new Error("The invitation was not created: the server did not return its link.");
  return r;
}

export const listStaffInvitations = async (): Promise<StaffInvitationRow[]> => (await call<StaffInvitationRow[] | null>("list_staff_invitations")) ?? [];
export const revokeStaffInvitation = (id: string): Promise<unknown> => call("revoke_staff_invitation", { _id: id });
export const getStaffInvitation = async (token: string): Promise<InvitationView> =>
  (await call<InvitationView | null>("get_staff_invitation", { _token: token })) ?? { state: "not_found" };

export async function acceptStaffInvitation(token: string): Promise<{ organisation: string | null; role: string }> {
  const r = await call<{ accepted?: boolean; reason?: string; organisation?: string | null; role?: string } | null>(
    "accept_staff_invitation", { _token: token });
  if (r?.accepted === true) return { organisation: r.organisation ?? null, role: r.role ?? "" };
  if (r?.reason === "expired") throw new Error("This invitation has expired. Ask for a new one.");
  if (r?.reason === "inviter_no_longer_admin") {
    throw new Error("This invitation was withdrawn: the person who sent it is no longer an admin of that organisation. Ask for a new one.");
  }
  throw new Error("The invitation was not accepted: the server did not confirm it. Open the link again.");
}

/** The link the admin shares. */
export const invitationLink = (token: string, origin: string = window.location.origin): string => `${origin}/join-team/${token}`;

// When a signed-out invitee chooses Sign up or Sign in on the invitation page, the link is remembered in this
// browser, so after signing up, confirming their email and signing in they come back to it once, instead of the
// new-workspace wizard (ProtectedRoute). The invitation page forgets it as soon as a signed-in login opens it (the
// link is in the address then), so it can send a browser back at most once.
const PENDING_KEY = "pc.pendingStaffInvitation";
const TOKEN_RE = /^[0-9a-f]{48}$/;
export const isInvitationToken = (t: string | null | undefined): t is string => !!t && TOKEN_RE.test(t);
export function rememberInvitation(token: string): void {
  if (!isInvitationToken(token)) return;
  try { localStorage.setItem(PENDING_KEY, token); } catch { /* storage unavailable: the link still works */ }
}
export function pendingInvitation(): string | null {
  try {
    const t = localStorage.getItem(PENDING_KEY);
    return isInvitationToken(t) ? t : null;
  } catch { return null; }
}
export function forgetInvitation(): void {
  try { localStorage.removeItem(PENDING_KEY); } catch { /* nothing to forget */ }
}

/** What to tell the invitee for a state that stops them accepting. */
export function invitationStateMessage(v: InvitationView, signedInAs?: string | null): string {
  switch (v.state) {
    case "accepted": return "This invitation has already been used.";
    case "revoked": return "This invitation was withdrawn. Ask the person who invited you for a new one.";
    case "expired": return "This invitation has expired. Ask the person who invited you for a new one.";
    case "wrong_email": return `This invitation is for a different email address${signedInAs ? ` than the one you are signed in with (${signedInAs})` : ""}. Sign out, then sign up or sign in with the address it was sent to.`;
    case "email_not_confirmed": return "Confirm your email address first (use the link in the email we sent when you signed up), then open this invitation again.";
    case "already_member": return "This login already belongs to an organisation. Sign up with the invited address as a new login, or ask for an invitation to another address.";
    case "not_found": return "This invitation link is not valid. Check you copied the whole link.";
    default: return "";
  }
}
