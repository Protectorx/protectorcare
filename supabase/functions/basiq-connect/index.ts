import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";

const BASIQ_API_URL = "https://au-api.basiq.io";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );

    const {
      data: { user },
      error: userErr,
    } = await supabase.auth.getUser();
    if (userErr || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { tenantId } = await req.json();
    if (!tenantId) {
      return new Response(
        JSON.stringify({ error: "tenantId required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const BASIQ_API_KEY = Deno.env.get("BASIQ_API_KEY");
    if (!BASIQ_API_KEY) {
      return new Response(
        JSON.stringify({ error: "BASIQ_API_KEY not configured" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const adminClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // 1. Get Basiq server token
    const tokenRes = await fetch(`${BASIQ_API_URL}/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${BASIQ_API_KEY}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "basiq-version": "3.0",
      },
      body: "scope=SERVER_ACCESS",
    });

    if (!tokenRes.ok) {
      throw new Error(`Basiq auth failed: ${tokenRes.status}`);
    }
    const { access_token: basiqToken } = await tokenRes.json();

    // 2. Check if tenant already has a basiq user, otherwise create one
    const { data: profile } = await adminClient
      .from("profiles")
      .select("basiq_user_id")
      .eq("id", user.id)
      .single();

    let basiqUserId = profile?.basiq_user_id;

    if (!basiqUserId) {
      const createUserRes = await fetch(`${BASIQ_API_URL}/users`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${basiqToken}`,
          "Content-Type": "application/json",
          "basiq-version": "3.0",
        },
        body: JSON.stringify({
          email: user.email,
          mobile: "",
        }),
      });

      if (!createUserRes.ok) {
        const errText = await createUserRes.text();
        throw new Error(`Failed to create Basiq user: ${errText}`);
      }

      const basiqUser = await createUserRes.json();
      basiqUserId = basiqUser.id;

      // Store basiq_user_id on the profile
      await adminClient
        .from("profiles")
        .update({ basiq_user_id: basiqUserId })
        .eq("id", user.id);
    }

    // 3. Create a client token for the consent UI
    const clientTokenRes = await fetch(`${BASIQ_API_URL}/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${BASIQ_API_KEY}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "basiq-version": "3.0",
      },
      body: `scope=CLIENT_ACCESS&userId=${basiqUserId}`,
    });

    if (!clientTokenRes.ok) {
      throw new Error(`Failed to get Basiq client token: ${clientTokenRes.status}`);
    }

    const { access_token: clientToken } = await clientTokenRes.json();

    // 4. Return the consent URL for the frontend to open
    const consentUrl = `https://consent.basiq.io/home?token=${clientToken}`;

    return new Response(
      JSON.stringify({
        consentUrl,
        basiqUserId,
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (err: unknown) {
    console.error("basiq-connect error:", err);
    const msg = err instanceof Error ? err.message : "Unknown error";
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
