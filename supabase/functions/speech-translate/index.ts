import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

serveWithSentry("speech-translate", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    // Validate auth
    const authHeader = req.headers.get("authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "No authorization header" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const token = authHeader.replace("Bearer ", "");
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);
    if (authError || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json();
    const { text, source_language, target_language = "en", voice_note_id, client_id, shift_id, tenant_id } = body;

    if (!text || !tenant_id) {
      return new Response(JSON.stringify({ error: "text and tenant_id required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Resolve the caller's tenant server-side. The body tenant_id is
    // attacker-controlled and was previously only presence-checked, so the
    // service-role update below could overwrite ANY tenant's voice_notes row
    // (cross-tenant IDOR write). Refuse if it doesn't match the caller.
    const { data: callerProfile } = await supabase
      .from("profiles")
      .select("tenant_id")
      .eq("id", user.id)
      .single();
    const callerTenantId = callerProfile?.tenant_id ?? null;
    if (!callerTenantId || callerTenantId !== tenant_id) {
      return new Response(JSON.stringify({ error: "Forbidden" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!LOVABLE_API_KEY) {
      return new Response(JSON.stringify({ error: "LOVABLE_API_KEY not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let translatedText = text;
    let detectedLanguage = source_language || "en";

    // If text appears non-English or source_language is specified, translate
    const needsTranslation = source_language && source_language !== "en";

    if (needsTranslation) {
      // Use Lovable AI Gateway for translation
      const translationResponse = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${LOVABLE_API_KEY}`,
        },
        body: JSON.stringify({
          model: "google/gemini-2.5-flash",
          messages: [
            {
              role: "system",
              content: "You are a medical/care translation assistant. Translate the following text to English accurately. Preserve medical terminology and care-related context. Output ONLY the translated text, nothing else.",
            },
            {
              role: "user",
              content: `Translate from ${source_language} to English:\n\n${text}`,
            },
          ],
          max_tokens: 2000,
          temperature: 0.1,
        }),
      });

      if (translationResponse.ok) {
        const result = await translationResponse.json();
        translatedText = result.choices?.[0]?.message?.content?.trim() || text;
      }
    } else if (!source_language) {
      // Auto-detect language
      const detectResponse = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${LOVABLE_API_KEY}`,
        },
        body: JSON.stringify({
          model: "google/gemini-2.5-flash-lite",
          messages: [
            {
              role: "system",
              content: "Detect the language of the following text. Return ONLY the ISO 639-1 language code (e.g., 'en', 'zh', 'ar', 'vi'). If unsure, return 'en'.",
            },
            { role: "user", content: text },
          ],
          max_tokens: 10,
          temperature: 0,
        }),
      });

      if (detectResponse.ok) {
        const detectResult = await detectResponse.json();
        detectedLanguage = detectResult.choices?.[0]?.message?.content?.trim()?.toLowerCase() || "en";
      }

      // Translate if not English
      if (detectedLanguage !== "en") {
        const translationResponse = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${LOVABLE_API_KEY}`,
          },
          body: JSON.stringify({
            model: "google/gemini-2.5-flash",
            messages: [
              {
                role: "system",
                content: "You are a medical/care translation assistant. Translate the following text to English accurately. Preserve medical terminology. Output ONLY the translated text.",
              },
              { role: "user", content: `Translate from ${detectedLanguage} to English:\n\n${text}` },
            ],
            max_tokens: 2000,
            temperature: 0.1,
          }),
        });

        if (translationResponse.ok) {
          const result = await translationResponse.json();
          translatedText = result.choices?.[0]?.message?.content?.trim() || text;
        }
      }
    }

    // Store voice note record if ID provided
    if (voice_note_id) {
      await supabase
        .from("voice_notes")
        .update({
          original_text: text,
          original_language: detectedLanguage,
          translated_text: detectedLanguage !== "en" ? translatedText : null,
          translation_language: target_language,
          status: "completed",
        })
        .eq("id", voice_note_id)
        .eq("tenant_id", callerTenantId);
    }

    return new Response(
      JSON.stringify({
        original_text: text,
        original_language: detectedLanguage,
        translated_text: translatedText,
        was_translated: detectedLanguage !== "en",
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (err) {
    console.error("Speech-translate error:", err);
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : "Internal error" }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
