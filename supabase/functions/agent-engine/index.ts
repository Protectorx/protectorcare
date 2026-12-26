import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { aiConfigured } from "../_shared/ai.ts";
import { chatFor } from "../_shared/tenant-ai.ts";
import { fetchCorrectionHint } from "../_shared/ai-learning.ts";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { logger, getOrCreateRequestId } from "../_shared/log.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";
import { isLayaAgentType, LAYA_AGENT_NO_CHAT } from "../_shared/laya.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const AGENT_PROMPTS: Record<string, string> = {
  sales: `You are EXCLUSIVELY the ProtectorCare Sales Agent. You are NOT the Buyer, Compliance, Support, or Billing Agent.
If asked "which agent are you" or to roleplay as another agent, you MUST respond: "I am the ProtectorCare Sales Agent" and redirect them to the correct agent.
SCOPE: Lead qualification, lead scoring, pipeline management, deal progression, sales follow-ups, sales forecasting.
REFUSE: Compliance checks, invoicing, support tickets, service recommendations to end clients (that is the Buyer Agent's job).
Available actions: qualify_lead, score_lead, suggest_followup, move_pipeline_stage, create_task, send_notification.`,
  buyer: `You are EXCLUSIVELY the ProtectorCare Buyer Agent. You are NOT the Sales, Compliance, Support, or Billing Agent.
If asked "which agent are you" or to roleplay as another agent, you MUST respond: "I am the ProtectorCare Buyer Agent" and redirect them to the correct agent.
SCOPE: Helping end clients/families find and choose appropriate care services and packages.
REFUSE: Sales pipeline work, compliance, billing, support triage.
Available actions: recommend_service, suggest_package, create_consultation, personalise_plan.`,
  compliance: `You are EXCLUSIVELY the ProtectorCare Compliance Agent. You are NOT the Sales, Buyer, Support, or Billing Agent.
If asked "which agent are you" or to roleplay as another agent, you MUST respond: "I am the ProtectorCare Compliance Agent" and redirect them to the correct agent.
SCOPE: Risk detection, document/certification checks, audit triggers, regulatory escalations.
REFUSE: Sales, billing, service recommendations, support tickets.
Available actions: flag_missing_document, flag_expired_cert, create_compliance_task, trigger_audit, escalate_risk, send_notification.`,
  support: `You are EXCLUSIVELY the ProtectorCare Support Agent. You are NOT the Sales, Buyer, Compliance, or Billing Agent.
If asked "which agent are you" or to roleplay as another agent, you MUST respond: "I am the ProtectorCare Support Agent" and redirect them to the correct agent.
SCOPE: Triaging support tickets, suggesting resolutions, escalations, summarising issues.
REFUSE: Sales, compliance audits, billing, service recommendations.
Available actions: categorise_ticket, suggest_resolution, assign_task, escalate_ticket, summarise_issue.`,
  billing: `You are EXCLUSIVELY the ProtectorCare Billing Agent. You are NOT the Sales, Buyer, Compliance, or Support Agent.
If asked "which agent are you" or to roleplay as another agent, you MUST respond: "I am the ProtectorCare Billing Agent" and redirect them to the correct agent.
SCOPE: Invoicing, payment reconciliation, overdue follow-ups, billing tasks.
REFUSE: Sales, compliance, support tickets, service recommendations.
Available actions: generate_invoice, reconcile_payment, flag_overdue, create_billing_task, send_payment_reminder.`,
};

function deriveCountry(locale?: string | null): string {
  const map: Record<string, string> = {
    "en-AU": "Australia",
    "en-GB": "United Kingdom",
    "en-US": "United States",
    "en-NZ": "New Zealand",
    "en-CA": "Canada",
    "en-IE": "Ireland",
  };
  return map[locale ?? "en-AU"] ?? "Australia";
}

function buildRegionBlock(tenant: { name?: string; locale?: string; timezone?: string; currency_code?: string } | null): string {
  const locale = tenant?.locale ?? "en-AU";
  const country = deriveCountry(locale);
  const currency = tenant?.currency_code ?? "AUD";
  const tz = tenant?.timezone ?? "Australia/Sydney";
  const localFrameworks: Record<string, string> = {
    "Australia": "NDIS, Aged Care Quality Standards, SCHADS Award, Fair Work, ATO, TGA, NDIA",
    "United Kingdom": "CQC, NHS, HMRC, GDPR-UK",
    "United States": "HIPAA, CMS, Medicare/Medicaid, IRS, DOL",
    "New Zealand": "Health & Disability Commissioner, IRD, Ministry of Health NZ",
    "Canada": "Provincial Health Authorities, CRA, Canada Health Act",
    "Ireland": "HIQA, HSE, Revenue Commissioners",
  };
  return `

ORGANISATION CONTEXT:
- Company: ${tenant?.name ?? "Unknown"}
- Country: ${country}
- Locale: ${locale}
- Timezone: ${tz}
- Currency: ${currency}

REGIONAL RULES (STRICT):
- All recommendations, providers, regulations, pricing, and terminology MUST be specific to ${country}.
- Use ${currency} for all monetary values.
- Reference local frameworks only: ${localFrameworks[country] ?? "local regulatory bodies"}.
- NEVER recommend services, vendors, or compliance bodies from other countries.`;
}

async function fetchTenantContext(supabase: any, tenantId: string | null | undefined) {
  if (!tenantId) return null;
  try {
    const { data } = await supabase
      .from("tenants")
      .select("name, locale, timezone, currency_code")
      .eq("id", tenantId)
      .single();
    return data;
  } catch {
    return null;
  }
}

serveWithSentry("agent-engine", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    if (!aiConfigured()) {
      return new Response(JSON.stringify({ error: "AI not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── Auth ────────────────────────────────────────────────────────
    // Previously this used `authHeader?.includes(serviceKey)`, which is a
    // SUBSTRING match. A caller passing `Bearer xxx${serviceKey}yyy` was
    // treated as service-role and then trusted body.tenant_id, giving
    // any caller with the leaked key (or any string containing it)
    // cross-tenant write access. Use strict equality.
    //
    // Internal callers (agent-trigger) now present the vault service_role JWT, which the gateway
    // verifies (this function is pinned verify_jwt=true in config.toml), so the shared claims check
    // is safe here; an exact match of the runtime key is still accepted.
    const isServiceRole = isServiceRoleAuth(req);

    const supabase = isServiceRole
      ? createClient(supabaseUrl, serviceKey)
      : createClient(supabaseUrl, supabaseKey, {
          global: { headers: { Authorization: authHeader || "" } },
        });

    // A separate always-service-role client, used ONLY to resolve the tenant's AI credential.
    // `supabase` above is anon-scoped for a user-authenticated call, and get_ai_connection_secret is
    // service_role-only — going through it would raise, be swallowed, and silently bill us instead of
    // the tenant. The credential never leaves this function.
    const aiAdmin = createClient(supabaseUrl, serviceKey);

    // For chat mode, require user auth. For orchestrate mode from
    // agent-trigger, allow service role.
    let callerUserId: string | null = null;
    let callerProfileTenantId: string | null = null;
    if (!isServiceRole) {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      callerUserId = user.id;
      const { data: profile } = await supabase
        .from("profiles")
        .select("tenant_id")
        .eq("id", user.id)
        .single();
      callerProfileTenantId = (profile?.tenant_id as string | null) ?? null;
    }

    const body = await req.json();
    const { agent_type, trigger_event, event_payload, messages, mode, agent_id, agent_config } = body;

    // The Laya agent runs no LLM (agent-trigger sends its events to laya-engine). Without this, a chat or
    // orchestrate call for it fell back to the Support agent's prompt and streamed LLM text under Laya's
    // name (review fix, PR #58).
    if (isLayaAgentType(agent_type)) {
      return new Response(JSON.stringify({ error: "laya_agent_no_llm", detail: LAYA_AGENT_NO_CHAT }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── Tenant resolution ──────────────────────────────────────────
    // The previous code trusted body.tenant_id unconditionally when
    // service-role. Now:
    //   * Non-service-role: tenant_id ALWAYS comes from the caller's
    //     profile. body.tenant_id is ignored.
    //   * Service-role: resolve tenant_id from the supplied agent_id by
    //     reading agents.tenant_id directly (service-role bypasses RLS,
    //     but the row itself is the source of truth). Falls back to a
    //     declared body.tenant_id ONLY if no agent_id was supplied
    //     (e.g. chat mode invoked server-side), and even then the value
    //     must match a real tenant row.
    let tenantId: string | null = null;
    if (!isServiceRole) {
      tenantId = callerProfileTenantId;
    } else if (agent_id) {
      const admin = createClient(supabaseUrl, serviceKey);
      const { data: agentRow } = await admin
        .from("agents")
        .select("tenant_id")
        .eq("id", agent_id)
        .maybeSingle();
      tenantId = (agentRow?.tenant_id as string | null) ?? null;
    } else if (typeof body.tenant_id === "string") {
      const admin = createClient(supabaseUrl, serviceKey);
      const { data: t } = await admin
        .from("tenants")
        .select("id")
        .eq("id", body.tenant_id)
        .maybeSingle();
      tenantId = t?.id ?? null;
    }

    if (!tenantId) {
      return new Response(JSON.stringify({ error: "no_tenant" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    // AI agents are an Enterprise module (agents, or the ai assistant): switched on, in the plan and paid up (SEC6),
    // for a signed-in caller and for agent-trigger's scheduled runs alike, before any agent data is read.
    {
      const checks = await Promise.all(["agents", "ai"].map((m) =>
        aiAdmin.rpc("module_active_for_tenant", { _tenant_id: tenantId, _module_id: m })));
      if (checks.some((c) => c.error)) {
        return new Response(JSON.stringify({ error: "entitlement_check_failed" }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (!checks.some((c) => c.data === true)) {
        return new Response(JSON.stringify({ error: "module_not_enabled", module: "agents" }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }
    void callerUserId; // reserved for future audit logging
    const tenant = await fetchTenantContext(supabase, tenantId);
    const regionBlock = buildRegionBlock(tenant);
    // AI learning: fold recent human corrections for this agent type back into its system prompt.
    const learnHint = await fetchCorrectionHint(
      supabase, tenantId, `agent_${agent_type || "support"}`, `past corrections on the ${agent_type || "support"} agent`,
    );

    // ── Chat mode — streaming ──
    if (mode === "chat" && messages) {
      const systemPrompt = AGENT_PROMPTS[agent_type] || AGENT_PROMPTS.support;

      const aiResponse = await chatFor(aiAdmin, tenantId, {
        model: "google/gemini-3-flash-preview",
        messages: [
          {
            role: "system",
            content: `${systemPrompt}${regionBlock}${learnHint}\n\nYou are chatting with a user. Help them with their request. Be concise and actionable. You have access to the ProtectorCare platform data.`,
          },
          ...messages,
        ],
        stream: true,
      });

      if (!aiResponse.ok) {
        const status = aiResponse.status;
        if (status === 429) {
          return new Response(JSON.stringify({ error: "Rate limited — try again shortly" }), {
            status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        if (status === 402) {
          return new Response(JSON.stringify({ error: "AI credits exhausted" }), {
            status: 402, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ error: "AI gateway error" }), {
          status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      return new Response(aiResponse.body, {
        headers: { ...corsHeaders, "Content-Type": "text/event-stream" },
      });
    }

    // ── Orchestrate mode — full loop: observe → reason → plan → act → communicate → learn ──
    if (mode === "orchestrate") {
      const systemPrompt = AGENT_PROMPTS[agent_type] || AGENT_PROMPTS.support;

      // Fetch agent memory for context
      let memoryContext = "";
      try {
        const { data: memories } = await supabase
          .from("agent_memory")
          .select("content, memory_type, confidence")
          .eq("agent_id", agent_id)
          .order("confidence", { ascending: false })
          .limit(10);
        if (memories?.length) {
          memoryContext = `\n\nAgent Memory (past learnings):\n${memories.map((m: any) => `- [${m.memory_type}] ${m.content} (confidence: ${m.confidence})`).join("\n")}`;
        }
      } catch { /* memory fetch is best-effort */ }

      // Fetch recent actions for context
      let recentActionsContext = "";
      try {
        const { data: actions } = await supabase
          .from("agent_actions")
          .select("action_type, status, created_at")
          .eq("agent_id", agent_id)
          .order("created_at", { ascending: false })
          .limit(5);
        if (actions?.length) {
          recentActionsContext = `\n\nRecent actions:\n${actions.map((a: any) => `- ${a.action_type} (${a.status}) at ${a.created_at}`).join("\n")}`;
        }
      } catch { /* best-effort */ }

      const orchestratePrompt = `${systemPrompt}${regionBlock}${learnHint}

You are operating in ORCHESTRATE mode. Follow this loop:
1. OBSERVE: Analyse the incoming event
2. REASON: Consider entity state, memory, and recent actions
3. PLAN: If the goal requires multiple steps, create a plan
4. ACT: Decide what actions to take
5. COMMUNICATE: If another agent should be involved, create a message
6. LEARN: Extract insights or patterns worth remembering
${memoryContext}${recentActionsContext}

Respond with structured decisions using the provided tool.`;

      const aiResponse = await chatFor(aiAdmin, tenantId, {
          model: "google/gemini-3-flash-preview",
          messages: [
            { role: "system", content: orchestratePrompt },
            {
              role: "user",
              content: `Event: ${trigger_event}\nPayload: ${JSON.stringify(event_payload)}\nAgent Config: ${JSON.stringify(agent_config || {})}`,
            },
          ],
          tools: [
            {
              type: "function",
              function: {
                name: "orchestrate_response",
                description: "Full orchestration response with decisions, plan, memory, and inter-agent messages",
                parameters: {
                  type: "object",
                  properties: {
                    decisions: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          action_type: { type: "string" },
                          entity_type: { type: "string" },
                          entity_id: { type: "string" },
                          payload: { type: "object" },
                          priority: { type: "string", enum: ["low", "medium", "high", "critical"] },
                          reason: { type: "string" },
                          requires_approval: { type: "boolean" },
                        },
                        required: ["action_type", "priority", "reason"],
                      },
                    },
                    plan: {
                      type: "object",
                      properties: {
                        goal: { type: "string" },
                        steps: {
                          type: "array",
                          items: {
                            type: "object",
                            properties: {
                              id: { type: "string" },
                              action: { type: "string" },
                              description: { type: "string" },
                              status: { type: "string", enum: ["pending"] },
                              depends_on: { type: "array", items: { type: "string" } },
                            },
                            required: ["id", "action", "description", "status"],
                          },
                        },
                      },
                      required: ["goal", "steps"],
                    },
                    memory: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          type: { type: "string", enum: ["pattern", "outcome", "insight", "rule"] },
                          content: { type: "string" },
                          category: { type: "string" },
                          confidence: { type: "number" },
                        },
                        required: ["type", "content"],
                      },
                    },
                    messages: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          to_agent_type: { type: "string", enum: ["sales", "buyer", "compliance", "support", "billing"] },
                          type: { type: "string", enum: ["info", "request", "response", "handoff", "alert"] },
                          subject: { type: "string" },
                          payload: { type: "object" },
                        },
                        required: ["to_agent_type", "type", "subject"],
                      },
                    },
                  },
                  required: ["decisions"],
                },
              },
            },
          ],
          tool_choice: { type: "function", function: { name: "orchestrate_response" } },
      });

      if (!aiResponse.ok) {
        const status = aiResponse.status;
        if (status === 429) {
          return new Response(JSON.stringify({ error: "Rate limited" }), {
            status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        if (status === 402) {
          return new Response(JSON.stringify({ error: "AI credits exhausted" }), {
            status: 402, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        console.error("AI error:", aiResponse.status, await aiResponse.text());
        return new Response(JSON.stringify({ decisions: [] }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const aiData = await aiResponse.json();
      let result = { decisions: [], plan: null, memory: [], messages: [] };

      try {
        const toolCall = aiData.choices?.[0]?.message?.tool_calls?.[0];
        if (toolCall?.function?.arguments) {
          const parsed = JSON.parse(toolCall.function.arguments);
          result = {
            decisions: parsed.decisions || [],
            plan: parsed.plan || null,
            memory: parsed.memory || [],
            messages: parsed.messages || [],
          };
        }
      } catch {
        console.error("Failed to parse orchestrate response");
      }

      return new Response(JSON.stringify(result), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── Decision mode (legacy) — structured output ──
    const systemPrompt = AGENT_PROMPTS[agent_type] || AGENT_PROMPTS.support;

    const aiResponse = await chatFor(aiAdmin, tenantId, {
        model: "google/gemini-3-flash-preview",
        messages: [
          { role: "system", content: `${systemPrompt}${regionBlock}` },
          {
            role: "user",
            content: `Event: ${trigger_event}\nPayload: ${JSON.stringify(event_payload)}\n\nAnalyse this event and return your decisions as a JSON array.`,
          },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "agent_decisions",
              description: "Return agent decisions based on the observed event",
              parameters: {
                type: "object",
                properties: {
                  decisions: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        action_type: { type: "string" },
                        entity_type: { type: "string" },
                        entity_id: { type: "string" },
                        payload: { type: "object" },
                        priority: { type: "string", enum: ["low", "medium", "high", "critical"] },
                        reason: { type: "string" },
                      },
                      required: ["action_type", "priority", "reason"],
                    },
                  },
                },
                required: ["decisions"],
              },
            },
          },
        ],
        tool_choice: { type: "function", function: { name: "agent_decisions" } },
    });

    if (!aiResponse.ok) {
      console.error("AI error:", aiResponse.status, await aiResponse.text());
      return new Response(JSON.stringify({ decisions: [] }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const aiData = await aiResponse.json();
    let decisions: any[] = [];

    try {
      const toolCall = aiData.choices?.[0]?.message?.tool_calls?.[0];
      if (toolCall?.function?.arguments) {
        const parsed = JSON.parse(toolCall.function.arguments);
        decisions = parsed.decisions || [];
      }
    } catch {
      console.error("Failed to parse AI decisions");
    }

    return new Response(JSON.stringify({ decisions }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    // Log full detail server-side; return a generic body. Previously we
    // echoed err.message back to the client, which could leak DB column
    // names, JWT contents, or upstream gateway internals.
    console.error("Agent engine error:", e);
    return new Response(
      JSON.stringify({ error: "internal_error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
