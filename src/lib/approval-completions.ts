// Entity-specific side effects to run when a generic approval reaches a FINAL status. Keeps the
// generic ApprovalInbox generic while each entity type runs its real cascade + automations.
// Returns a warning the caller must show when the decision went through but something still needs
// a person (a care plan approved whose shifts can't be invoiced yet).
//   care_plan: approve/reject_pending_care_plan RPC (activation cascade) + AI learning loop.
//              Step role MUST be manager or company_admin (approve_pending_care_plan enforces
//              it, and my_pending_approvals only surfaces a step to holders of its role).
//   expense:   set the expense status + fire the finance-posting automation on approval.
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { recordAiFeedback } from "@/lib/ai-learning";
import { onExpenseApproved } from "@/lib/automations/expenses-finance";
import { onLeaveApproved } from "@/lib/automations/timeoff-attendance";
import { billingWarnings, type ApprovalResult } from "@/lib/intake-chain";

export interface ApprovalContext { tenantId?: string | null; userId?: string | null }

export async function finaliseApproval(
  entityType: string,
  entityId: string | null,
  status: "approved" | "rejected",
  notes?: string,
  ctx?: ApprovalContext,
): Promise<string | void> {
  if (!entityId) return;

  if (entityType === "care_plan") {
    if (status === "approved") {
      const { data, error } = await dbRpc<ApprovalResult>("approve_pending_care_plan", { _care_plan_id: entityId });
      if (error) throw new Error((error as { message?: string }).message || "Care plan activation failed");
      await recordAiFeedback("care_plan_extraction", "approved", { refId: entityId });
      // Approved, but its shifts can't be invoiced until a detail is filled in: hand that back to say so.
      const warnings = data ? billingWarnings([{ ...data, care_plan_id: entityId, ok: true }]) : [];
      return warnings[0];
    } else {
      const { error } = await dbRpc("reject_pending_care_plan", { _care_plan_id: entityId, _notes: notes || "Rejected via approvals" });
      if (error) throw new Error((error as { message?: string }).message || "Care plan rejection failed");
      await recordAiFeedback("care_plan_extraction", "rejected", { notes, refId: entityId });
    }
    return;
  }

  if (entityType === "expense") {
    if (status === "approved") {
      await dbUntyped.from("expenses")
        .update({ status: "approved", approved_by: ctx?.userId ?? null, approved_at: new Date().toISOString() })
        .eq("id", entityId);
      // Finance-posting automation (best-effort — the status change is the source of truth).
      try {
        const { data: exp } = await dbUntyped.from("expenses").select("id, description, amount, employee_id, category").eq("id", entityId).single();
        const e = exp as { id: string; description: string; amount: number; employee_id: string | null; category: string } | null;
        if (e && ctx?.tenantId && ctx?.userId) {
          await onExpenseApproved(ctx.tenantId, ctx.userId, { id: e.id, description: e.description, amount: Number(e.amount), employee_id: e.employee_id, category: e.category });
        }
      } catch { /* automation is best-effort */ }
    } else {
      await dbUntyped.from("expenses").update({ status: "rejected", updated_at: new Date().toISOString() }).eq("id", entityId);
    }
    return;
  }

  if (entityType === "leave") {
    if (status === "approved") {
      await dbUntyped.from("leave_requests").update({ status: "approved", reviewed_by: ctx?.userId ?? null }).eq("id", entityId);
      try {
        const { data: lv } = await dbUntyped.from("leave_requests").select("id, employee_id, type, start_date, end_date, employees(full_name)").eq("id", entityId).single();
        const l = lv as { id: string; employee_id: string; type: string; start_date: string; end_date: string; employees?: { full_name?: string } } | null;
        if (l && ctx?.tenantId && ctx?.userId) {
          await onLeaveApproved(ctx.tenantId, ctx.userId, { id: l.id, employee_id: l.employee_id, employee_name: l.employees?.full_name || "Unknown", type: l.type, start_date: l.start_date, end_date: l.end_date });
        }
      } catch { /* leave→attendance automation is best-effort */ }
    } else {
      await dbUntyped.from("leave_requests").update({ status: "rejected", updated_at: new Date().toISOString() }).eq("id", entityId);
    }
    return;
  }

  if (entityType === "restrictive_practice") {
    await dbUntyped.from("restrictive_practice_authorisations")
      .update({ status: status === "approved" ? "authorised" : "rejected", updated_at: new Date().toISOString() })
      .eq("id", entityId);
    return;
  }

  if (entityType === "invoice") {
    // Approval authorises, it does not deliver: an APPROVED invoice stays in draft for the finance
    // officer to send (draft → sent is the existing manual/automation flow). A REJECTED approval
    // must block the invoice visibly, so mark it rejected (existing status vocabulary in Finance).
    if (status === "rejected") {
      await dbUntyped.from("invoices").update({ status: "rejected", updated_at: new Date().toISOString() }).eq("id", entityId);
    }
    return;
  }

  // Other entity types (e.g. incident): the approval_instance IS the record; no cascade.
}
