// PRTCAS: what the help assistant couldn't answer, and how people rated its guides — the reader for what
// it records (W3, AI-8). Both summaries are PRTCAS-only RPCs (help_guide_misses_summary,
// help_guide_feedback_summary; anyone else gets "prtcas_only"), across every organisation, with questions
// redacted before they were stored. A failed load is an error, never "nothing to show".
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DesignTable, Chip, Loading, PolicyCard, TableEmpty } from "@/components/admin/design";
import { QueryError } from "@/components/QueryError";
import { Tag } from "@/components/workspace/primitives";
import { dbRpc } from "@/integrations/supabase/db";
import { rpcMessage } from "@/lib/admin-design";
import { HELP_GUIDES } from "@/lib/help/guides";
import { SCREEN_LIBRARY } from "@/lib/help/screens";

export type HelpMiss = { reason: "no_answer" | "not_answered" | "ai_unavailable"; query: string; times: number; guide_ids: string[]; last_asked: string };
export type HelpGuideFeedback = {
  guide_id: string; guide_version: number; helpful: number; not_helpful: number; recent_unhelpful_questions: string[];
};

const PERIODS = [7, 30, 90] as const;
type Period = (typeof PERIODS)[number];

const REASON: Record<HelpMiss["reason"], { label: string; tone: "accent" | "outline" }> = {
  no_answer: { label: "No answer found", tone: "accent" },
  not_answered: { label: "Answer didn't help", tone: "outline" },
  // Asked while the AI (or ProtectorCare between it and the person) couldn't be reached: an outage, not a missing guide.
  ai_unavailable: { label: "AI couldn't be reached", tone: "outline" },
};

const fmt = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });

/** A guide or screen id in words: the guide's or screen's title, or the id when it's no longer in the library. */
function shownName(id: string): string {
  const g = HELP_GUIDES.find((x) => x.id === id);
  if (g) return g.title;
  const s = SCREEN_LIBRARY.screens.find((x) => x.id === id);
  return s ? `${s.title} (screen)` : `${id} (no longer in the library)`;
}

async function rpcList<T>(fn: string, args?: Record<string, unknown>): Promise<T[]> {
  const { data, error } = await dbRpc<T[]>(fn, args);
  if (error) throw new Error(rpcMessage(error.message));
  if (!Array.isArray(data)) throw new Error("The summary came back in a form this page doesn't recognise.");
  return data;
}

export function HelpInsights() {
  const [days, setDays] = useState<Period>(30);
  const misses = useQuery({
    queryKey: ["help_guide_misses_summary", days],
    queryFn: () => rpcList<HelpMiss>("help_guide_misses_summary", { _days: days }),
    meta: { errorInline: true },
  });
  const feedback = useQuery({
    queryKey: ["help_guide_feedback_summary"],
    queryFn: () => rpcList<HelpGuideFeedback>("help_guide_feedback_summary"),
    meta: { errorInline: true },
  });

  return (
    <div className="space-y-6">
      <PolicyCard kicker="What this shows">
        Questions people asked the help assistant that it couldn't answer, and the “Was this helpful?” votes on its guides — from
        every organisation, with emails, phone and ID numbers and dates removed before they were stored. Use them to decide which
        guides to write or fix next. “No answer found” also counts off-topic questions and questions asked where AI answers aren't
        on offer (not set up, switched off, allowance used up). Questions asked while the AI couldn't be reached are listed as
        “AI couldn't be reached” — they say nothing about a missing guide.
      </PolicyCard>

      <section aria-labelledby="help-insights-misses" className="space-y-2">
        <h2 id="help-insights-misses" className="text-[11px] uppercase tracking-[0.12em] text-foreground/60">Unanswered questions</h2>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Period">
          {PERIODS.map((d) => <Chip key={d} active={days === d} onClick={() => setDays(d)}>Last {d} days</Chip>)}
        </div>
        {misses.isLoading ? <Loading /> : misses.isError ? (
          <QueryError what="unanswered questions" error={misses.error} onRetry={() => misses.refetch()} retrying={misses.isFetching} />
        ) : (
          <DesignTable cols={["Question", "Why", "Times", "Last asked", "What it showed"]}
            empty={misses.data!.length === 0 ? <TableEmpty>No unanswered questions in the last {days} days.</TableEmpty> : null}>
            {misses.data!.map((m) => (
              <tr key={`${m.reason}:${m.query}`}>
                <td className="break-words">{m.query}</td>
                <td><Tag tone={REASON[m.reason]?.tone ?? "outline"}>{REASON[m.reason]?.label ?? m.reason}</Tag></td>
                <td className="tabular-nums">{m.times}</td>
                <td className="whitespace-nowrap">{fmt(m.last_asked)}</td>
                <td className="text-[12px] text-foreground/70">{(m.guide_ids ?? []).length ? m.guide_ids.map(shownName).join(", ") : "—"}</td>
              </tr>
            ))}
          </DesignTable>
        )}
      </section>

      <section aria-labelledby="help-insights-feedback" className="space-y-2">
        <h2 id="help-insights-feedback" className="text-[11px] uppercase tracking-[0.12em] text-foreground/60">Guide feedback (all time)</h2>
        {feedback.isLoading ? <Loading /> : feedback.isError ? (
          <QueryError what="guide feedback" error={feedback.error} onRetry={() => feedback.refetch()} retrying={feedback.isFetching} />
        ) : (
          <DesignTable cols={["Guide", "Helpful", "Not helpful", "Recent “not helpful” questions"]}
            empty={feedback.data!.length === 0 ? <TableEmpty>Nobody has rated a guide yet.</TableEmpty> : null}>
            {feedback.data!.map((f) => {
              const current = HELP_GUIDES.find((g) => g.id === f.guide_id)?.version;
              return (
                <tr key={`${f.guide_id}:${f.guide_version}`}>
                  <td>
                    <div className="font-semibold">{shownName(f.guide_id)}</div>
                    <div className="text-[11px] text-foreground/60">
                      version {f.guide_version}{current != null && current !== f.guide_version ? ` (the guide is now version ${current})` : ""}
                    </div>
                  </td>
                  <td className="tabular-nums">{f.helpful}</td>
                  <td className="tabular-nums">{f.not_helpful}</td>
                  <td className="text-[12px]">
                    {(f.recent_unhelpful_questions ?? []).length
                      ? <ul className="space-y-0.5">{f.recent_unhelpful_questions.map((q, i) => <li key={i} className="break-words">{q}</li>)}</ul>
                      : <span className="text-foreground/60">—</span>}
                  </td>
                </tr>
              );
            })}
          </DesignTable>
        )}
      </section>
    </div>
  );
}
