import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Referrals → Recruitment
 * Submitted referral auto-creates an applicant in the recruitment pipeline.
 */
export async function onReferralSubmitted(
  tenantId: string,
  userId: string,
  referral: {
    candidateName: string;
    candidateEmail?: string;
    candidatePhone?: string;
    jobPositionId?: string;
    referrerName: string;
    notes?: string;
  }
) {
  // Check for duplicate
  if (referral.candidateEmail) {
    const { data: existing } = await supabase
      .from("applicants")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("email", referral.candidateEmail)
      .maybeSingle();

    if (existing) {
      toast.info(`Applicant ${referral.candidateName} already exists in recruitment`);
      return;
    }
  }

  const { data: applicant, error } = await supabase
    .from("applicants")
    .insert({
      tenant_id: tenantId,
      name: referral.candidateName,
      email: referral.candidateEmail || null,
      phone: referral.candidatePhone || null,
      job_position_id: referral.jobPositionId || null,
      source: `Referral from ${referral.referrerName}`,
      stage: "new",
      notes: referral.notes || null,
      created_by: userId,
    })
    .select("id")
    .single();

  if (error || !applicant) {
    console.error("Failed to create applicant from referral:", error);
    return;
  }

  logAuditAction(tenantId, userId, "created", "applicant", applicant.id, null, {
    source: "referral",
    referrer: referral.referrerName,
  });

  triggerWorkflow("applicant_created", tenantId, { id: applicant.id, source: "referral" }, userId);

  toast.success(`Applicant ${referral.candidateName} added from referral`, {
    action: { label: "View", onClick: () => window.location.assign("/recruitment") },
  });
}
