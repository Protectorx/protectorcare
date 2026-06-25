import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    // --- JWT validation ---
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

    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json();
    // Support both { messages: [...] } and { message: "string" } formats
    let messages: Array<{ role: string; content: string }> = [];
    if (Array.isArray(body?.messages)) {
      messages = body.messages;
    } else if (typeof body?.message === "string" && body.message.trim()) {
      messages = [{ role: "user", content: body.message + (body.context ? `\n\nContext: ${body.context}` : "") }];
    }
    const mode = body?.mode || "chat";
    // If caller sends message (not messages), they expect a JSON reply, not SSE stream
    const wantsStream = Array.isArray(body?.messages);
    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    if (!LOVABLE_API_KEY) throw new Error("LOVABLE_API_KEY is not configured");

    const systemPrompts: Record<string, string> = {
      chat: "You are ProtectorCare AI Assistant, a helpful care operations intelligence assistant integrated into an NDIS and aged care management platform. You help users with shift compliance, care plan insights, roster optimisation, incident analysis, and answering questions about their care operations. Keep responses clear, concise, and actionable. Use markdown formatting for readability.",
      summarize: "You are a business summarizer. Given text or data, provide a clear executive summary with key points and actionable insights. Be concise.",
      email: "You are a professional business email writer. Generate well-structured, professional emails based on the context provided. Include subject line suggestions.",
      classify: "You are a support ticket classifier. Analyze the ticket content and return the category, priority (low/medium/high/urgent), and suggested department assignment. Be precise.",
      forecast: "You are a business forecasting analyst. Analyze the data trends provided and give forecasts with confidence levels. Use data-driven reasoning.",
      care_notes: "You are a care documentation assistant for disability and aged care services. Given the client name, service type, shift duration, and care plan goals, generate a structured shift note. The note should be professional, factual, and follow NDIS/Aged Care documentation standards. Include: what support was provided, client engagement/response, any observations, and outcomes. Keep it 2-4 sentences. Do NOT include medical diagnoses or clinical assessments. Format as plain text, not markdown.",
      agent_assist: "You are a proactive ProtectorCare assistant. Analyze recent user activity, pending tasks, and system events to provide actionable suggestions. Focus on: upcoming deadlines, compliance gaps, workflow bottlenecks, and efficiency improvements. Be specific and data-driven.",
      security_review: "You are a ProtectorCare security analyst. Review security logs, access patterns, and system events to identify risks. Summarize threat levels, anomalies, and recommended actions. Be concise and prioritize critical issues.",
    };

    const systemPrompt = systemPrompts[mode] || systemPrompts.chat;

    const response = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${LOVABLE_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "google/gemini-3-flash-preview",
        messages: [
          { role: "system", content: systemPrompt },
          ...messages,
        ],
        stream: wantsStream,
      }),
    });

    if (!response.ok) {
      if (response.status === 429) {
        return new Response(JSON.stringify({ error: "Rate limit exceeded. Please try again in a moment." }), {
          status: 429,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (response.status === 402) {
        return new Response(JSON.stringify({ error: "AI credits exhausted. Please add credits in Settings." }), {
          status: 402,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const t = await response.text();
      console.error("AI gateway error:", response.status, t);
      return new Response(JSON.stringify({ error: "AI service temporarily unavailable" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (wantsStream) {
      return new Response(response.body, {
        headers: { ...corsHeaders, "Content-Type": "text/event-stream" },
      });
    }

    // Non-streaming: parse and return JSON reply
    const aiResult = await response.json();
    const reply = aiResult?.choices?.[0]?.message?.content || "";
    return new Response(JSON.stringify({ reply }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("ai-assistant error:", e);
    const errorMessage = e instanceof Error ? e.message : "Unknown error";
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
