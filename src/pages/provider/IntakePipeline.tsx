// Intake pipeline — Desktop design → Provider → "Intake pipeline": referrals through to active
// service. Columns follow each client's records; dragging a card (or the arrows) records a manual
// override, which is audited and flagged on the card.
import { orgToday } from "@/lib/org-date";
import { useMemo, useState, type DragEvent } from "react";
import { Helmet } from "react-helmet-async";
import { Loader2 } from "lucide-react";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Tag } from "@/components/workspace/primitives";
import { useAuth } from "@/contexts/AuthContext";
import { useIntakePipeline, useMoveIntakeStage } from "@/hooks/use-provider-workspace";
import { INTAKE_STAGES, moveWarning, pipelineCard, pipelineColumns, type IntakeStage, type PipelineRow } from "@/lib/provider-workspace";
import { cn } from "@/lib/utils";

const todayIso = () => orgToday();

export default function IntakePipeline() {
  const { isReadOnly } = useAuth();
  const { data = [], isLoading, error } = useIntakePipeline();
  const move = useMoveIntakeStage();
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<IntakeStage | null>(null);
  const cols = useMemo(() => pipelineColumns(data), [data]);
  const today = todayIso();

  const moveTo = (r: PipelineRow, stage: IntakeStage) => {
    if (r.stage === stage || isReadOnly) return;
    const label = INTAKE_STAGES.find((s) => s.key === stage)!.label;
    move.mutate({ clientId: r.client_id, stage, label });
  };
  const onDrop = (stage: IntakeStage) => (e: DragEvent) => {
    e.preventDefault();
    setOver(null);
    const r = data.find((x) => x.client_id === drag);
    setDrag(null);
    if (r) moveTo(r, stage);
  };

  return (
    <div className="space-y-5">
      <Helmet><title>Intake pipeline — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Intake pipeline"
        description="Referrals through to active service."
      />

      {isLoading ? <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        : error ? <p className="text-sm text-destructive">Couldn’t load the pipeline: {(error as Error).message}</p>
        : (
          <>
            <div className="flex flex-col gap-3 lg:flex-row lg:items-start" data-testid="intake-board">
              {cols.map((c, ci) => (
                <div
                  key={c.key}
                  className={cn("min-w-0 flex-1", over === c.key && "bg-sidebar-active")}
                  onDragOver={(e) => { e.preventDefault(); setOver(c.key); }}
                  onDragLeave={() => setOver((o) => (o === c.key ? null : o))}
                  onDrop={onDrop(c.key)}
                >
                  <div className="flex items-baseline justify-between border-b-2 border-border pb-2">
                    <span className="text-[11px] font-bold uppercase tracking-[0.1em]">{c.label}</span>
                    <span className="text-[11px] text-foreground/60">{c.items.length}</span>
                  </div>
                  <div className="flex min-h-[60px] flex-col gap-2 pt-2.5">
                    {c.items.map((r) => {
                      const card = pipelineCard(r, today);
                      const prev = INTAKE_STAGES[ci - 1]?.key;
                      const next = INTAKE_STAGES[ci + 1]?.key;
                      const warn = r.manual ? moveWarning(r, r.stage) : null;
                      return (
                        <div
                          key={r.client_id}
                          draggable={!isReadOnly}
                          onDragStart={() => setDrag(r.client_id)}
                          onDragEnd={() => setDrag(null)}
                          className={cn("border-2 border-border bg-card px-3 py-2.5", !isReadOnly && "cursor-grab", drag === r.client_id && "opacity-50")}
                        >
                          <div className="text-[13px] font-bold">{r.client_name}</div>
                          <div className="mt-0.5 text-[11px] leading-[1.45] text-foreground/60">{card.sub}</div>
                          <div className="mt-1.5"><Tag tone={card.tone}>{card.tag}</Tag></div>
                          {warn && <div className="mt-1 text-[11px] font-semibold text-sidebar-primary">{warn}</div>}
                          {!isReadOnly && (
                            <div className="mt-1.5 flex justify-between">
                              {prev ? <button type="button" aria-label={`Move ${r.client_name} back`} className="text-[11px] text-foreground/50 hover:text-foreground" disabled={move.isPending} onClick={() => moveTo(r, prev)}>←</button> : <span />}
                              {next && <button type="button" aria-label={`Move ${r.client_name} forward`} className="text-[11px] text-foreground/50 hover:text-foreground" disabled={move.isPending} onClick={() => moveTo(r, next)}>→</button>}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            <p className="-mt-2 text-xs text-foreground/60">
              Drag cards between columns. Columns follow each client’s records — consent or a care plan, a signed agreement, a booked visit, a delivered visit; clients leave the board a month after their first visit.
            </p>
            {data.length === 0 && (
              <p className="border-2 border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                No clients in intake. Upload a care plan to start one.
              </p>
            )}
          </>
        )}
    </div>
  );
}
