import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

serve(async (req) => {
  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  };
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const formData = await req.formData();
    const results: { path: string; ok: boolean; error?: string }[] = [];

    for (const [storagePath, file] of formData.entries()) {
      if (!(file instanceof File)) continue;
      const buffer = await file.arrayBuffer();
      const { error } = await supabase.storage
        .from("compliance-docs")
        .upload(storagePath, buffer, {
          contentType: "application/pdf",
          upsert: true,
        });
      results.push({ path: storagePath, ok: !error, error: error?.message });
    }

    return new Response(JSON.stringify({ uploaded: results.length, results }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
