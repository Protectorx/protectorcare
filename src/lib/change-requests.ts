/**
 * Service change / upgrade requests (Phase 4).
 *
 * Both gates are enforced in the database by `decide_service_change_request()`, which is the only
 * path RLS permits to an approved row. Nothing here can approve anything — this module exists to
 * explain a decision before it is made, and to render the reasons the server already computed.
 */

export const REQUEST_TYPES = [
  { value: "increase_hours", label: "More hours" },
  { value: "decrease_hours", label: "Fewer hours" },
  { value: "add_service", label: "Add a service" },
  { value: "remove_service", label: "Remove a service" },
  { value: "change_schedule", label: "Change the schedule" },
  { value: "change_worker", label: "Change worker" },
  { value: "plan_upgrade", label: "Plan upgrade" },
  { value: "other", label: "Something else" },
] as const;

/** Who is asking. This decides WHICH consent the server will look for. */
export const REQUESTER_RELATIONSHIPS = [
  { value: "participant", label: "The participant themselves", needsConsent: false },
  { value: "family", label: "Family member", needsConsent: true },
  { value: "nominee", label: "Nominee", needsConsent: true },
  { value: "support_coordinator", label: "Support coordinator", needsConsent: true },
  { value: "plan_manager", label: "Plan manager", needsConsent: true },
  { value: "staff", label: "Our staff", needsConsent: true },
  { value: "provider", label: "Another provider", needsConsent: true },
] as const;

export const URGENCIES = [
  { value: "routine", label: "Routine" },
  { value: "soon", label: "Soon" },
  { value: "urgent", label: "Urgent" },
] as const;

/** Types where nothing extra is being bought, so no funding is required. */
export const COST_FREE_TYPES = new Set(["change_worker", "change_schedule", "decrease_hours", "remove_service"]);

export interface GateResult {
  consent_ok: boolean;
  budget_ok: boolean;
  can_approve: boolean;
  requester_relationship: string;
  estimated_cost: number | null;
  allocated: number;
  spent: number;
  committed: number;
  remaining: number | null;
  shortfall: number;
  reasons: string[];
  evaluated_at: string;
}

export interface ChangeRequest {
  id: string;
  client_id: string;
  request_type: string;
  support_category: string | null;
  category_code: string | null;
  current_value: string | null;
  requested_value: string | null;
  estimated_cost: number | null;
  rationale: string | null;
  urgency: string;
  requester_relationship: string;
  status: string;
  gate_snapshot: GateResult | null;
  consent_ok: boolean | null;
  budget_ok: boolean | null;
  decided_at: string | null;
  decision_notes: string | null;
  override_reason: string | null;
  created_at: string;
}

export const typeLabel = (v: string) =>
  REQUEST_TYPES.find((t) => t.value === v)?.label ?? v.replace(/_/g, " ");

export const relationshipLabel = (v: string) =>
  REQUESTER_RELATIONSHIPS.find((r) => r.value === v)?.label ?? v.replace(/_/g, " ");

export const money = (n: number | null | undefined) =>
  n == null ? "—" : n.toLocaleString("en-AU", { style: "currency", currency: "AUD" });

/**
 * What the decision screen should say before anyone clicks.
 *
 * Deliberately does NOT compute its own verdict from the numbers — it reads the server's. Two
 * implementations of the same rule is how a UI ends up promising an approval the database refuses.
 */
export function summariseGates(g: GateResult | null): {
  tone: "ok" | "blocked";
  headline: string;
  detail: string[];
} {
  if (!g) return { tone: "blocked", headline: "Not yet checked", detail: [] };
  if (g.can_approve) {
    return {
      tone: "ok",
      headline: "Consent and funding both check out.",
      detail: g.remaining != null
        ? [`${money(g.remaining)} remains after commitments.`]
        : ["No additional funding is needed for this change."],
    };
  }
  return {
    tone: "blocked",
    headline: "This cannot be approved as it stands.",
    detail: g.reasons ?? [],
  };
}

/** Is a decision still open? */
export const isOpen = (status: string) => ["draft", "submitted", "under_review"].includes(status);
