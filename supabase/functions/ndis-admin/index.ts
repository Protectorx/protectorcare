// NDIS provider-admin endpoint (PRTCAS side). Self-contained single-file deploy.
// Gates the caller to platform_admin, then dispatches to the service-role-only
// ndis_admin_* RPCs (the `ndis` schema is unexposed to PostgREST).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  try {
    const supabase = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"));
    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (!jwt || jwt === anonKey) return json({ error: "unauthenticated" }, 401);
    const { data: userData, error: userErr } = await supabase.auth.getUser(jwt);
    const uid = userData?.user?.id;
    if (userErr || !uid) return json({ error: "unauthenticated" }, 401);
    const { data: roleRow } = await supabase.from("user_roles").select("role").eq("user_id", uid).eq("role", "platform_admin").limit(1);
    if (!roleRow?.length) return json({ error: "forbidden" }, 403);
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");
    if (action === "overview") {
      const { data, error } = await supabase.rpc("ndis_admin_overview");
      if (error) return json({ error: "server_error" }, 500);
      return json({ providers: data ?? [] });
    }
    if (action === "create_provider") {
      const { data, error } = await supabase.rpc("ndis_admin_create_provider", { _entity_name: String(body.entity_name || "").trim(), _abn: String(body.abn || ""), _kind: String(body.kind || "subcontractor"), _supplier_type: String(body.supplier_type || "organisation") });
      if (error) return json({ error: "server_error" }, 500);
      return json({ id: data });
    }
    if (action === "link_user") {
      const { data, error } = await supabase.rpc("ndis_admin_link_user", { _provider_id: body.provider_id, _email: String(body.email || "") });
      if (error) return json({ error: "server_error" }, 500);
      return json(data);
    }
    if (action === "allocate") {
      const { data, error } = await supabase.rpc("ndis_admin_allocate", { _provider_id: body.provider_id, _participant_id: body.participant_id, _by: uid });
      if (error) return json({ error: "server_error" }, 500);
      return json(data);
    }
    if (action === "end_allocation") {
      const { data, error } = await supabase.rpc("ndis_admin_end_allocation", { _allocation_id: body.allocation_id });
      if (error) return json({ error: "server_error" }, 500);
      return json(data);
    }
    if (action === "allocatable_clients") {
      const { data: prof } = await supabase.from("profiles").select("tenant_id").eq("id", uid).single();
      const tenantId = prof?.tenant_id;
      if (!tenantId) return json({ clients: [] });
      // Masked NDIS only (plaintext nulled at rest); the allocation picker never needs the full value.
      const { data } = await supabase.from("clients").select("id, name, ndis_number:ndis_number_mask").eq("tenant_id", tenantId).order("name").limit(500);
      return json({ clients: data ?? [] });
    }
    if (action === "oversight") {
      const { data, error } = await supabase.rpc("ndis_contractor_oversight");
      if (error) return json({ error: "server_error" }, 500);
      return json({ oversight: data ?? [] });
    }
    return json({ error: "unknown_action" }, 400);
  } catch (e) {
    console.error("[ndis-admin] unhandled", e?.message);
    return json({ error: "server_error" }, 500);
  }
});
