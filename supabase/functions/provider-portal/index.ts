// Provider portal data endpoint (NDIS layer). Self-contained (no _shared deps) so it
// deploys as a single file. A subcontractor/referrer provider logs in with their
// Supabase JWT and sees ONLY the participants allocated to their provider. The `ndis`
// schema is unexposed to PostgREST (ADR-001); this verifies the JWT then calls the
// service-role-only SECURITY DEFINER RPC public.ndis_provider_portal_data(uid).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (!jwt || jwt === anonKey) return json({ error: "unauthenticated" }, 401);

    const { data: userData, error: userErr } = await supabase.auth.getUser(jwt);
    const uid = userData?.user?.id;
    if (userErr || !uid) return json({ error: "unauthenticated" }, 401);

    const { data, error } = await supabase.rpc("ndis_provider_portal_data", { _user_id: uid });
    if (error) {
      console.error("[provider-portal] rpc error", error.code);
      return json({ error: "server_error" }, 500);
    }
    if (!data) return json({ provider: null, participants: [] }, 200);
    return json(data, 200);
  } catch (e) {
    console.error("[provider-portal] unhandled", (e as Error)?.message);
    return json({ error: "server_error" }, 500);
  }
});
