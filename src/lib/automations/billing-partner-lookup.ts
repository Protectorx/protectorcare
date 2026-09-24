import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { segmentOf, terminologyFor } from "@/lib/segment-config";

/**
 * Look up the care plan for a client and resolve the billing partner
 * (plan manager, support coordinator, or care partner) from the Partners table.
 * If a matching partner doesn't exist, create one automatically.
 */
export async function resolveBillingPartner(
  tenantId: string,
  clientId: string,
  userId: string,
  segment: string
): Promise<string | null> {
  // Get the active care plan for this client
  const { data: carePlan } = await dbUntyped.from("care_plans")
    .select("plan_manager, support_coordinator, segment, plan_type")
    .eq("client_id", clientId)
    .eq("status", "active")
    .order("plan_start_date", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!carePlan) return null;

  // Determine who to bill: plan_manager first, then support_coordinator
  const billingName = carePlan.plan_manager || carePlan.support_coordinator;
  if (!billingName || billingName.trim() === "") return null;

  // Try to find existing partner by name in this tenant
  const { data: existingPartner } = await supabase
    .from("partners")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("name", billingName.trim())
    .is("deleted_at", null)
    .maybeSingle();

  if (existingPartner) return existingPartner.id;

  // Create new partner for the funding manager / coordinator. The plan_manager
  // and support_coordinator COLUMNS are shared storage; what they are CALLED
  // follows the plan's segment — an aged-care plan bills a care manager, never a
  // "Plan Manager". Prefer the plan's own segment over the caller's hint.
  const seg = segmentOf({ segment: carePlan.segment, plan_type: carePlan.plan_type }, segmentOf(segment));
  const t = terminologyFor(seg);
  const partnerType = carePlan.plan_manager ? t.fundingManagerTitle : t.coordinatorTitle;
  const { data: newPartner, error } = await supabase
    .from("partners")
    .insert({
      tenant_id: tenantId,
      name: billingName.trim(),
      is_customer: true,
      is_vendor: false,
      notes: `Auto-created from ${t.segmentName} care plan — ${partnerType}`,
      created_by: userId,
    })
    .select("id")
    .single();

  if (error || !newPartner) {
    console.error("Failed to create billing partner:", error);
    return null;
  }

  return newPartner.id;
}
