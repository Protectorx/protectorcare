// Plan Manager → Risk review (Desktop design). Scores come from get_pm_risk_flags; these helpers only
// shape them for the card: the tag, and the evidence manifest as one readable line.
import type { TagTone } from "@/components/workspace/primitives";

export interface RiskSignal { code: string; weight: number; text: string }
export interface RiskFlag {
  invoice_id: string; invoice_number: string | null; invoice_total: number | null; participant_name: string | null;
  provider_name: string | null; decision: string; score: number; signals: RiskSignal[];
  last_outcome: "held" | "cleared" | null; last_reviewed_at: string | null;
}

/** Score at which the design suggests a hold (and the sidebar badge counts the flag). */
export const HOLD_THRESHOLD = 50;

export function riskTag(score: number): { label: string; tone: TagTone } {
  // Two bands, as the design shows them (82 → Hold suggested, 34 → Low). Below the threshold the card
  // offers only Clear; the invoice can still be queried from the Claims board.
  if (score >= HOLD_THRESHOLD) return { label: "Hold suggested", tone: "accent" };
  return { label: "Low", tone: "neutral" };
}

/** "Manifest: a · b · c" — heaviest evidence first, reassuring notes last. */
export function manifestLine(signals: RiskSignal[]): string {
  const ordered = [...signals].sort((a, b) => b.weight - a.weight);
  return ordered.length ? `Manifest: ${ordered.map((s) => s.text).join(" · ")}.` : "Manifest: no signals.";
}
