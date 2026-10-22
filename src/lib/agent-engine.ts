import { supabase } from "@/integrations/supabase/client";
import { emitEvent } from "@/lib/event-bus";
import { logSession } from "@/lib/session-logger";
import { getUserContext } from "@/lib/user-context";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { isLayaAgentType } from "../../supabase/functions/_shared/laya";

// ── Types ──

// "laya": the Laya decisions agent (agent-trigger fast path, no LLM). Never created by
// ensureDefaultAgents, and not by Settings either while the "Agent events" switch is unavailable (nothing
// emits its events yet); everything it files is a pending approval.
export type AgentType = "sales" | "buyer" | "compliance" | "support" | "billing" | "laya";
export type AgentStatus = "active" | "paused" | "error";

/** Whether Agents → Chat may talk to this agent through agent-engine. The Laya agent runs no LLM, so it
 *  has no chat (agent-engine refuses it too). */
export const agentHasChat = (type: string | null | undefined): boolean => !isLayaAgentType(type);

export interface Agent {
  id: string;
  tenant_id: string;
  name: string;
  type: AgentType;
  status: AgentStatus;
  config: Record<string, unknown>;
  state: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface AgentAction {
  id: string;
  agent_id: string;
  action_type: string;
  entity_type?: string;
  entity_id?: string;
  payload: Record<string, unknown>;
  result?: Record<string, unknown>;
  status: "pending" | "completed" | "failed";
  created_at: string;
}

export interface AgentPlan {
  id: string;
  agent_id: string;
  tenant_id: string;
  goal: string;
  steps: PlanStep[];
  current_step: number;
  status: "pending" | "active" | "completed" | "failed" | "cancelled";
  progress: number;
  result?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  completed_at?: string;
}

export interface PlanStep {
  id: string;
  action: string;
  description: string;
  status: "pending" | "active" | "completed" | "failed" | "skipped";
  depends_on?: string[];
  result?: Record<string, unknown>;
}

export interface AgentMessage {
  id: string;
  tenant_id: string;
  from_agent_id: string;
  to_agent_id: string;
  message_type: "info" | "request" | "response" | "handoff" | "alert";
  subject?: string;
  payload: Record<string, unknown>;
  is_read: boolean;
  created_at: string;
}

export interface AgentMemoryEntry {
  id: string;
  agent_id: string;
  tenant_id: string;
  memory_type: "pattern" | "outcome" | "insight" | "rule";
  category?: string;
  content: string;
  metadata: Record<string, unknown>;
  confidence: number;
  usage_count: number;
  created_at: string;
}

export interface AgentApproval {
  id: string;
  agent_id: string;
  tenant_id: string;
  plan_id?: string;
  action_type: string;
  action_description: string;
  risk_level: "low" | "medium" | "high" | "critical";
  payload: Record<string, unknown>;
  status: "pending" | "approved" | "rejected" | "expired";
  reviewed_by?: string;
  reviewed_at?: string;
  review_notes?: string;
  created_at: string;
}

export interface AgentScore {
  id: string;
  tenant_id: string;
  agent_id: string;
  metric: string;
  value: number;
  context: Record<string, unknown>;
  created_at: string;
}

export interface AgentUsageLog {
  id: string;
  tenant_id: string;
  agent_id: string;
  action_type: string;
  cost: number;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AgentDecision {
  action_type: string;
  entity_type?: string;
  entity_id?: string;
  payload: Record<string, unknown>;
  priority: "low" | "medium" | "high" | "critical";
  reason: string;
  requires_approval?: boolean;
}

// ── Agent Behaviour Definitions ──

const AGENT_BEHAVIOURS: Record<AgentType, {
  observeEvents: string[];
  systemPrompt: string;
  metrics: string[];
}> = {
  sales: {
    observeEvents: ["lead_created", "lead_updated", "deal_stage_changed", "enquiry_received", "contact_created"],
    systemPrompt: `You are the ProtectorCare Sales Agent. Qualify leads, assign scores, suggest follow-ups, move pipeline stages, and flag high-intent leads.`,
    metrics: ["conversion_rate", "response_time", "leads_qualified", "deals_progressed"],
  },
  buyer: {
    observeEvents: ["service_enquiry", "client_onboarded", "care_plan_created", "service_requested"],
    systemPrompt: `You are the ProtectorCare Buyer Agent. Help clients choose care services, recommend NDIS/HCP packages, and personalise suggestions.`,
    metrics: ["recommendations_accepted", "satisfaction_score", "onboarding_speed"],
  },
  compliance: {
    observeEvents: ["document_uploaded", "document_expired", "shift_completed", "incident_created", "compliance_check_failed", "worker_onboarded"],
    systemPrompt: `You are the ProtectorCare Compliance Agent. Detect missing documents, flag risks, trigger compliance workflows, and assign corrective tasks.`,
    metrics: ["risks_detected", "missed_issues", "compliance_rate", "audit_pass_rate"],
  },
  support: {
    observeEvents: ["ticket_created", "ticket_updated", "ticket_escalated", "support_request", "feedback_received"],
    systemPrompt: `You are the ProtectorCare Support Agent. Triage tickets, suggest resolutions, assign tasks, and escalate critical issues.`,
    metrics: ["resolution_time", "first_response_time", "satisfaction_score", "escalation_rate"],
  },
  billing: {
    observeEvents: ["invoice_created", "payment_received", "invoice_overdue", "shift_completed", "service_delivered", "timesheet_logged"],
    systemPrompt: `You are the ProtectorCare Billing Agent. Generate invoices from shifts, reconcile payments, flag overdue accounts, and automate billing workflows.`,
    metrics: ["claim_success_rate", "invoice_accuracy", "collection_rate", "overdue_flagged"],
  },
  laya: {
    observeEvents: ["communication_received", "document_uploaded", "feedback_received"],
    // Not a prompt: the Laya agent runs no LLM. agent-trigger sends its events to laya-engine, which
    // asks the organisation's own Laya server typed questions and files suggestions for a person.
    systemPrompt: "Laya decisions: typed suggestions from the organisation's own Laya server, filed as pending approvals for a person to review. No LLM.",
    metrics: ["suggestions_filed", "suggestions_accepted"],
  },
};

// ── Core CRUD ──

export async function getAgents(): Promise<Agent[]> {
  const { data, error } = await supabase.from("agents").select("*").order("created_at", { ascending: true });
  if (error) throw error;
  return (data || []) as unknown as Agent[];
}

export async function createAgent(tenantId: string, name: string, type: AgentType, config: Record<string, unknown> = {}): Promise<Agent> {
  const ctx = await getUserContext();
  if (!ctx) throw new Error("Not authenticated");
  const { data, error } = await supabase.from("agents").insert({ tenant_id: tenantId, name, type, config: config as any, state: {} as any, created_by: ctx.userId } as any).select().single();
  const agent = data as unknown as Agent;
  logSession("agents", "agent_created", "agent", agent.id, { name, type });
  emitEvent("agent_created", { agent_id: agent.id, type, name }, "agents");
  return agent;
}

export async function updateAgentStatus(agentId: string, status: AgentStatus): Promise<void> {
  const { error } = await supabase.from("agents").update({ status, updated_at: new Date().toISOString() }).eq("id", agentId);
  logSession("agents", "agent_status_changed", "agent", agentId, { status });
  emitEvent("agent_status_changed", { agent_id: agentId, status }, "agents");
}

export async function updateAgentState(agentId: string, state: Record<string, unknown>): Promise<void> {
  await supabase.from("agents").update({ state: state as any, updated_at: new Date().toISOString() }).eq("id", agentId);
}

// ── Actions ──

export async function recordAgentAction(
  tenantId: string, agentId: string, actionType: string, payload: Record<string, unknown>,
  result?: Record<string, unknown>, entityType?: string, entityId?: string, sessionId?: string
): Promise<void> {
  const insertData: any = {
    tenant_id: tenantId, agent_id: agentId, action_type: actionType, payload,
    result: result || null, entity_type: entityType || null, entity_id: entityId || null, status: "completed",
  };
  if (sessionId) insertData.session_id = sessionId;
  await supabase.from("agent_actions").insert(insertData);
  logSession("agents", `agent_action:${actionType}`, entityType || "agent", entityId || agentId, { agent_id: agentId, ...payload });
}

export async function getAgentActions(agentId: string, limit = 50): Promise<AgentAction[]> {
  const { data, error } = await supabase.from("agent_actions").select("*").eq("agent_id", agentId).order("created_at", { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []) as unknown as AgentAction[];
}

export async function getAllAgentActions(limit = 100): Promise<AgentAction[]> {
  const { data, error } = await supabase.from("agent_actions").select("*").order("created_at", { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []) as unknown as AgentAction[];
}

// ── Plans ──

export async function createPlan(tenantId: string, agentId: string, goal: string, steps: PlanStep[]): Promise<AgentPlan> {
  const { data, error } = await supabase.from("agent_plans").insert({ tenant_id: tenantId, agent_id: agentId, goal, steps: steps as any, current_step: 0, status: "pending" } as any).select().single();
  const plan = data as unknown as AgentPlan;
  logSession("agents", "plan_created", "agent_plan", plan.id, { goal, step_count: steps.length });
  emitEvent("agent_plan_created", { agent_id: agentId, plan_id: plan.id, goal }, "agents");
  return plan;
}

export async function getAgentPlans(agentId: string): Promise<AgentPlan[]> {
  const { data, error } = await supabase.from("agent_plans").select("*").eq("agent_id", agentId).order("created_at", { ascending: false }).limit(20);
  if (error) throw error;
  return (data || []) as unknown as AgentPlan[];
}

export async function getAllPlans(): Promise<AgentPlan[]> {
  const { data, error } = await supabase.from("agent_plans").select("*").order("created_at", { ascending: false }).limit(50);
  if (error) throw error;
  return (data || []) as unknown as AgentPlan[];
}

export async function updatePlanStatus(planId: string, status: string, progress?: number, result?: Record<string, unknown>): Promise<void> {
  const update: any = { status, updated_at: new Date().toISOString() };
  if (progress !== undefined) update.progress = progress;
  if (result) update.result = result;
  if (status === "completed" || status === "failed") update.completed_at = new Date().toISOString();
  await supabase.from("agent_plans").update(update).eq("id", planId);
}

export async function advancePlanStep(planId: string, currentStep: number, steps: PlanStep[]): Promise<void> {
  const nextStep = currentStep + 1;
  const progress = Math.round((nextStep / steps.length) * 100);
  const status = nextStep >= steps.length ? "completed" : "active";
  const update: any = { current_step: nextStep, progress, status, updated_at: new Date().toISOString() };
  if (status === "completed") update.completed_at = new Date().toISOString();
  await supabase.from("agent_plans").update(update).eq("id", planId);
}

export async function getActivePlan(agentId: string): Promise<AgentPlan | null> {
  const { data } = await supabase.from("agent_plans").select("*").eq("agent_id", agentId).in("status", ["pending", "active"]).order("created_at", { ascending: false }).limit(1);
  return (data?.[0] as unknown as AgentPlan) || null;
}

// ── Inter-Agent Communication ──

export async function sendAgentMessage(
  tenantId: string, fromAgentId: string, toAgentId: string,
  messageType: AgentMessage["message_type"], subject: string, payload: Record<string, unknown>
): Promise<void> {
  await supabase.from("agent_messages").insert({ tenant_id: tenantId, from_agent_id: fromAgentId, to_agent_id: toAgentId, message_type: messageType, subject, payload: payload as any } as any);
  logSession("agents", "agent_message_sent", "agent", fromAgentId, { to: toAgentId, type: messageType, subject });
  emitEvent("agent_message_sent", { from: fromAgentId, to: toAgentId, type: messageType, subject }, "agents");
}

export async function getAgentMessages(agentId: string): Promise<AgentMessage[]> {
  const { data, error } = await supabase.from("agent_messages").select("*").or(`from_agent_id.eq.${agentId},to_agent_id.eq.${agentId}`).order("created_at", { ascending: false }).limit(50);
  if (error) throw error;
  return (data || []) as unknown as AgentMessage[];
}

export async function getAllMessages(): Promise<AgentMessage[]> {
  const { data, error } = await supabase.from("agent_messages").select("*").order("created_at", { ascending: false }).limit(100);
  if (error) throw error;
  return (data || []) as unknown as AgentMessage[];
}

// ── Memory ──

export async function storeMemory(tenantId: string, agentId: string, memoryType: AgentMemoryEntry["memory_type"], content: string, category?: string, metadata: Record<string, unknown> = {}, confidence = 0.5): Promise<void> {
  await supabase.from("agent_memory").insert({ tenant_id: tenantId, agent_id: agentId, memory_type: memoryType, content, category, metadata: metadata as any, confidence } as any);
  logSession("agents", "memory_stored", "agent", agentId, { type: memoryType, category });
}

export async function getAgentMemory(agentId: string): Promise<AgentMemoryEntry[]> {
  const { data, error } = await supabase.from("agent_memory").select("*").eq("agent_id", agentId).order("confidence", { ascending: false }).limit(50);
  if (error) throw error;
  return (data || []) as unknown as AgentMemoryEntry[];
}

export async function incrementMemoryUsage(memoryId: string): Promise<void> {
  const { data } = await supabase.from("agent_memory").select("usage_count").eq("id", memoryId).single();
  if (data) {
    await supabase.from("agent_memory").update({ usage_count: (data.usage_count || 0) + 1, updated_at: new Date().toISOString() }).eq("id", memoryId);
  }
}

// ── Approvals ──

export async function requestApproval(
  tenantId: string, agentId: string, actionType: string, description: string,
  riskLevel: AgentApproval["risk_level"], payload: Record<string, unknown>, planId?: string
): Promise<AgentApproval> {
  const { data, error } = await supabase.from("agent_approvals").insert({
    tenant_id: tenantId, agent_id: agentId, plan_id: planId || null, action_type: actionType,
    action_description: description, risk_level: riskLevel, payload: payload as any, status: "pending",
  } as any).select().single();
  const approval = data as unknown as AgentApproval;
  logSession("agents", "approval_requested", "agent_approval", approval.id, { action: actionType, risk: riskLevel });
  emitEvent("agent_approval_requested", { agent_id: agentId, approval_id: approval.id, action: actionType, risk: riskLevel }, "agents");
  return approval;
}

export async function reviewApproval(approvalId: string, status: "approved" | "rejected", notes?: string): Promise<void> {
  const ctx = await getUserContext();
  await supabase.from("agent_approvals").update({
    status, reviewed_by: ctx?.userId, reviewed_at: new Date().toISOString(), review_notes: notes || null,
  }).eq("id", approvalId);
  logSession("agents", `approval_${status}`, "agent_approval", approvalId, { notes });
  emitEvent(`agent_approval_${status}`, { approval_id: approvalId }, "agents");

  // Learning loop (audit fix #8): the agent functions inject "recent corrections" for flows like
  // 'sales_agent' into their prompts, but NOTHING ever recorded a verdict for those flows — the
  // loop read from a ledger nobody wrote. The human review of an agent's proposed action IS the
  // verdict; record it under the per-agent-type flow key the functions read.
  try {
    const { data: approval } = await dbUntyped
      .from("agent_approvals")
      .select("agent_id, agents:agent_id ( type )")
      .eq("id", approvalId)
      .maybeSingle();
    const agentType = (approval as { agents?: { type?: string } } | null)?.agents?.type;
    if (agentType) {
      const { recordAiFeedback } = await import("@/lib/ai-learning");
      await recordAiFeedback(`${agentType}_agent`, status, { notes, refId: approvalId });
    }
  } catch (e) {
    console.warn("agent approval feedback not recorded:", e);
  }
}

export async function getPendingApprovals(): Promise<AgentApproval[]> {
  const { data, error } = await supabase.from("agent_approvals").select("*").eq("status", "pending").order("created_at", { ascending: false });
  if (error) throw error;
  return (data || []) as unknown as AgentApproval[];
}

export async function getAllApprovals(): Promise<AgentApproval[]> {
  const { data, error } = await supabase.from("agent_approvals").select("*").order("created_at", { ascending: false }).limit(50);
  if (error) throw error;
  return (data || []) as unknown as AgentApproval[];
}

// ── Scoring ──

export async function recordScore(tenantId: string, agentId: string, metric: string, value: number, context: Record<string, unknown> = {}): Promise<void> {
  await supabase.from("agent_scores").insert({ tenant_id: tenantId, agent_id: agentId, metric, value, context: context as any } as any);
}

export async function getAgentScores(agentId: string, limit = 100): Promise<AgentScore[]> {
  const { data, error } = await supabase.from("agent_scores").select("*").eq("agent_id", agentId).order("created_at", { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []) as unknown as AgentScore[];
}

export async function getAllScores(limit = 200): Promise<AgentScore[]> {
  const { data, error } = await supabase.from("agent_scores").select("*").order("created_at", { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []) as unknown as AgentScore[];
}

// ── Usage / Monetisation ──

export async function getAgentUsage(agentId: string, limit = 100): Promise<AgentUsageLog[]> {
  const { data, error } = await supabase.from("agent_usage_logs").select("*").eq("agent_id", agentId).order("created_at", { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []) as unknown as AgentUsageLog[];
}

export async function getAllUsage(limit = 200): Promise<AgentUsageLog[]> {
  const { data, error } = await supabase.from("agent_usage_logs").select("*").order("created_at", { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []) as unknown as AgentUsageLog[];
}

export async function getUsageSummary(): Promise<{ agent_id: string; total_cost: number; action_count: number }[]> {
  const ctx = await getUserContext();
  if (!ctx) throw new Error("Not signed in");

  // Caller-scoped wrapper: the tenant comes from the session, not the browser (get_usage_summary
  // itself is service-role only — calling it directly always failed and showed $0 usage).
  const { data, error } = await dbRpc<Array<{ agent_id: string; total_cost: number; action_count: number }>>("my_ai_usage_summary", {});
  if (error) throw new Error(error.message);
  return (data || []).map((row: any) => ({
    agent_id: row.agent_id,
    total_cost: Number(row.total_cost) || 0,
    action_count: Number(row.action_count) || 0,
  }));
}

// ── Pricing (from DB) ──

export async function getAgentPricing(): Promise<Record<string, number>> {
  const { data } = await supabase.from("agent_pricing").select("action_type, cost");
  const map: Record<string, number> = {};
  if (data) {
    for (const row of data) {
      map[row.action_type] = Number(row.cost);
    }
  }
  return map;
}

// ── Orchestrator (observe → reason → plan → act → communicate → learn) ──
// NOTE: Primary agent execution now happens SERVER-SIDE via the agent-trigger edge function.
// This client-side executeAgentLoop is retained for manual/UI-triggered agent runs only.

export async function executeAgentLoop(agent: Agent, triggerEvent: string, eventPayload: Record<string, unknown>): Promise<AgentDecision[]> {
  try {
    const activePlan = await getActivePlan(agent.id);

    const { data, error } = await supabase.functions.invoke("agent-engine", {
      body: {
        agent_id: agent.id,
        agent_type: agent.type,
        trigger_event: triggerEvent,
        event_payload: eventPayload,
        agent_config: agent.config,
        agent_state: agent.state || {},
        active_plan: activePlan ? { goal: activePlan.goal, current_step: activePlan.current_step, steps: activePlan.steps } : null,
        mode: "orchestrate",
      },
    });
    if (error) { console.error("[AgentOrchestrator] failed:", error); return []; }

    const decisions: AgentDecision[] = data?.decisions || [];
    const planGoal = data?.plan?.goal;
    const planSteps = data?.plan?.steps;

    if (activePlan && decisions.length > 0) {
      await advancePlanStep(activePlan.id, activePlan.current_step, activePlan.steps as PlanStep[]);
    } else if (planGoal && planSteps?.length) {
      await createPlan(agent.tenant_id, agent.id, planGoal, planSteps);
    }

    for (const decision of decisions) {
      if (decision.requires_approval || decision.priority === "critical") {
        await requestApproval(agent.tenant_id, agent.id, decision.action_type, decision.reason, decision.priority, decision.payload);
      } else {
        await recordAgentAction(agent.tenant_id, agent.id, decision.action_type, { ...decision.payload, reason: decision.reason, priority: decision.priority }, undefined, decision.entity_type, decision.entity_id);
        emitEvent(`agent_action:${decision.action_type}`, { agent_id: agent.id, agent_type: agent.type, ...decision }, "agents");
      }

      await recordScore(agent.tenant_id, agent.id, `action:${decision.action_type}`, 1, { trigger: triggerEvent, priority: decision.priority });
    }

    if (data?.memory) {
      for (const mem of data.memory) {
        await storeMemory(agent.tenant_id, agent.id, mem.type || "insight", mem.content, mem.category, mem.metadata || {}, mem.confidence || 0.5);
      }
    }

    if (data?.messages) {
      for (const msg of data.messages) {
        if (msg.to_agent_type) {
          const agents = await getAgents();
          const target = agents.find((a) => a.type === msg.to_agent_type && a.status === "active");
          if (target) {
            await sendAgentMessage(agent.tenant_id, agent.id, target.id, msg.type || "info", msg.subject || "Agent handoff", msg.payload || {});
          }
        }
      }
    }

    await updateAgentState(agent.id, {
      last_trigger: triggerEvent,
      last_action: decisions[0]?.action_type || null,
      last_run: new Date().toISOString(),
      decisions_count: (((agent.state as any)?.decisions_count) || 0) + decisions.length,
      active_plan_id: activePlan?.id || null,
    });

    return decisions;
  } catch (err) {
    console.error("[AgentOrchestrator] Error:", err);
    return [];
  }
}

// ── Dead Letter Queue ──

export interface DeadLetterEvent {
  id: string;
  tenant_id: string;
  event_name: string;
  event_payload: Record<string, unknown>;
  error: string;
  source_agent_id?: string;
  retry_count: number;
  max_retries: number;
  status: "pending" | "retrying" | "failed" | "resolved";
  next_retry_at?: string;
  last_attempt_at?: string;
  resolved_at?: string;
  created_at: string;
}

export async function getDeadLetterEvents(limit = 50): Promise<DeadLetterEvent[]> {
  const { data, error } = await supabase.from("dead_letter_events").select("*").order("created_at", { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []) as unknown as DeadLetterEvent[];
}

// Fix #8: Removed client-side retryDeadLetterEvent — DLQ resolution is server-only via dlq-processor cron

// ── Billing / Subscription ──

export interface BillingStatus {
  allowed: boolean;
  status: string;
  current_usage: number;
  monthly_limit: number;
  usage_percent: number;
  plan: string;
}

export async function getBillingStatus(): Promise<BillingStatus | null> {
  const ctx = await getUserContext();
  if (!ctx) throw new Error("Not signed in");
  const { data, error } = await dbRpc("my_ai_billing_status", {});
  if (error) throw new Error(error.message);
  return data as unknown as BillingStatus;
}

export async function calculateBilling(): Promise<{
  tenant_id: string; total_cost: number;
  breakdown: { agent_id: string; action_type: string; total_cost: number; action_count: number }[];
} | null> {
  const ctx = await getUserContext();
  if (!ctx) throw new Error("Not signed in");
  const { data, error } = await dbRpc("my_ai_billing_breakdown", {});
  if (error) throw new Error(error.message);
  return data as any;
}

// ── Billing Snapshots ──

export interface BillingSnapshot {
  id: string;
  tenant_id: string;
  period_start: string;
  period_end: string;
  total_amount: number;
  breakdown: any[];
  locked: boolean;
  created_at: string;
}

export async function getBillingSnapshots(limit = 20): Promise<BillingSnapshot[]> {
  const { data, error } = await supabase.from("billing_snapshots").select("*").order("period_start", { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []) as unknown as BillingSnapshot[];
}

export async function generateBillingSnapshot(periodStart: string, periodEnd: string): Promise<any> {
  const ctx = await getUserContext();
  if (!ctx) throw new Error("Not authenticated");
  const { data, error } = await dbRpc<{ id?: string; error?: string; total_amount?: number; locked?: boolean }>("generate_my_billing_snapshot", {
    _period_start: periodStart,
    _period_end: periodEnd,
  });
  if (error) throw new Error(error.message);
  if (data?.error === "snapshot_already_locked") throw new Error("A locked snapshot already exists for this period.");
  if (data?.error) throw new Error(data.error);
  return data;
}

// ── System Alerts ──

export interface SystemAlert {
  id: string;
  tenant_id: string;
  alert_type: string;
  severity: string;
  message: string;
  metadata: Record<string, unknown>;
  resolved: boolean;
  resolved_at?: string;
  created_at: string;
}

export async function getSystemAlerts(limit = 50): Promise<SystemAlert[]> {
  const { data, error } = await supabase.from("system_alerts").select("*").order("created_at", { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []) as unknown as SystemAlert[];
}

export async function resolveAlert(alertId: string): Promise<void> {
  await supabase.from("system_alerts").update({ resolved: true, resolved_at: new Date().toISOString() }).eq("id", alertId);
}

export async function evaluateHealth(): Promise<any> {
  const ctx = await getUserContext();
  if (!ctx) throw new Error("Not signed in");
  const { data, error } = await dbRpc("evaluate_my_system_health", {});
  if (error) throw new Error(error.message);
  return data;
}

// ── Execution Traces ──

export async function getExecutionTrace(traceId: string): Promise<{
  events: any[]; actions: any[]; plans: any[]; security: any[];
}> {
  const [eventsRes, actionsRes, plansRes, securityRes] = await Promise.all([
    supabase.from("system_events").select("*").eq("execution_trace_id", traceId).order("created_at"),
    supabase.from("agent_actions").select("*").eq("execution_trace_id", traceId).order("created_at"),
    supabase.from("agent_plans").select("*").eq("execution_trace_id", traceId).order("created_at"),
    dbUntyped.from("security_logs").select("*").eq("execution_trace_id", traceId).order("created_at"),
  ]);
  return {
    events: eventsRes.data || [],
    actions: actionsRes.data || [],
    plans: plansRes.data || [],
    security: securityRes.data || [],
  };
}

// ── Security Logs ──

export async function getSecurityLogs(limit = 50): Promise<any[]> {
  const { data, error } = await dbUntyped.from("security_logs").select("*").order("created_at", { ascending: false }).limit(limit);
  return data || [];
}

// ── System Health ──

export async function getSystemHealth(limit = 20): Promise<any[]> {
  const { data, error } = await dbUntyped.from("system_health_metrics").select("*").order("recorded_at", { ascending: false }).limit(limit);
  return data || [];
}

// ── Circuit Breaker (resume) ──

export async function resumeAgent(agentId: string): Promise<void> {
  await supabase.from("agents").update({ is_paused: false, error_count: 0, error_rate: 0, updated_at: new Date().toISOString() }).eq("id", agentId);
  logSession("agents", "agent_resumed", "agent", agentId, {});
  emitEvent("agent_resumed", { agent_id: agentId }, "agents");
}

export function getAgentChatUrl(): string {
  return `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/agent-engine`;
}

export function getAgentBehaviour(type: AgentType) {
  return AGENT_BEHAVIOURS[type];
}

export async function ensureDefaultAgents(tenantId: string): Promise<void> {
  const existing = await getAgents();
  if (existing.length > 0) return;
  const defaults: { name: string; type: AgentType }[] = [
    { name: "Sales Agent", type: "sales" },
    { name: "Buyer Agent", type: "buyer" },
    { name: "Compliance Agent", type: "compliance" },
    { name: "Support Agent", type: "support" },
    { name: "Billing Agent", type: "billing" },
  ];
  for (const d of defaults) {
    await createAgent(tenantId, d.name, d.type);
  }
}
