import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

import { aiConfigured } from "../_shared/ai.ts";
import { chatFor } from "../_shared/tenant-ai.ts";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

serveWithSentry("speech-translate", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const body = await req.json();
    const { text, source_language, target_language = "en", voice_note_id, tenant_id, worker_session_token } = body;
    const json = (status: number, payload: unknown) =>
      new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    if (!text || typeof text !== "string") return json(400, { error: "text required" });
    if (text.length > 4000) return json(413, { error: "text too long" });

    // Two ways in: a signed-in user (web), or the mobile worker app's PIN session token, which is
    // validated here — the app has no Supabase login. Either way the tenant comes from the server,
    // never from the body (the body tenant_id was once trusted for a service-role write).
    let callerTenantId: string | null = null;
    let viaWorkerSession = false;
    if (typeof worker_session_token === "string" && worker_session_token) {
      const { data: rows } = await supabase.rpc("worker_mobile_validate_session", { _session_token: worker_session_token });
      const row = Array.isArray(rows) ? rows[0] : null;
      if (!row?.tenant_id) return json(401, { error: "Unauthorized" });
      callerTenantId = row.tenant_id;
      viaWorkerSession = true;
    } else {
      const authHeader = req.headers.get("authorization");
      if (!authHeader) return json(401, { error: "No authorization header" });
      const { data: { user }, error: authError } = await supabase.auth.getUser(authHeader.replace("Bearer ", ""));
      if (authError || !user) return json(401, { error: "Unauthorized" });
      if (!tenant_id) return json(400, { error: "tenant_id required" });
      const { data: callerProfile } = await supabase.from("profiles").select("tenant_id").eq("id", user.id).single();
      callerTenantId = callerProfile?.tenant_id ?? null;
      if (!callerTenantId || callerTenantId !== tenant_id) return json(403, { error: "Forbidden" });
    }

    if (!aiConfigured()) {
      return new Response(JSON.stringify({ error: "ANTHROPIC_API_KEY not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let translatedText = text;
    let detectedLanguage = source_language || "en";

    // If text appears non-English or source_language is specified, translate
    const needsTranslation = source_language && source_language !== "en";

    if (needsTranslation) {
      // Translate via the AI provider (Anthropic)
      const translationResponse = await chatFor(supabase, callerTenantId, {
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
      });

      if (translationResponse.ok) {
        const result = await translationResponse.json();
        translatedText = result.choices?.[0]?.message?.content?.trim() || text;
      }
    } else if (!source_language) {
      // Auto-detect language
      const detectResponse = await chatFor(supabase, callerTenantId, {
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
      });

      if (detectResponse.ok) {
        const detectResult = await detectResponse.json();
        detectedLanguage = detectResult.choices?.[0]?.message?.content?.trim()?.toLowerCase() || "en";
      }

      // Translate if not English
      if (detectedLanguage !== "en") {
        const translationResponse = await chatFor(supabase, callerTenantId, {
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
        });

        if (translationResponse.ok) {
          const result = await translationResponse.json();
          translatedText = result.choices?.[0]?.message?.content?.trim() || text;
        }
      }
    }

    // Store voice note record if ID provided (web path only — the mobile app keeps drafts on the phone)
    if (voice_note_id && !viaWorkerSession) {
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
