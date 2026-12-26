import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { callerIsAuditor, AUDITOR_READ_ONLY_ERROR } from "../_shared/auditor-guard.ts";
import { checkTenantWritable } from "../_shared/tenant-access.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serveWithSentry("auto-reorder", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // --- JWT validation ---
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const anonClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );

    const token = authHeader.replace("Bearer ", "");
    const { data: claimsData, error: claimsError } = await anonClient.auth.getClaims(token);
    if (claimsError || !claimsData?.claims) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const callerUserId = claimsData.claims.sub;

    // Service role client for DB operations
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, serviceKey);

    // Verify caller has a tenant
    const { data: profile } = await supabase
      .from("profiles")
      .select("tenant_id")
      .eq("id", callerUserId)
      .single();

    if (!profile?.tenant_id) {
      return new Response(JSON.stringify({ error: "Forbidden: no tenant" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    // SEC6: no orders while the organisation's subscription has ended (read-only or closed)
    const writable = await checkTenantWritable(supabase, profile.tenant_id);
    if (!writable.ok) {
      return new Response(JSON.stringify(writable.body), {
        status: writable.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (await callerIsAuditor(supabase, callerUserId)) {
      return new Response(JSON.stringify(AUDITOR_READ_ONLY_ERROR), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Get active reorder rules for THIS tenant.
    //
    // The previous query did `.eq("products.tenant_id", …)` which is a
    // PostgREST filter on the EMBEDDED relation — it filters which
    // `products` rows are returned next to each rule, NOT which
    // `reorder_rules` rows match. A rule belonging to tenant B with a
    // null/foreign product reference still came back here. The fix is
    // to filter the parent `reorder_rules` table by `tenant_id` and
    // re-check both `products.tenant_id` and `partners.tenant_id`
    // defensively in the loop body.
    const { data: rules, error: rulesErr } = await supabase
      .from("reorder_rules")
      .select("*, products(id, name, stock_qty, tenant_id, cost), partners(id, name, tenant_id)")
      .eq("is_active", true)
      .eq("tenant_id", profile.tenant_id);

    if (rulesErr) throw rulesErr;

    const posCreated: string[] = [];

    for (const rule of rules || []) {
      const product = rule.products;
      const partner = rule.partners;
      if (!product || product.tenant_id !== profile.tenant_id) continue;
      // partner is optional but, if set, must belong to the same tenant.
      if (partner && partner.tenant_id !== profile.tenant_id) continue;
      if (product.stock_qty > rule.min_qty) continue;

      // Check if there's already a pending PO for this product
      const { data: existingPOs } = await supabase
        .from("purchase_orders")
        .select("id, purchase_order_items!inner(product_id)")
        .eq("tenant_id", product.tenant_id)
        .in("status", ["draft", "sent", "confirmed"])
        .eq("purchase_order_items.product_id", product.id);

      if (existingPOs && existingPOs.length > 0) continue;

      // Generate PO number
      const { count } = await supabase
        .from("purchase_orders")
        .select("*", { count: "exact", head: true })
        .eq("tenant_id", product.tenant_id);

      const poNumber = `PO-AUTO-${String((count || 0) + 1).padStart(4, "0")}`;

      const { data: po, error: poErr } = await supabase
        .from("purchase_orders")
        .insert({
          tenant_id: product.tenant_id,
          partner_id: rule.vendor_id || null,
          order_number: poNumber,
          status: "draft",
          notes: `Auto-generated: ${product.name} stock (${product.stock_qty}) below minimum (${rule.min_qty})`,
        })
        .select("id")
        .single();

      if (poErr) {
        console.error(`Failed to create PO for ${product.name}:`, poErr);
        continue;
      }

      const subtotal = rule.reorder_qty * (product.cost || 0);
      await supabase.from("purchase_order_items").insert({
        order_id: po.id,
        product_id: product.id,
        quantity: rule.reorder_qty,
        unit_price: product.cost || 0,
        subtotal,
      });

      await supabase
        .from("purchase_orders")
        .update({ total: subtotal })
        .eq("id", po.id);

      await supabase
        .from("reorder_rules")
        .update({ last_triggered_at: new Date().toISOString() })
        .eq("id", rule.id);

      await supabase.from("activities").insert({
        tenant_id: product.tenant_id,
        entity_type: "purchase_order",
        entity_id: po.id,
        activity_type: "note",
        summary: `Auto-reorder: PO ${poNumber} created for ${product.name} (qty: ${rule.reorder_qty})`,
        created_by: callerUserId,
      });

      posCreated.push(poNumber);
    }

    return new Response(
      JSON.stringify({ success: true, pos_created: posCreated.length, details: posCreated }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    console.error("Auto-reorder error:", err);
    return new Response(
      JSON.stringify({ error: "internal_error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
