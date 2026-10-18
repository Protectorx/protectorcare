import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { logger, getOrCreateRequestId } from "../_shared/log.ts";
import { isServiceRoleAuth, fetchInternalFunction } from "../_shared/service-auth.ts";
import { aiConfigured } from "../_shared/ai.ts";
import { LAYA_AGENT_EVENTS, readLayaConfig, sanitiseLayaAgentDecision } from "../_shared/laya.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const MAX_EVENT_DEPTH = 3;

const AGENT_EVENT_MAP: Record<string, string[]> = {
  sales: ["lead_created", "lead_updated", "deal_stage_changed", "enquiry_received", "contact_created"],
  buyer: [
    "service_enquiry",
    "client_onboarded",
    "care_plan_created",
    "service_requested",
    // care_plan_pending_review fires from CarePlanUpload when AI extraction
    // succeeds; buyer-agent can summarise the extracted goals for the admin
    // review queue (suggestion only, requires_approval=true).
    "care_plan_pending_review",
  ],
  compliance: [
    "document_uploaded",
    "document_expired",
    "shift_completed",
    "incident_created",
    "compliance_check_failed",
    "worker_onboarded",
  ],
  support: ["ticket_created", "ticket_updated", "ticket_escalated", "support_request", "feedback_received"],
  billing: [
    "invoice_created",
    "payment_received",
    "invoice_overdue",
    "shift_completed",
    "service_delivered",
    "timesheet_logged",
    // Emitted by check-rate-updates daily cron when NDIA/Fair Work/CCS
    // publish a new schedule. Billing agent should suggest "import these
    // rates" as a pending_review action so admins don't have to remember
    // to check the upstream pages.
    "rate_update_available",
  ],
  // Laya agent (agents.type 'laya'). NOT WIRED YET: nothing on the platform emits these three events, so
  // Settings → Laya decisions refuses the "Agent events" switch and creates no agent (review fix, PR #58);
  // laya_agent_input also answers inactive while the switch is off. When an emitter exists: runs no
  // LLM — it goes to laya-engine's decide mode, and every decision it returns is filed as a PENDING
  // approval for a person (laya_triage_suggestion / laya_document_type_suggestion /
  // laya_incident_review) — never a completed action. The direct integrations (family chat, helpdesk,
  // notes, feedback, documents) do not depend on these events; they enqueue from the database.
  laya: [...LAYA_AGENT_EVENTS],
};

async function sendToDLQ(
  supabase: any, tenantId: string, eventName: string,
  payload: any, error: string, agentId?: string, traceId?: string
) {
  const retryDelays = [60, 300, 900, 2700, 8100];
  await supabase.from("dead_letter_events").insert({
    tenant_id: tenantId,
    event_name: eventName,
    event_payload: { ...payload, _execution_trace_id: traceId },
    error: error.substring(0, 2000),
    source_agent_id: agentId || null,
    next_retry_at: new Date(Date.now() + retryDelays[0] * 1000).toISOString(),
  });
}

async function logSecurity(
  supabase: any, tenantId: string, eventType: string,
  detail: Record<string, unknown>, actorId?: string, actorType = "agent", traceId?: string
) {
  try {
    // security_logs columns are (action, risk_level [enum low|medium|high|critical],
    // reason, metadata jsonb, user_id, execution_trace_id). This previously wrote
    // event_type/severity/actor_id/actor_type/detail — NONE of which exist — so every
    // agent security-log insert silently threw and was swallowed below, hiding real
    // failures (e.g. dropped agent decisions). Map onto the actual schema.
    const { error } = await supabase.from("security_logs").insert({
      tenant_id: tenantId,
      action: eventType,
      risk_level: "medium",
      reason: (detail && (detail as any).reason) ? String((detail as any).reason) : eventType,
      metadata: { ...detail, actor_type: actorType, actor_id: actorId || null },
      user_id: actorId || null,
      execution_trace_id: traceId || null,
    });
    if (error) console.error("[SecurityLog] insert error:", error.message);
  } catch (e) {
    // SecurityLog is best-effort — never block the request on it.
    console.error("[SecurityLog] Failed:", e);
  }
}

// Fix #4: Stable idempotency key based on event_id + agent_id + action_type (NOT time-based)
function generateIdempotencyKey(eventId: string, agentId: string, actionType: string): string {
  return `${eventId}:${agentId}:${actionType}`;
}

async function updateEventStatus(supabase: any, eventId: string | undefined, status: string) {
  if (!eventId) return;
  try {
    await supabase.from("system_events").update({ status }).eq("id", eventId);
  } catch (_) { /* best effort */ }
}

serveWithSentry("agent-trigger", async (req) => {
  // Per-request correlation ID — flows into Sentry tags, every log line
  // emitted below, and (via serveWithSentry) the X-Request-Id response
  // header. A customer's "this fired at 10:42 PM" can be joined to
  // exact log lines + Sentry events by ID.
  const requestId = getOrCreateRequestId(req);
  const log = logger({ fn: "agent-trigger", requestId });

  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    // Validate Authorization — service-role callers only. Uses the shared verified-JWT
    // claims check (verify_jwt=true) so the pg_cron/DB-trigger vault key works even though
    // it differs from the runtime env key — the exact-match-only version 401'd EVERY
    // system_events dispatch since the vault/env keys diverged.
    if (!isServiceRoleAuth(req)) {
      log.warn("unauthorized_request_rejected");
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // NB: the AI-configured gate moved DOWN to just before the agent-run loop. The old
    // ANTHROPIC_API_KEY-only check here returned WITHOUT marking the event handled, so with
    // Ollama (not Anthropic) as the provider every system_event stayed 'pending' forever
    // (6k+ backlog). Now events without a matching/active agent are marked 'completed'
    // cheaply first, and AI-config is only required to actually run an agent.

    const supabase = createClient(supabaseUrl, serviceKey);
    const body = await req.json();
    const { event_name, payload, tenant_id, event_id } = body;

    if (!event_name || !tenant_id) {
      return new Response(JSON.stringify({ error: "Missing event_name or tenant_id" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const traceId = payload?._execution_trace_id || crypto.randomUUID();

    if (event_id) {
      await supabase.from("system_events").update({
        status: "processing",
        execution_trace_id: traceId,
      }).eq("id", event_id);
    }

    // Depth guard using constant
    const depth = Number(payload?._depth) || 0;
    if (depth > MAX_EVENT_DEPTH) {
      await updateEventStatus(supabase, event_id, "completed");
      return new Response(JSON.stringify({ skipped: true, reason: "max_depth" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Billing hard limit check
    const { data: billingCheck } = await supabase.rpc("check_billing_limit", { _tenant_id: tenant_id });
    if (billingCheck && !billingCheck.allowed) {
      log.info("billing_blocked", { tenant_id, status: billingCheck.status });
      await logSecurity(supabase, tenant_id, "billing_blocked", { status: billingCheck.status, usage: billingCheck.current_usage }, undefined, "system", traceId);
      await updateEventStatus(supabase, event_id, "completed");
      return new Response(JSON.stringify({ skipped: true, reason: "billing_blocked", billing: billingCheck }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Find matching agent types
    const matchingTypes: string[] = [];
    for (const [agentType, events] of Object.entries(AGENT_EVENT_MAP)) {
      if (events.includes(event_name)) matchingTypes.push(agentType);
    }

    if (matchingTypes.length === 0) {
      await updateEventStatus(supabase, event_id, "completed");
      return new Response(JSON.stringify({ skipped: true, reason: "no_matching_agents" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: agents } = await supabase
      .from("agents")
      .select("id, type, config, state, name, tenant_id, is_paused, error_count, error_rate, allowed_actions, allowed_entities")
      .eq("tenant_id", tenant_id)
      .eq("status", "active")
      .in("type", matchingTypes);

    if (!agents?.length) {
      await updateEventStatus(supabase, event_id, "completed");
      return new Response(JSON.stringify({ skipped: true, reason: "no_active_agents" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // There ARE active agents for this event, but running one needs its decision service: a configured
    // AI provider (Ollama or Anthropic) for the LLM agents, a configured Laya server for a 'laya' agent
    // (which runs no LLM). If none of the matched agents can run, mark the event handled so it doesn't
    // pile up — don't leave it 'pending' (that was the root cause of the 6k+ backlog).
    const llmReady = aiConfigured();
    const layaReady = readLayaConfig((k) => Deno.env.get(k)).ok;
    const canRun = (a: { type: string }) => (a.type === "laya" ? layaReady : llmReady);
    if (!agents.some(canRun)) {
      const reason = agents.every((a: { type: string }) => a.type === "laya") ? "laya_not_configured" : "ai_not_configured";
      await updateEventStatus(supabase, event_id, "completed");
      log.info(`${reason}_event_skipped`, { event_name, tenant_id });
      return new Response(JSON.stringify({ skipped: true, reason }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: pricing } = await supabase.from("agent_pricing").select("action_type, cost");
    const pricingMap: Record<string, number> = {};
    if (pricing) for (const p of pricing) pricingMap[p.action_type] = Number(p.cost);

    const results: Record<string, unknown> = {};
    let hasFailure = false;

    for (const agent of agents) {
      const isLaya = agent.type === "laya";
      if (!canRun(agent)) {
        results[agent.id] = { skipped: true, reason: isLaya ? "laya_not_configured" : "ai_not_configured" };
        continue;
      }
      // Circuit breaker
      if (agent.is_paused) {
        results[agent.id] = { skipped: true, reason: "circuit_breaker_paused" };
        continue;
      }

      // Fix #7: Fail-closed scope validation — deny if null/error
      const { data: scopeCheck, error: scopeErr } = await supabase.rpc("validate_agent_scope", {
        _agent_id: agent.id, _action_type: `event:${event_name}`, _entity_type: payload?.entity_type || null,
      });
      if (scopeErr || !scopeCheck || !scopeCheck.allowed) {
        const reason = scopeCheck?.reason || scopeErr?.message || "scope_check_failed";
        await logSecurity(supabase, tenant_id, "agent_scope_denied", {
          agent_id: agent.id, action: event_name, reason,
        }, agent.id, "agent", traceId);
        results[agent.id] = { skipped: true, reason: `scope_denied:${reason}` };
        continue;
      }

      // Fix #6: Atomic rate limiting via DB function
      const { data: rateResult } = await supabase.rpc("atomic_rate_check", {
        _key: `agent:${agent.id}`, _tenant_id: tenant_id, _window_seconds: 300, _max_count: 30,
      });
      if (rateResult && !rateResult.allowed) {
        await logSecurity(supabase, tenant_id, "rate_limit_exceeded", { agent_id: agent.id, count: rateResult.count }, agent.id, "agent", traceId);
        results[agent.id] = { skipped: true, reason: "rate_limited" };
        continue;
      }

      // Fix #4: Stable idempotency check using event_id (not time-based)
      const stableEventId = event_id || payload?.entity_id || payload?.id || crypto.randomUUID();
      const eventIdempotencyKey = generateIdempotencyKey(stableEventId, agent.id, `event:${event_name}`);

      const { data: existing } = await supabase
        .from("agent_actions").select("id")
        .eq("idempotency_key", eventIdempotencyKey).limit(1);
      if (existing?.length) {
        results[agent.id] = { skipped: true, reason: "duplicate" };
        continue;
      }

      // Execute agent
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 25000);

        // Vault service token: the runtime key 401s at agent-engine's verify_jwt gateway (laya-engine is
        // verify_jwt=true too).
        const engineResponse = isLaya
          // Laya fast path: no LLM. laya-engine loads the event's source text server-side (the event
          // payload carries ids, not text) and answers with Laya's real decision or an error
          // (laya_not_configured / laya_unavailable / laya_invalid_response) — never a simulated one.
          ? await fetchInternalFunction(supabase, "laya-engine", {
              mode: "decide", tenant_id, event_type: event_name,
              payload: { ...payload, _depth: depth }, execution_trace_id: traceId,
            }, { signal: controller.signal })
          : await fetchInternalFunction(supabase, "agent-engine", {
              agent_id: agent.id, agent_type: agent.type,
              trigger_event: event_name,
              event_payload: { ...payload, _depth: depth },
              agent_config: agent.config, agent_state: agent.state || {},
              mode: "orchestrate",
              execution_trace_id: traceId,
            }, { signal: controller.signal });
        clearTimeout(timeout);

        if (!engineResponse.ok) {
          const errText = await engineResponse.text();
          log.error("engine_error", { agent_id: agent.id, status: engineResponse.status, body: String(errText).slice(0, 500) });
          await supabase.rpc("agent_record_error", { _agent_id: agent.id });
          await sendToDLQ(supabase, tenant_id, event_name, { ...payload, _depth: depth }, `Engine HTTP ${engineResponse.status}: ${errText}`, agent.id, traceId);
          hasFailure = true;
          results[agent.id] = { error: errText };
          continue;
        }

        const engineData = await engineResponse.json();
        if (isLaya && engineData?.skipped) {
          // Laya switched off for the tenant, or the event has no text to assess: nothing to file.
          results[agent.id] = { skipped: true, reason: String(engineData.reason ?? "skipped") };
          continue;
        }
        const rawDecisions: unknown[] = Array.isArray(engineData?.decisions) ? engineData.decisions : [];
        // A Laya agent may only file Laya's own suggestion types, and only as PENDING approvals. Anything
        // else — a "compliance_verified"-style action — is refused and security-logged, never recorded.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- LLM decisions are normalised field by field below
        const decisions: any[] = [];
        for (const d of rawDecisions) {
          if (!isLaya) { decisions.push(d); continue; }
          const safe = sanitiseLayaAgentDecision(d);
          if (safe) decisions.push(safe);
          else await logSecurity(supabase, tenant_id, "laya_decision_refused", {
            agent_id: agent.id, action: String((d as { action_type?: unknown } | null)?.action_type ?? "").slice(0, 80), reason: "not a Laya suggestion type",
          }, agent.id, "agent", traceId);
        }

        // Process decisions with scope validation + stable idempotency
        for (const decision of decisions) {
          // Normalise the LLM decision UP FRONT. Weaker tool adherence on some
          // providers returns fields as non-strings or omits them, which kept two
          // bugs alive: (1) the action-level scope RPC below was passed a
          // non-string action_type/entity_type, so PostgREST errored and the
          // fail-closed branch silently dropped every decision (surfaced only as
          // 'scope_check_failed'); (2) action_type/action_description are NOT NULL
          // on both write targets. Coerce once so the scope check AND the inserts
          // all get clean values.
          const actionType = (decision.action_type && String(decision.action_type).trim()) || "agent_suggestion";
          const entityType = decision.entity_type != null ? String(decision.entity_type) : null;
          const reasonText = (decision.reason && String(decision.reason).trim())
            || (decision.description && String(decision.description).trim()) || actionType;
          const riskLevel = ["low", "medium", "high", "critical"].includes(decision.priority) ? decision.priority : "medium";
          // A Laya suggestion runs on the operator's own Laya server, not a metered LLM: it is billed
          // only if agent_pricing names its action type explicitly (no 0.02 default) — owner decision.
          const actionCost = isLaya
            ? (Number.isFinite(pricingMap[actionType]) ? pricingMap[actionType] : 0)
            : (pricingMap[actionType] || pricingMap["default"] || 0.02);
          // Fix #4: Stable idempotency key — event_id based, NOT time-based
          const actionIdempotencyKey = generateIdempotencyKey(stableEventId, agent.id, actionType);

          // Fix #7: Fail-closed action scope check — on normalised string args so a
          // malformed field can't error the RPC into a silent drop.
          const { data: actionScope, error: actionScopeErr } = await supabase.rpc("validate_agent_scope", {
            _agent_id: agent.id, _action_type: actionType, _entity_type: entityType,
          });
          if (actionScopeErr || !actionScope || !actionScope.allowed) {
            await logSecurity(supabase, tenant_id, "agent_action_scope_denied", {
              agent_id: agent.id, action: actionType, entity: entityType,
              reason: actionScope?.reason || (actionScopeErr as any)?.message || "scope_check_failed",
            }, agent.id, "agent", traceId);
            continue;
          }

          if (isLaya || decision.requires_approval || decision.priority === "critical") {
            const { error: apprErr } = await supabase.from("agent_approvals").insert({
              tenant_id, agent_id: agent.id,
              action_type: actionType, action_description: reasonText,
              risk_level: riskLevel, payload: decision.payload || {},
              status: "pending",
            });
            if (apprErr) {
              log.error("approval_insert_error", { agent_id: agent.id, code: (apprErr as any)?.code, message: (apprErr as any)?.message });
              await logSecurity(supabase, tenant_id, "agent_approval_insert_failed", {
                reason: (apprErr as any)?.message, action: actionType,
              }, agent.id, "agent", traceId);
              continue;
            }
          } else {
            // Insert with idempotency key — unique index prevents duplicates
            const { error: insertErr } = await supabase.from("agent_actions").insert({
              tenant_id, agent_id: agent.id,
              action_type: actionType,
              payload: { ...decision.payload, reason: reasonText, priority: riskLevel },
              entity_type: entityType, entity_id: decision.entity_id != null ? String(decision.entity_id) : null,
              status: "completed",
              idempotency_key: actionIdempotencyKey,
              execution_trace_id: traceId,
            });

            // If duplicate key violation, skip billing
            if (insertErr) {
              if (insertErr.code === "23505") {
                // Unique violation — duplicate, skip
                continue;
              }
              log.error("action_insert_error", { agent_id: agent.id, code: (insertErr as any)?.code, message: (insertErr as any)?.message });
              await logSecurity(supabase, tenant_id, "agent_action_insert_failed", {
                reason: (insertErr as any)?.message, action: actionType,
              }, agent.id, "agent", traceId);
              continue;
            }
          }

          // Only bill if action was successfully inserted (no duplicate), and only a real cost.
          if (actionCost > 0) {
            await supabase.from("agent_usage_logs").insert({ tenant_id, agent_id: agent.id, action_type: actionType, cost: actionCost });
            await supabase.rpc("increment_usage", { _tenant_id: tenant_id, _cost: actionCost });
          }

          await supabase.from("agent_scores").insert({
            tenant_id, agent_id: agent.id,
            metric: `action:${actionType}`, value: 1,
            context: { trigger: event_name, priority: riskLevel },
          });
        }

        // Handle plans with trace
        if (engineData?.plan?.goal && engineData.plan.steps?.length) {
          await supabase.from("agent_plans").insert({
            tenant_id, agent_id: agent.id,
            goal: engineData.plan.goal, steps: engineData.plan.steps,
            current_step: 0, status: "pending",
            execution_trace_id: traceId,
          });
        }

        // Store memory
        if (engineData?.memory) {
          for (const mem of engineData.memory) {
            await supabase.from("agent_memory").insert({
              tenant_id, agent_id: agent.id,
              memory_type: mem.type || "insight", content: mem.content,
              category: mem.category || null, metadata: mem.metadata || {},
              confidence: mem.confidence || 0.5,
            });
          }
        }

        // Inter-agent messages
        if (engineData?.messages) {
          for (const msg of engineData.messages) {
            const targetAgent = agents.find((a: any) => a.type === msg.to_agent_type);
            if (targetAgent) {
              await supabase.from("agent_messages").insert({
                tenant_id, from_agent_id: agent.id, to_agent_id: targetAgent.id,
                message_type: msg.type || "info", subject: msg.subject || "Agent communication",
                payload: msg.payload || {},
              });
            }
          }
        }

        // Reset error count on success
        await supabase.from("agents").update({
          error_count: 0, error_rate: 0,
          state: {
            ...(agent.state as Record<string, unknown> || {}),
            last_trigger: event_name,
            last_action: decisions[0]?.action_type || null,
            last_run: new Date().toISOString(),
            last_trace_id: traceId,
            decisions_count: (((agent.state as any)?.decisions_count) || 0) + decisions.length,
          },
          updated_at: new Date().toISOString(),
        }).eq("id", agent.id);

        // Fix #11: Use MAX_EVENT_DEPTH constant instead of magic _depth: 99
        if (billingCheck && billingCheck.usage_percent >= 80) {
          await supabase.from("system_events").insert({
            tenant_id, event_name: "billing_warning",
            source_module: "agent-trigger",
            payload: { usage_percent: billingCheck.usage_percent, current_usage: billingCheck.current_usage, monthly_limit: billingCheck.monthly_limit, _depth: MAX_EVENT_DEPTH + 1 },
            execution_trace_id: traceId,
          });
        }

        results[agent.id] = { decisions: decisions.length, trace_id: traceId };
      } catch (agentErr) {
        log.error("agent_execution_failed", { agent_id: agent.id, error: agentErr instanceof Error ? agentErr.message : String(agentErr) });
        await supabase.rpc("agent_record_error", { _agent_id: agent.id });
        await sendToDLQ(supabase, tenant_id, event_name, { ...payload, _depth: depth }, String(agentErr), agent.id, traceId);
        hasFailure = true;
        results[agent.id] = { error: String(agentErr) };
      }
    }

    await updateEventStatus(supabase, event_id, hasFailure ? "failed" : "completed");

    return new Response(JSON.stringify({ processed: Object.keys(results).length, results, trace_id: traceId }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    log.error("fatal", { error: e instanceof Error ? e.message : String(e) });
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : "Unknown error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
