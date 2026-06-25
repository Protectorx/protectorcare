import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";

/**
 * Recruitment → HR: When an applicant is hired, auto-create an Employee record.
 */
export async function onApplicantHired(
  tenantId: string,
  userId: string,
  applicant: { id: string; name: string; email?: string | null; phone?: string | null; job_position_id?: string | null }
) {
  try {
    // Check if employee already exists for this applicant
    const { data: existing } = await (dbUntyped
      .from("employees"))
      .select("id")
      .eq("tenant_id", tenantId)
      .ilike("full_name", applicant.name)
      .is("deleted_at", null)
      .limit(1);

    if (existing && existing.length > 0) return;

    // Get department from job position if available
    let department: string | null = null;
    let jobTitle: string | null = null;
    if (applicant.job_position_id) {
      const { data: pos } = await supabase
        .from("job_positions")
        .select("title, department")
        .eq("id", applicant.job_position_id)
        .single();
      if (pos) {
        department = pos.department;
        jobTitle = pos.title;
      }
    }

    const { data: employee, error } = await supabase
      .from("employees")
      .insert({
        tenant_id: tenantId,
        full_name: applicant.name,
        email: applicant.email || null,
        phone: applicant.phone || null,
        department: department,
        job_title: jobTitle,
        hire_date: new Date().toISOString().split("T")[0],
        is_active: true,
        created_by: userId,
      })
      .select("id, full_name, email")
      .single();

    if (error) {
      console.error("Failed to auto-create employee:", error);
      return;
    }

    // Auto-link: if a user account exists with the same email, link them automatically
    if (employee.email) {
      try {
        const { data: profiles } = await supabase
          .from("profiles")
          .select("id")
          .eq("tenant_id", tenantId)
          .limit(100);

        if (profiles && profiles.length > 0) {
          // Check each profile's auth email via a lookup
          const { data: authMatch } = await supabase
            .from("profiles")
            .select("id")
            .eq("tenant_id", tenantId);

          // Use a direct query approach — find profile whose auth user email matches
          const { data: matchedUser } = await dbRpc("match_user_by_email", {
            _email: employee.email,
            _tenant_id: tenantId,
          });

          if (matchedUser && typeof matchedUser === "string") {
            await supabase
              .from("employees")
              .update({ user_id: matchedUser, updated_at: new Date().toISOString() })
              .eq("id", employee.id)
              .is("user_id", null);

            logAuditAction(tenantId, userId, "auto_linked", "employee", employee.id, null, {
              source: "recruitment_hired_automation",
              linked_user_id: matchedUser,
            });

            toast.success(`Worker portal auto-linked for ${employee.full_name}`);
          }
        }
      } catch (linkErr) {
        // Non-fatal — worker can still self-link later
        console.warn("Auto-link attempt failed (non-fatal):", linkErr);
      }
    }

    logAuditAction(tenantId, userId, "created", "employee", employee.id, null, {
      source: "recruitment_hired_automation",
      applicant_id: applicant.id,
    });

    triggerWorkflow("employee_added", tenantId, {
      id: employee.id,
      full_name: employee.full_name,
      applicant_id: applicant.id,
    }, userId);

    toast.success(`Employee "${employee.full_name}" auto-created from hired applicant`, {
      action: { label: "View", onClick: () => (window.location.href = "/hr") },
    });
  } catch (err) {
    console.error("Recruitment→HR automation failed:", err);
  }
}
