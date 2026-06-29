import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
// CORS allowlist. PHI endpoint — never `*`.
const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "https://protectorcare.com.au")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

function buildCors(origin: string | null): Record<string, string> {
  const allowed = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0] ?? "";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

serveWithSentry("family-portal-feedback", async (req) => {
  const corsHeaders = buildCors(req.headers.get("origin"));
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({} as any));
    const { access_token, action } = body;

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const SEL = "id, client_id, tenant_id, name, is_active, revoked_at, expires_at";
    let familyUser: { id: string; client_id: string | null; tenant_id: string; name: string | null } | null = null;

    const acceptRow = (row: any) => {
      if (!row || !row.is_active) return null;
      if (row.revoked_at) return null;
      if (row.expires_at && new Date(row.expires_at) < new Date()) return null;
      return row;
    };

    // Primary: logged-in family member (JWT). Ignore the anon/publishable key.
    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (jwt && jwt !== anonKey) {
      const { data: userData } = await supabase.auth.getUser(jwt);
      const uid = userData?.user?.id;
      if (uid) {
        const { data: rows } = await supabase.from("family_portal_users").select(SEL)
          .eq("user_id", uid).order("created_at", { ascending: false }).limit(1);
        familyUser = acceptRow(rows?.[0]);
      }
    }

    // Fallback: legacy token (hash, then plaintext).
    if (!familyUser) {
      if (!access_token || typeof access_token !== "string") {
        return new Response(JSON.stringify({ error: "Missing authentication" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      const tokenHash = await sha256Hex(access_token);
      const { data: byHash } = await supabase.from("family_portal_users").select(SEL)
        .eq("access_token_hash", tokenHash).maybeSingle();
      familyUser = acceptRow(byHash);
      if (!familyUser) {
        const { data: byPlain } = await supabase.from("family_portal_users").select(SEL)
          .eq("access_token", access_token).maybeSingle();
        familyUser = acceptRow(byPlain);
      }
    }

    if (!familyUser) {
      return new Response(JSON.stringify({ error: "Invalid or expired token" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // Update last_used_at (best-effort).
    await supabase
      .from("family_portal_users")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", familyUser.id);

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
