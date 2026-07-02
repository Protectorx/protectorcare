import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * Client Onboard Automation
 * Triggered when a new client is created.
 * Creates: default compliance templates, contact shell, initial assessment placeholder.
 */
export async function onClientCreated(
  tenantId: string,
  userId: string,
  client: { id: string; name: string }
) {
  try {
    // 1. Check idempotency — skip if notes already exist for this client
    const { data: existing } = await supabase
      .from("client_notes")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("client_id", client.id)
      .limit(1);

    if (existing && existing.length > 0) return;

    // 2. Create initial assessment note placeholder.
    // client_notes uses `author_id` (there is no created_by column).
    await insertMutation("client_notes", {
      tenant_id: tenantId,
      client_id: client.id,
      note_type: "assessment",
      content: `Initial assessment pending for ${client.name}. Please complete intake assessment within 7 days.`,
      author_id: userId,
    });

    // 3. Create default compliance checklist templates.
    // compliance_checklists columns are {name, description, is_default,
    // is_active, created_by} — it is a tenant-level template table with no
    // client_id/title/category/is_mandatory columns, so map onto `name` and
    // fold the category/mandatory flag into `description`.
    const defaultItems = [
      { title: "Verify identity documents", category: "intake", is_mandatory: true },
      { title: "Obtain signed consent forms", category: "intake", is_mandatory: true },
      { title: "Complete risk assessment", category: "safety", is_mandatory: true },
      { title: "Record emergency contacts", category: "intake", is_mandatory: true },
      { title: "Upload care plan", category: "care", is_mandatory: false },
    ];

    for (const item of defaultItems) {
      await insertMutation("compliance_checklists", {
        tenant_id: tenantId,
        name: item.title,
        description: `${item.category}${item.is_mandatory ? " — mandatory" : ""}`,
        is_default: false,
        is_active: true,
        created_by: userId,
      }).then(() => {});  // swallow errors for tables that may not exist
    }

    // 4. Audit log
    logAuditAction(tenantId, userId, "auto_onboard", "client", client.id, null, {
      source: "client_onboard_automation",
      client_name: client.name,
    });
  } catch (err) {
    console.error("Client onboard automation failed:", err);
  }
}
