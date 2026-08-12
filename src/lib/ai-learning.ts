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
  /** Reviews where the human corrected NOTHING. Only these count toward the gate. */
  confirmed_clean: number;
  /** Clean confirmations required before the flow may skip human review (500). */
  confirmations_required: number;
  is_trained: boolean;
  recent_corrections: string[];
  /** Fields the model gets wrong most often — a far sharper prompt hint than free text. */
  top_corrected_fields: { field: string; corrections: number; example_ai?: string | null; example_human?: string | null }[];
}

/** One field as presented to a reviewer: what the AI said vs what the human confirmed. */
export interface AiFieldReview {
  field_path: string;
  ai_value?: string | null;
  human_value?: string | null;
  was_changed: boolean;
  confidence?: number | null;
  /** Clinical fields are ALWAYS human-confirmed, regardless of the flow's trained state. */
  is_clinical?: boolean;
}

/**
 * Record a full per-field review. This is the training signal: it stores an original -> corrected
 * diff per field, and a review with zero corrections counts toward the 500 clean confirmations
 * required before the flow may auto-approve. Best-effort — never throws.
 */
export async function recordAiFieldReview(
  flow: AiFlow,
  refId: string | null,
  fields: AiFieldReview[],
  opts: { confidence?: number | null; notes?: string | null } = {},
): Promise<void> {
  try {
    await dbRpc("record_ai_field_review", {
      _flow: flow,
      _ref_id: refId,
      _fields: fields,
      _confidence: opts.confidence ?? null,
      _notes: opts.notes ?? null,
    });
  } catch {
    /* non-fatal: learning capture must never break the primary action */
  }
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
  // Prefer the per-FIELD correction log: it names exactly which fields the model gets wrong and what
  // the right answer looked like, which is a far sharper hint than replaying free-text notes.
  const fields = stats?.top_corrected_fields;
  if (Array.isArray(fields) && fields.length > 0) {
    const lines = fields.map((f, i) => {
      const eg = f.example_ai != null && f.example_human != null
        ? ` (e.g. you said "${f.example_ai}", the correct value was "${f.example_human}")`
        : "";
      return `${i + 1}. ${f.field} — corrected ${f.corrections} time(s)${eg}`;
    });
    return `\n\nFIELDS YOU HAVE GOT WRONG BEFORE — take extra care with these and do NOT repeat the mistake:\n${lines.join("\n")}`;
  }
  const corr = stats?.recent_corrections;
  if (!Array.isArray(corr) || corr.length === 0) return "";
  return `\n\nLEARN FROM ${label.toUpperCase()} — do NOT repeat these mistakes:\n${corr
    .map((c, i) => `${i + 1}. ${c}`)
    .join("\n")}`;
}

/**
 * Whether an output may skip human review. Requires the flow to be trained — which now means 500
 * CLEAN confirmations, not 20 verdicts — AND a high confidence.
 *
 * `hasClinicalFields` is a hard veto: clinical data (medication, conditions, allergies, GP, EPOA,
 * hospital) is ALWAYS human-confirmed regardless of score or trained state, per the operator ruling.
 * A wrong medication that nobody read is not a risk worth automating away.
 */
export function shouldAutoApprove(
  stats: AiFlowStats | null,
  confidence: number | null | undefined,
  minConfidence = 0.9,
  hasClinicalFields = false,
): boolean {
  if (hasClinicalFields) return false;
  return !!stats?.is_trained && typeof confidence === "number" && confidence >= minConfidence;
}

/** Human-readable progress toward the auto-approval gate, for the review UI. */
export function trainingProgress(stats: AiFlowStats | null): { done: number; required: number; label: string } {
  const done = stats?.confirmed_clean ?? 0;
  const required = stats?.confirmations_required ?? 500;
  return {
    done,
    required,
    label: stats?.is_trained
      ? `Trained — ${done} clean confirmations. This flow may now skip human review (clinical fields still always require confirmation).`
      : `${done} of ${required} clean confirmations. Every extraction is human-reviewed until this reaches ${required}.`,
  };
}
