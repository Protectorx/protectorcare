// Staged review of what the AI read off an NDIS plan (G9b). Nothing reaches the onboarding form until
// the plan manager ticks it and presses "Use ticked values"; nothing is sent until they press Send.
import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { ExtractedPlan } from "@/lib/plan-extraction";
import { stagedExtractionFields, supportCategoryLabel, type ExtractionField } from "@/lib/pm-workspace";

const money = (n: number | null) => (n == null ? "—" : n.toLocaleString("en-AU", { style: "currency", currency: "AUD" }));

const LOW_KEYS: Record<ExtractionField, string[]> = {
  name: ["participant_name"], dob: ["date_of_birth"], planStart: ["plan_start"], planEnd: ["plan_end"], budgets: ["budgets"],
};

export function PlanExtractionReview({ plan, onApply, onDiscard }: {
  plan: ExtractedPlan;
  onApply: (use: Set<ExtractionField>) => void;
  onDiscard: () => void;
}) {
  const fields = stagedExtractionFields(plan);
  const [use, setUse] = useState<Set<ExtractionField>>(() => new Set(fields));
  const low = (f: ExtractionField) => LOW_KEYS[f].some((k) => plan.low_confidence_fields.includes(k));
  const toggle = (f: ExtractionField, on: boolean) => setUse((s) => { const n = new Set(s); if (on) n.add(f); else n.delete(f); return n; });

  const rows: Array<{ f: ExtractionField; label: string; value: React.ReactNode }> = [];
  if (plan.participant_name) rows.push({ f: "name", label: "Participant’s name", value: plan.participant_name });
  if (plan.date_of_birth) rows.push({ f: "dob", label: "Date of birth", value: plan.date_of_birth });
  if (plan.plan_start) rows.push({ f: "planStart", label: "Plan start", value: plan.plan_start });
  if (plan.plan_end) rows.push({ f: "planEnd", label: "Plan end", value: plan.plan_end });
  const budgetRows = plan.budgets.filter((b) => b.amount != null);
  if (budgetRows.length) {
    rows.push({
      f: "budgets", label: `Budgets (${budgetRows.length})`,
      value: (
        <ul className="space-y-0.5">
          {budgetRows.map((b, i) => (
            <li key={i}>
              {b.category ? supportCategoryLabel(b.category) : <span className="text-sidebar-primary">“{b.label}” — choose its category</span>} · {money(b.amount)}
            </li>
          ))}
        </ul>
      ),
    });
  }

  return (
    <div className="grid gap-2 border-2 border-dashed border-border p-3" role="region" aria-label="Details read from the plan">
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-medium">Read from the plan — check before using</p>
        {plan.confidence != null && <span className="text-[11px] text-muted-foreground">AI confidence {Math.round(plan.confidence * 100)}%</span>}
      </div>
      {rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nothing usable was found in this plan. Enter the details by hand.</p>
      ) : (
        <ul className="grid gap-1.5 text-[13px]">
          {rows.map((r) => (
            <li key={r.f} className="flex items-start gap-2">
              <Checkbox checked={use.has(r.f)} onCheckedChange={(v) => toggle(r.f, v === true)} aria-label={`Use ${r.label}`} className="mt-0.5" />
              <div>
                <span className="text-muted-foreground">{r.label}: </span>{r.value}
                {low(r.f) && <span className="ml-1 inline-flex items-center gap-1 text-[11px] text-sidebar-primary"><AlertTriangle className="h-3 w-3" />unsure — check it</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {plan.ndis_number && <p className="text-[11px] text-muted-foreground">NDIS number on the plan: {plan.ndis_number} (the provider records it when they confirm).</p>}
      {plan.total_funding != null && <p className="text-[11px] text-muted-foreground">Total funding on the plan: {money(plan.total_funding)}</p>}
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={use.size === 0} onClick={() => onApply(use)}>Use ticked values</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDiscard}>Discard</Button>
      </div>
    </div>
  );
}
