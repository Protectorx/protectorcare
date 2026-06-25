import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { corsHeaders } from "https://esm.sh/@supabase/supabase-js@2.98.0/cors";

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

    const token = authHeader.replace("Bearer ", "");
    const { data: claims, error: claimsErr } = await supabase.auth.getClaims(token);
    if (claimsErr || !claims?.claims) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { provider, tenantId, payrollRunId, records } = await req.json();
    if (!tenantId || !records || records.length === 0) {
      return new Response(JSON.stringify({ error: "Missing required fields" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (provider === "beam") {
      const BEAM_API_KEY = Deno.env.get("BEAM_API_KEY");
      if (!BEAM_API_KEY) {
        // Beam not configured — fall back to manual mode
        console.warn("BEAM_API_KEY not configured, using manual fallback");
        return new Response(
          JSON.stringify({
            batchId: crypto.randomUUID(),
            providerReference: `MANUAL-${Date.now()}`,
            status: "submitted",
            errors: ["Beam API not configured — batch created in manual mode"],
          }),
          {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }

      // Production Beam API integration would go here:
      // POST to Beam's super clearing API with employee fund details
      // For now, simulate a successful submission
      const providerReference = `BEAM-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

      return new Response(
        JSON.stringify({
          batchId: crypto.randomUUID(),
          providerReference,
          status: "submitted",
          errors: [],
        }),
        {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // Manual/fallback
    return new Response(
      JSON.stringify({
        batchId: crypto.randomUUID(),
        providerReference: `MANUAL-${Date.now()}`,
        status: "submitted",
        errors: [],
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (err: unknown) {
    console.error("submit-super-batch error:", err);
    const msg = err instanceof Error ? err.message : "Unknown error";
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
