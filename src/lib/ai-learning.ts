// Shared AI learning loop — the one place every AI touchpoint plugs into so that
// "whatever the AI touches, it learns from and gets better at."
//
// Pattern for any AI feature:
//   1. Before generating: `const stats = await getAiStats(flow)` then append
//      `buildCorrectionHint(stats)` to the prompt (in-context learning from past fixes).
//   2. After a human verdict (approve/reject/edit): `recordAiFeedback(flow, action, {...})`.
//   3. To automate once proven: gate on `shouldAutoApprove(stats, confidence)`.
//
// Backed by public.ai_extraction_feedback + record_ai_extraction_feedback / ai_extraction_stats.
// The ledger is flow-keyed, so new touchpoints just pick a new `flow` string — no schema change.

import { dbRpc } from "@/integrations/supabase/db";

/** Known AI flows. Any string is valid — this union is just for discoverability/autocomplete. */
export type AiFlow =
  | "care_plan_extraction"
  | "hcp_price_extraction"
  | "onboarding_client"
  | "onboarding_worker"
  | "worker_onboarding_extraction"
  | "receipt_extraction"
  | "note_quality"
  | "compliance_mapping"
  | "sales_agent"
  | `agent_${string}` // per-agent-type flows (agent_support, agent_buyer, ...)
  | (string & {});

export type AiFeedbackAction = "approved" | "rejected" | "auto_approved" | "corrected";

export interface AiFlowStats {
  flow: string;
  samples: number;
  approved: number;
  rejected: number;
  auto_approved: number;
  approval_rate: number | null;
  is_trained: boolean;
  recent_corrections: string[];
}

/** Record a human (or auto) verdict on anything an AI produced. Best-effort — never throws. */
export async function recordAiFeedback(
  flow: AiFlow,
  action: AiFeedbackAction,
  opts: { confidence?: number | null; notes?: string | null; refId?: string | null } = {},
): Promise<void> {
  try {
    await dbRpc("record_ai_extraction_feedback", {
      _flow: flow,
      _action: action,
      _confidence: opts.confidence ?? null,
      _notes: opts.notes ?? null,
      _care_plan_id: opts.refId ?? null, // generic ref column (legacy name)
    });
  } catch {
    /* non-fatal: learning capture must never break the primary action */
  }
}

/** Rolling accuracy + recent corrections for a flow (null if unavailable). */
export async function getAiStats(flow: AiFlow): Promise<AiFlowStats | null> {
  try {
    const { data } = await dbRpc("ai_extraction_stats", { _flow: flow });
    return (data ?? null) as AiFlowStats | null;
  } catch {
    return null;
  }
}

/** Build an in-context "don't repeat these" hint from recent corrections, for prompt injection. */
export function buildCorrectionHint(stats: AiFlowStats | null, label = "past reviewer corrections"): string {
  const corr = stats?.recent_corrections;
  if (!Array.isArray(corr) || corr.length === 0) return "";
  return `\n\nLEARN FROM ${label.toUpperCase()} — do NOT repeat these mistakes:\n${corr
    .map((c, i) => `${i + 1}. ${c}`)
    .join("\n")}`;
}

/** Whether a high-confidence output should auto-approve given the flow's trained state. */
export function shouldAutoApprove(
  stats: AiFlowStats | null,
  confidence: number | null | undefined,
  minConfidence = 0.9,
): boolean {
  return !!stats?.is_trained && typeof confidence === "number" && confidence >= minConfidence;
}
