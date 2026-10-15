import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serveWithSentry("family-portal-feedback", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({} as any));
    const { access_token, action } = body;

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const SEL = "id, client_id, tenant_id, name";
    let familyUser: any = null;

    // Primary: logged-in family member (JWT). Ignore the anon/publishable key.
    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (jwt && jwt !== anonKey) {
      const { data: userData } = await supabase.auth.getUser(jwt);
      const uid = userData?.user?.id;
      if (uid) {
        const { data: rows } = await supabase.from("family_portal_users").select(SEL)
          .eq("user_id", uid).eq("is_active", true)
          // Same validity as the phone portal (_mportal_viewer): a withdrawn, unapproved or expired
          // contact keeps no access just because their login still works.
          .is("revoked_at", null).eq("approval_status", "approved")
          .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`).order("created_at", { ascending: false }).limit(1);
        familyUser = rows?.[0] || null;
      }
    }

    // Fallback: legacy access token. Resolve via family_portal_user_from_token,
    // which hash-matches the token AND enforces revoked_at/expires_at — the inline
    // is_active-only query let revoked/expired tokens keep writing feedback/
    // referrals (CSO #6 / P1-13, fixed in 20260703000100).
    if (!familyUser) {
      if (!access_token || typeof access_token !== "string") {
        return new Response(JSON.stringify({ error: "Missing authentication" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      const { data: resolved } = await supabase.rpc("family_portal_user_from_token", { _token: access_token });
      const tokenUser = Array.isArray(resolved) ? resolved[0] : resolved;
      if (tokenUser?.user_id) {
        const { data: fu } = await supabase.from("family_portal_users").select(SEL)
          .eq("id", tokenUser.user_id).maybeSingle();
        familyUser = fu || null;
      }
    }

    if (!familyUser) {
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

    // Column names must match the family_portal_feedback schema: portal_user_id
    // (FK to family_portal_users.id) and comments (not family_user_id/comment).
    const { error: insertErr } = await supabase.from("family_portal_feedback").insert({
      tenant_id: familyUser.tenant_id,
      portal_user_id: familyUser.id,
      client_id: familyUser.client_id,
      shift_id: shift_id || null,
      rating,
      comments: comment || null,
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

  } catch (_err) {
    return new Response(JSON.stringify({ error: "Internal server error" }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
