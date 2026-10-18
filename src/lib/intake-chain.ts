// Care-plan intake chain: approve → service agreement drafted → portal accounts created.
// The approval RPCs say who still needs a portal account; creating the login needs the auth admin
// API, so each one goes through the portal-invite edge function (email with a confirm link), and a
// client with a mobile number also gets a text pointing them at that email.
import { supabase } from "@/integrations/supabase/client";

export type PortalCandidate = { kind: "client" | "family"; record_id: string; name: string | null; phone: string | null };

export type ApprovalResult = {
  care_plan_id: string;
  client_id?: string;
  ok?: boolean;
  error?: string;
  shifts_activated?: number;
  service_bookings_created?: number;
  service_agreement_id?: string | null;
  portal_invites?: PortalCandidate[];
  /** Whether the approved plan's shifts can be invoiced, and if not, what to fill in (20261019100000). */
  billing?: BillingReadiness | null;
};

/**
 * Billing readiness of a care plan (approve_pending_care_plan's `billing`, care_plan_billing_readiness).
 * `ready` is true only when the plan has an ACTIVE engagement classification; `message` then is null.
 * `missing` names what to fill in: "management_type" | "programme" | "approval" | "plan_status".
 */
export type BillingReadiness = {
  care_plan_id: string;
  ready: boolean;
  status?: string | null;
  config_key?: string | null;
  label?: string | null;
  missing?: string[];
  message?: string | null;
};

/** Plain-language warnings for approved plans whose shifts can't be invoiced yet (never invented). */
export function billingWarnings(results: ApprovalResult[]): string[] {
  return results
    .filter((r) => r.ok !== false && r.billing && r.billing.ready === false)
    .map((r) => r.billing?.message?.trim()
      || "This care plan's shifts can't be invoiced yet. Open it in Client management → Care plans to see what's missing.");
}

/** Short badge text for a plan that can't be invoiced yet (the full sentence goes in the tooltip). */
export function billingBlockLabel(b: Pick<BillingReadiness, "ready" | "missing"> | null | undefined): string | null {
  if (!b || b.ready) return null;
  const m = b.missing ?? [];
  if (m.includes("approval")) return null; // the plan already shows "Awaiting manager approval"
  if (m.includes("management_type")) return "Can't invoice: set plan management";
  if (m.includes("programme")) return "Can't invoice: choose programme";
  if (m.includes("plan_status")) return null; // the status badge already says it is not Active
  return "Can't invoice shifts";
}

export type InviteOutcome = { record_id: string; kind: PortalCandidate["kind"]; ok: boolean; texted: boolean; error?: string };

const APPROVAL_ERRORS: Record<string, string> = {
  approver_role_required: "Only a manager or company admin can approve care plans.",
  not_pending_review: "Already approved or rejected.",
  cross_tenant_denied: "This plan belongs to another organisation.",
  care_plan_not_found: "Care plan not found.",
};

export function approvalError(msg: string | undefined): string {
  const m = (msg ?? "").trim();
  return APPROVAL_ERRORS[m] ?? (m || "Approval failed.");
}

export function inviteText(orgName: string | null | undefined, name: string | null | undefined): string {
  const who = name?.trim() ? `Hi ${name.trim().split(/\s+/)[0]}, ` : "";
  const org = orgName?.trim() || "Your care provider";
  return `${who}${org} has set up your portal account. Check your email for the link to confirm it and download the app.`;
}

/** Summarise a batch approval for a toast. */
export function summariseApprovals(results: ApprovalResult[]) {
  const ok = results.filter((r) => r.ok !== false);
  return {
    approved: ok.length,
    failed: results.length - ok.length,
    shifts: ok.reduce((n, r) => n + (r.shifts_activated ?? 0), 0),
    agreements: ok.filter((r) => r.service_agreement_id).length,
    invites: ok.flatMap((r) => r.portal_invites ?? []),
  };
}

export async function sendPortalInvites(candidates: PortalCandidate[], orgName?: string | null): Promise<InviteOutcome[]> {
  const out: InviteOutcome[] = [];
  for (const c of candidates) {
    const { data, error } = await supabase.functions.invoke("portal-invite", { body: { kind: c.kind, record_id: c.record_id } });
    const ok = !error && Boolean((data as { ok?: boolean } | null)?.ok);
    let texted = false;
    if (ok && c.phone) {
      const { data: smsRes, error: smsErr } = await supabase.functions.invoke("send-sms", {
        body: { to: c.phone, message: inviteText(orgName, c.name), triggered_by: "portal_invite", idempotency_key: `portal-invite-${c.record_id}` },
      });
      // A 200 can still be "not sent" (recipient opted out: success:false, skipped:true).
      texted = !smsErr && (smsRes as { success?: boolean } | null)?.success === true;
    }
    out.push({ record_id: c.record_id, kind: c.kind, ok, texted, error: ok ? undefined : (error?.message ?? "invite_failed") });
  }
  return out;
}
