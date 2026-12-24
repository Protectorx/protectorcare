// The collated early childhood team report, as it reads on screen and in print. A final report is laid out from its
// snapshot (what was signed off); a draft from the live goals and the contributions so far.
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/display-format";
import { collateReport, disciplineLabel, fmtDay, type EcGoal, type EcReport, type EcTeamMember } from "@/lib/early-childhood";

interface Props {
  report: EcReport;
  childName: string;
  liveGoals: EcGoal[];
  liveTeam: EcTeamMember[];
}

export function EcReportView({ report, childName, liveGoals, liveTeam }: Props) {
  const sections = collateReport(report, liveGoals);
  const snap = report.collated;
  const team = snap ? snap.team : liveTeam.filter((m) => m.discipline && m.employee_active !== false);
  const keyWorker = snap ? snap.key_worker : liveTeam.find((m) => m.is_key_worker && m.employee_active !== false) ?? null;

  return (
    <article className="space-y-4 text-sm" aria-label={`Team report: ${report.title}`}>
      <header className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-semibold">{report.title}</h3>
          <Badge variant={report.status === "final" ? "default" : "secondary"}>
            {report.status === "final" ? "Final" : "Draft"}
          </Badge>
        </div>
        <p className="text-muted-foreground">
          {snap?.child_name ?? childName}: {fmtDay(report.period_start)} to {fmtDay(report.period_end)}
        </p>
        {snap?.ndis_number_mask ? <p>NDIS number: {snap.ndis_number_mask}</p> : null}
        {report.services_started ? <p>Services started: {fmtDay(report.services_started)}</p> : null}
        <p>
          Key worker: {keyWorker ? `${keyWorker.name} (${disciplineLabel(keyWorker.discipline)})` : "none named"}
        </p>
      </header>

      <section aria-label="The team">
        <h4 className="font-medium">The team</h4>
        {team.length === 0 ? (
          <p className="text-muted-foreground">No practitioners recorded.</p>
        ) : (
          <ul className="list-disc pl-5">
            {team.map((m) => (
              <li key={m.employee_id}>
                {m.name}, {disciplineLabel(m.discipline)}
                {m.qualification ? `: ${m.qualification}` : ""}
                {m.is_key_worker ? " (key worker)" : ""}
              </li>
            ))}
          </ul>
        )}
        {report.people_involved ? <p className="mt-1">Also involved: {report.people_involved}</p> : null}
      </section>

      {sections.length === 0 ? (
        <p className="text-muted-foreground">The child has no reviewed goals on an active plan.</p>
      ) : sections.map((s, i) => (
        <section key={`${i}-${s.heading}`} className="space-y-2 rounded-md border p-3">
          <h4 className="font-medium">{s.heading}</h4>
          {s.parts.length > 0 && (
            <div>
              <p className="text-xs font-medium uppercase text-muted-foreground">How the team works on it</p>
              <ul className="list-disc pl-5">
                {s.parts.map((p, j) => (
                  <li key={j}>
                    {p.discipline}{p.owner ? ` (${p.owner})` : ""}: {p.strategy}
                    {p.routine ? `. Practised in: ${p.routine}` : ""}
                    {p.status !== "active" ? ` [${p.status}]` : ""}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {s.entries.length === 0 ? (
            <p className="text-muted-foreground">No progress written for this yet.</p>
          ) : s.entries.map((e, j) => (
            <div key={j} className="space-y-0.5">
              <p className="font-medium">{e.discipline}: {e.who}</p>
              <p className="whitespace-pre-wrap">{e.progress}</p>
              {e.baseline ? <p>Baseline: {e.baseline}</p> : null}
              {e.outcome ? <p>Now: {e.outcome}</p> : null}
              {e.recommendations ? <p>Recommends: {e.recommendations}</p> : null}
            </div>
          ))}
        </section>
      ))}

      {report.summary ? (
        <section>
          <h4 className="font-medium">Key worker summary</h4>
          <p className="whitespace-pre-wrap">{report.summary}</p>
        </section>
      ) : null}
      {report.next_steps ? (
        <section>
          <h4 className="font-medium">Next steps and recommendations</h4>
          <p className="whitespace-pre-wrap">{report.next_steps}</p>
        </section>
      ) : null}
      {report.status === "final" && (
        <p className="text-xs text-muted-foreground">
          Finalised {report.finalised_at ? formatDate(report.finalised_at) : ""}
          {report.finalised_by_name ? ` by ${report.finalised_by_name}` : ""}.
        </p>
      )}
    </article>
  );
}
