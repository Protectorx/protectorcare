// Support Coordinator sections of the partner workspace (Desktop design → Support Coordinator).
// Data comes only from the engagement-scoped RPCs in use-entity-participant; nothing here reads a
// table directly.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { WorkspaceCard } from "@/components/workspace/primitives";
import { dbRpc } from "@/integrations/supabase/db";
import { burnRows } from "@/lib/sc-burn-rate";
import { summariseParticipantUtilisation } from "@/lib/sc-utilisation";
import {
  toFundingBucket, useEntityParticipantBudget, useEntityParticipantDetail, type EntityParticipantRow,
} from "@/hooks/use-entity-participant";
import CaseloadUtilisationPanel from "@/components/entities/CaseloadUtilisationPanel";
import ParticipantCareLog from "@/components/entities/ParticipantCareLog";
import ParticipantReports from "@/components/entities/ParticipantReports";
import ScRecommendationHistory from "@/components/entities/ScRecommendationHistory";
import { ParticipantPicker, type PickerParticipant } from "./ParticipantPicker";

const KIND_LABEL: Record<string, string> = { pm: "Plan management", sc: "Support coordination" };
const PLAN_LABEL: Record<string, string> = { plan_managed: "Plan-managed", ndia_managed: "NDIA-managed", self_managed: "Self-managed" };
const money = (n: number | null | undefined) =>
  n == null ? "—" : Number(n).toLocaleString("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
const day = (iso: string | null) => (iso ? format(new Date(`${iso.slice(0, 10)}T00:00:00`), "d MMM yyyy") : null);
const today = () => new Date().toISOString().slice(0, 10);

interface PickerProps {
  participants: PickerParticipant[];
  selected: string | null;
  onSelect: (id: string) => void;
}

function Loading() {
  return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
}

function NoParticipants() {
  return <p className="text-sm text-muted-foreground">No participants have chosen your service yet. Participants select their coordinator themselves — you’ll see them here once engaged.</p>;
}

// ── Participants: profile hub ─────────────────────────────────────────────────────────────────────
export function ScParticipantsSection({
  participants, selected, onSelect, rows, onStatement, onRecommend, canRecommend,
}: PickerProps & {
  rows: EntityParticipantRow[];
  onStatement: (id: string, name: string | null) => void;
  onRecommend: (id: string, name: string) => void;
  canRecommend: boolean;
}) {
  const detail = useEntityParticipantDetail(selected);
  if (participants.length === 0) return <NoParticipants />;
  const d = detail.data;
  const engagements = rows.filter((r) => r.participant_id === selected);
  const fields: Array<[string, string]> = d ? [
    ["Service", engagements.map((e) => `${KIND_LABEL[e.service_kind] ?? e.service_kind}${e.engaged_since ? ` · since ${day(e.engaged_since)}` : ""}`).join(" · ") || "—"],
    ["Plan", [d.plan_type ? PLAN_LABEL[d.plan_type] ?? d.plan_type : null, d.plan_status].filter(Boolean).join(" · ") || "—"],
    ["Plan period", d.plan_start ? `${day(d.plan_start)}${d.plan_end ? ` – ${day(d.plan_end)}` : ""}` : "—"],
    ["Total budget", money(d.total_budget)],
    ["Upcoming shifts", String(d.upcoming_shifts)],
  ] : [];

  return (
    <div>
      <ParticipantPicker participants={participants} value={selected} onChange={onSelect} />
      {detail.isLoading ? <Loading /> : !d ? (
        <p className="text-sm text-muted-foreground">No detail available for this participant.</p>
      ) : (
        <div className="space-y-5">
          <Table>
            <TableBody>
              {fields.map(([k, v]) => (
                <TableRow key={k}>
                  <TableCell className="w-48 text-[13px] text-muted-foreground">{k}</TableCell>
                  <TableCell className="text-[13px]">{v}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex flex-wrap gap-2.5">
            <Button variant="outline" className="min-h-[42px]" onClick={() => onStatement(d.participant_id, d.participant_name)}>Plan statement</Button>
            {canRecommend && (
              <Button variant="outline" className="min-h-[42px]" onClick={() => onRecommend(d.participant_id, d.participant_name ?? "Participant")}>Recommend providers</Button>
            )}
          </div>
          <ParticipantReports participantId={d.participant_id} />
          <p className="text-[11px] text-muted-foreground">Scoped summary only. For full plan documents, contact Protector & Care.</p>
        </div>
      )}
    </div>
  );
}

// ── Plan & budgets: burn rate per category ────────────────────────────────────────────────────────
export function ScBudgetsSection({ participants, selected, onSelect }: PickerProps) {
  const detail = useEntityParticipantDetail(selected);
  const budget = useEntityParticipantBudget(selected);
  const asOf = today();
  const buckets = useMemo(() => (budget.data ?? []).map(toFundingBucket), [budget.data]);
  const opts = { planStartDate: detail.data?.plan_start ?? null, planEndDate: detail.data?.plan_end ?? null, asOf };
  const overall = summariseParticipantUtilisation(buckets, opts);
  const rows = burnRows(buckets, opts);
  const alerts = rows.filter((r) => r.alert).length;
  const elapsed = overall.elapsedRatio != null ? Math.round(overall.elapsedRatio * 100) : null;
  const usedPct = overall.ratio != null ? Math.round(overall.ratio * 100) : null;

  return (
    <div className="space-y-8">
      {participants.length === 0 ? <NoParticipants /> : (
        <div>
          <ParticipantPicker participants={participants} value={selected} onChange={onSelect} />
          {detail.isLoading || budget.isLoading ? <Loading /> : buckets.length === 0 ? (
            <p className="text-sm text-muted-foreground">No funding categories are loaded for this participant yet.</p>
          ) : (
            <>
              <div className="mb-5 grid grid-cols-2 gap-3.5 lg:grid-cols-4">
                {[
                  { k: "Plan total", v: money(overall.allocated), sub: detail.data?.plan_start ? `${day(detail.data.plan_start)} – ${day(detail.data.plan_end) ?? "—"}` : "Plan dates not recorded" },
                  { k: "Spent to date", v: money(overall.spent), sub: [usedPct != null ? `${usedPct}% used` : null, elapsed != null ? `${elapsed}% elapsed` : null].filter(Boolean).join(" · ") },
                  { k: "Committed", v: money(overall.committed), sub: "agreements & bookings" },
                  { k: "Alerts", v: String(alerts), sub: alerts ? rows.filter((r) => r.alert).map((r) => r.label).join(", ") : "none" },
                ].map((s) => (
                  <div key={s.k} className="bg-card p-3.5">
                    <div className="text-[10px] uppercase tracking-[0.1em] text-primary">{s.k}</div>
                    <div className="mt-1 text-[26px] font-bold leading-tight tabular-nums">{s.v}</div>
                    <div className="mt-0.5 text-[11px] text-muted-foreground">{s.sub}</div>
                  </div>
                ))}
              </div>
              <div>
                {rows.map((r) => (
                  <div key={r.label} className="border-b py-3">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-sm font-semibold">{r.label}</span>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {money(r.used)} of {money(r.allocated)}{r.usedPct != null ? ` · ${r.usedPct}%` : ""}
                      </span>
                    </div>
                    <div className="relative mt-2 h-2.5 bg-muted" role="img" aria-label={`${r.usedPct ?? 0}% used${r.elapsedPct != null ? `, ${r.elapsedPct}% of plan elapsed` : ""}`}>
                      <div className={r.hot ? "absolute inset-y-0 left-0 bg-primary" : "absolute inset-y-0 left-0 bg-foreground"} style={{ width: `${r.usedPct ?? 0}%` }} />
                      {r.elapsedPct != null && <div className="absolute -inset-y-[3px] w-0.5 bg-muted-foreground" style={{ left: `${r.elapsedPct}%` }} />}
                    </div>
                    {r.alert && <div className="mt-1.5 text-xs font-semibold text-sidebar-primary">{r.alert}</div>}
                  </div>
                ))}
                <p className="mt-2 text-[11px] text-muted-foreground">The marker shows how much of the plan has elapsed. Projections are straight-line estimates from spend to date.</p>
              </div>
            </>
          )}
        </div>
      )}
      <div>
        <h2 className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Whole caseload</h2>
        <CaseloadUtilisationPanel onOpenParticipant={onSelect} />
      </div>
    </div>
  );
}

// ── Case notes ────────────────────────────────────────────────────────────────────────────────────
export function ScNotesSection({ participants, selected, onSelect }: PickerProps) {
  if (participants.length === 0) return <NoParticipants />;
  return (
    <div className="max-w-3xl">
      <ParticipantPicker participants={participants} value={selected} onChange={onSelect} />
      {selected && <ParticipantCareLog participantId={selected} />}
      <p className="mt-4 text-[11px] text-muted-foreground">Billable coordination time is recorded under My billing.</p>
    </div>
  );
}

// ── Provider directory ────────────────────────────────────────────────────────────────────────────
type Provider = { provider_id: string; entity_name: string | null; affiliated: boolean };

export function ScProvidersSection({ participants, onRecommend }: { participants: PickerParticipant[]; onRecommend: (id: string, name: string) => void }) {
  const [picked, setForId] = useState<string | null>(null);
  const forId = picked ?? participants[0]?.id ?? null;
  const providers = useQuery({
    queryKey: ["selectable_providers"],
    queryFn: async () => {
      const { data, error } = await dbRpc<Provider[]>("list_selectable_providers");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const target = participants.find((p) => p.id === forId) ?? null;

  return (
    <div className="space-y-6">
      <div>
        <p className="mb-2 text-[13px] text-muted-foreground">
          Recommendations present options to the participant, who chooses. Providers affiliated with the umbrella are flagged so the conflict is disclosed.
        </p>
        <ParticipantPicker participants={participants} value={forId} onChange={setForId} />
        <Button className="min-h-[42px]" disabled={!target} onClick={() => target && onRecommend(target.id, target.name)}>
          Recommend providers{target ? ` for ${target.name}` : ""}
        </Button>
      </div>

      {providers.isLoading ? <Loading /> : providers.error ? (
        <p className="text-sm text-destructive">Couldn’t load the provider directory.</p>
      ) : (
        <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(260px,1fr))]">
          {(providers.data ?? []).map((p) => (
            <WorkspaceCard
              key={p.provider_id}
              kicker="Registered provider"
              title={p.entity_name ?? "Provider"}
              tag={p.affiliated ? "Affiliated — disclose" : "Independent"}
              tone={p.affiliated ? "outline" : "neutral"}
            />
          ))}
        </div>
      )}

      <div>
        <h2 className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Recommendations sent</h2>
        <ScRecommendationHistory />
      </div>
    </div>
  );
}
