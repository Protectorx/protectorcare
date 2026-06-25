import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json();
    const { access_token, action } = body;

    if (!access_token || typeof access_token !== "string") {
      return new Response(JSON.stringify({ error: "Invalid token" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // Validate token
    const { data: familyUser, error: fuErr } = await supabase
      .from("family_portal_users")
      .select("id, client_id, tenant_id, name")
      .eq("access_token", access_token)
      .eq("is_active", true)
      .maybeSingle();

    if (fuErr || !familyUser) {
      return new Response(JSON.stringify({ error: "Invalid or expired token" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // ─── Referral submission ───
    if (action === "referral") {
      const { referral } = body;
      if (!referral?.name || typeof referral.name !== "string" || referral.name.trim().length < 2) {
        return new Response(JSON.stringify({ error: "Full name is required" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      const { error: refErr } = await supabase.from("worker_referrals").insert({
        tenant_id: familyUser.tenant_id,
        submitted_by: familyUser.id,
        referral_type: "client",
        name: referral.name.trim(),
        contact: referral.phone || null,
        phone: referral.phone || null,
        address: referral.address || null,
        notes: referral.notes || null,
        care_type: referral.care_type || "ndis",
        source: "family",
        status: "pending",
      });

      if (refErr) {
        console.error("Referral insert error:", refErr);
        return new Response(JSON.stringify({ error: "Failed to save referral" }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // ─── Feedback submission (default) ───
    const { shift_id, rating, comment } = body;
    if (!rating || !["positive", "issue"].includes(rating)) {
      return new Response(JSON.stringify({ error: "Rating must be 'positive' or 'issue'" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const { error: insertErr } = await supabase.from("family_portal_feedback").insert({
      tenant_id: familyUser.tenant_id,
      family_user_id: familyUser.id,
      client_id: familyUser.client_id,
      shift_id: shift_id || null,
      rating,
      comment: comment || null,
    });

    if (insertErr) {
      return new Response(JSON.stringify({ error: "Failed to save feedback" }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (rating === "issue") {
      await supabase.from("activities").insert({
        tenant_id: familyUser.tenant_id,
        entity_type: "family_feedback",
        entity_id: familyUser.client_id,
        activity_type: "note",
        summary: `⚠️ Family feedback issue reported by ${familyUser.name} for shift ${shift_id || "general"}`,
      });
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  } catch (err) {
    return new Response(JSON.stringify({ error: "Internal server error" }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
