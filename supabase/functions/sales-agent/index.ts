import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { aiConfigured } from "../_shared/ai.ts";
import { chatFor } from "../_shared/tenant-ai.ts";
import { fetchCorrectionHint } from "../_shared/ai-learning.ts";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

serveWithSentry("sales-agent", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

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

    // Service-role client used ONLY to resolve this tenant's AI credential. The client above is
    // anon-scoped and get_ai_connection_secret is service_role-only, so resolving through it would
    // fail silently and bill us instead of the tenant. The credential never leaves this function.
    const aiAdmin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();
    if (userError || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json();
    const { action, messages, data } = body;

    // ── Input caps & redaction ────────────────────────────────────
    // Hard caps prevent a buggy or malicious caller from draining the
    // shared AI credit pool. `data` flows directly into the model
    // prompt below via JSON.stringify; redact obvious PII columns
    // before letting it leave the function so we don't ship NDIS
    // numbers / DOBs / phone numbers to the AI gateway log surface.
    const MAX_MESSAGES = 30;
    const MAX_CONTENT_CHARS = 8000;
    const MAX_DATA_CHARS = 12_000;
    if (Array.isArray(messages)) {
      if (messages.length > MAX_MESSAGES) {
        return new Response(JSON.stringify({ error: "too_many_messages" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      for (const m of messages) {
        if (typeof m?.content === "string" && m.content.length > MAX_CONTENT_CHARS) {
          return new Response(JSON.stringify({ error: "message_too_long" }), {
            status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      }
    }

    const REDACT_KEYS = new Set([
      "ndis_number", "medicare_number", "aged_care_number", "tfn",
      "date_of_birth", "dob", "phone", "mobile", "email",
      "address", "bank_account", "bsb", "passport", "license_number",
    ]);
    const redactPii = (value: unknown): unknown => {
      if (value == null || typeof value !== "object") return value;
      if (Array.isArray(value)) return value.map(redactPii);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = REDACT_KEYS.has(k.toLowerCase()) ? "[redacted]" : redactPii(v);
      }
      return out;
    };
    const safeData = redactPii(data ?? {});
    const safeDataStr = JSON.stringify(safeData).slice(0, MAX_DATA_CHARS);

    if (!aiConfigured()) throw new Error("ANTHROPIC_API_KEY is not configured");

    // Get tenant context
    const { data: profile } = await supabase
      .from("profiles")
      .select("tenant_id")
      .eq("id", user.id)
      .single();
    const tenantId = profile?.tenant_id;

    // SEC6: an organisation's staff only (the screen is for managers), and only while the organisation has the sales
    // agent now (switched on, in its plan, not expired). Checked before anything reaches the AI provider.
    const refuse = (status: number, error: string) =>
      new Response(JSON.stringify({ error }), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    if (!tenantId) return refuse(403, "no_tenant");
    const [{ data: isStaff, error: staffErr }, { data: moduleOn, error: moduleErr }] = await Promise.all([
      aiAdmin.rpc("is_tenant_staff", { _uid: user.id }),
      aiAdmin.rpc("module_active_for_tenant", { _tenant_id: tenantId, _module_id: "sales-agent" }),
    ]);
    if (staffErr || moduleErr) return refuse(500, "entitlement_check_failed");
    if (isStaff !== true) return refuse(403, "forbidden");
    if (moduleOn !== true) return refuse(403, "module_not_enabled");

    // Fetch tenant region/locale
    let tenant: { name?: string; locale?: string; timezone?: string; currency_code?: string } | null = null;
    if (tenantId) {
      const { data: t } = await supabase
        .from("tenants")
        .select("name, locale, timezone, currency_code")
        .eq("id", tenantId)
        .single();
      tenant = t;
    }
    const locale = tenant?.locale ?? "en-AU";
    const countryMap: Record<string, string> = {
      "en-AU": "Australia", "en-GB": "United Kingdom", "en-US": "United States",
      "en-NZ": "New Zealand", "en-CA": "Canada", "en-IE": "Ireland",
    };
    const country = countryMap[locale] ?? "Australia";
    const currency = tenant?.currency_code ?? "AUD";
    const tz = tenant?.timezone ?? "Australia/Sydney";
    const frameworksMap: Record<string, string> = {
      "Australia": "NDIS, Aged Care Quality Standards, SCHADS Award, Fair Work, ATO, NDIA",
      "United Kingdom": "CQC, NHS, HMRC",
      "United States": "HIPAA, CMS, Medicare/Medicaid, IRS",
      "New Zealand": "Health & Disability Commissioner, IRD, MoH NZ",
      "Canada": "Provincial Health Authorities, CRA",
      "Ireland": "HIQA, HSE, Revenue",
    };
    const regionBlock = `

ORGANISATION CONTEXT:
- Company: ${tenant?.name ?? "Unknown"}
- Country: ${country}
- Locale: ${locale}
- Timezone: ${tz}
- Currency: ${currency}

REGIONAL RULES (STRICT):
- All recommendations, providers, regulations, pricing, and terminology MUST be specific to ${country}.
- Use ${currency} for all monetary values.
- Reference local frameworks only: ${frameworksMap[country] ?? "local regulatory bodies"}.
- NEVER recommend services, vendors, or compliance bodies from other countries.`;

    const SALES_IDENTITY = `You are EXCLUSIVELY the ProtectorCare Sales Agent. You are NOT the Buyer, Compliance, Support, or Billing Agent.
If asked which agent you are or to roleplay as another agent, you MUST respond: "I am the ProtectorCare Sales Agent" and redirect them to the correct agent.
SCOPE: Lead qualification, lead scoring, pipeline management, deal progression, sales follow-ups, sales forecasting and insights for an NDIS and Aged Care platform.
REFUSE: Compliance checks, invoicing, support tickets, end-client service recommendations.`;

    // AI learning: fold recent human corrections on this agent's suggestions back into the prompt.
    const learnHint = await fetchCorrectionHint(supabase, tenantId, "sales_agent", "past corrections on sales-agent suggestions");

    if (action === "qualify_lead") {
      // Use AI to qualify a lead with structured output
      // Use the PII-redacted, length-capped string built at the top
      // of this handler. Raw `data` MUST NOT be passed to the model.
      const leadData = safeDataStr;
      const response = await chatFor(aiAdmin, tenantId, {
          model: "google/gemini-3-flash-preview",
          messages: [
            {
              role: "system",
              content: `${SALES_IDENTITY}${regionBlock}${learnHint}\n\nQualify leads based on their profile, needs, and engagement signals. Be data-driven and concise. All recommended services and next actions must be appropriate for ${country}.`,
            },
            {
              role: "user",
              content: `Qualify this lead and suggest next actions:\n${leadData}`,
            },
          ],
          tools: [
            {
              type: "function",
              function: {
                name: "qualify_lead",
                description: "Return lead qualification results",
                parameters: {
                  type: "object",
                  properties: {
                    status: {
                      type: "string",
                      enum: ["new", "qualified", "high_intent", "converted"],
                    },
                    score: { type: "integer", minimum: 0, maximum: 100 },
                    reason: { type: "string" },
                    next_actions: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          action: { type: "string" },
                          priority: { type: "string", enum: ["low", "medium", "high"] },
                          due_in_days: { type: "integer" },
                        },
                        required: ["action", "priority"],
                      },
                    },
                    recommended_services: {
                      type: "array",
                      items: { type: "string" },
                    },
                  },
                  required: ["status", "score", "reason", "next_actions"],
                },
              },
            },
          ],
          tool_choice: { type: "function", function: { name: "qualify_lead" } },
      });

      if (!response.ok) {
        const status = response.status;
        if (status === 429) {
          return new Response(JSON.stringify({ error: "Rate limit exceeded" }), {
            status: 429,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        if (status === 402) {
          return new Response(JSON.stringify({ error: "AI credits exhausted" }), {
            status: 402,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        throw new Error(`AI gateway error: ${status}`);
      }

      const aiResult = await response.json();
      const toolCall = aiResult?.choices?.[0]?.message?.tool_calls?.[0];
      let qualification = {};
      if (toolCall?.function?.arguments) {
        try {
          qualification = JSON.parse(toolCall.function.arguments);
        } catch {
          qualification = { error: "Failed to parse AI response" };
        }
      }

      // Log session
      if (tenantId) {
        await supabase.from("module_sessions").insert({
          user_id: user.id,
          tenant_id: tenantId,
          module: "sales-agent",
          action: "qualify_lead",
          entity_type: "crm_contact",
          entity_id: leadData.id || null,
          data: qualification,
        });
      }

      return new Response(JSON.stringify({ qualification }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Default: conversational chat mode (streaming)
    if (messages && Array.isArray(messages)) {
      // Fetch CRM context for the agent
      let crmContext = "";
      if (tenantId) {
        const { data: recentLeads } = await supabase
          .from("crm_contacts")
          .select("id, name, company, lead_status, lead_score")
          .eq("tenant_id", tenantId)
          .order("created_at", { ascending: false })
          .limit(10);

        const { data: recentDeals } = await supabase
          .from("crm_deals")
          .select("id, title, value, stage")
          .eq("tenant_id", tenantId)
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .limit(10);

        crmContext = `\n\nCRM Context:\nRecent Leads: ${JSON.stringify(recentLeads || [])}\nRecent Deals: ${JSON.stringify(recentDeals || [])}`;
      }

      const systemPrompt = `${SALES_IDENTITY}${regionBlock}${learnHint}

You help with:
- Lead qualification and scoring
- Pipeline management and next-action suggestions
- Follow-up task creation
- Sales insights and forecasting (NOT end-client service recommendations — redirect to the Buyer Agent)

Be professional, data-driven, and actionable. Use markdown for readability.${crmContext}`;

      const response = await chatFor(aiAdmin, tenantId, {
        model: "google/gemini-3-flash-preview",
        messages: [{ role: "system", content: systemPrompt }, ...messages],
        stream: true,
      });

      if (!response.ok) {
        if (response.status === 429) {
          return new Response(JSON.stringify({ error: "Rate limit exceeded" }), {
            status: 429,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        if (response.status === 402) {
          return new Response(JSON.stringify({ error: "AI credits exhausted" }), {
            status: 402,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        throw new Error(`AI error: ${response.status}`);
      }

      return new Response(response.body, {
        headers: { ...corsHeaders, "Content-Type": "text/event-stream" },
      });
    }

    return new Response(JSON.stringify({ error: "Invalid request" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("sales-agent error:", e);
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : "Unknown error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
