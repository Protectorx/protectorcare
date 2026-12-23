// P03: the client's active observation charts in the completion wizard (step 3). Every chart is optional; a chart
// left blank is not sent. The last reading of each is shown for context.
import { Seg } from "@/components/mobile/ds";
import type { ObservationChart } from "@/hooks/use-worker-mobile";
import {
  BGL_TIMINGS, BGL_TIMING_LABEL, FIELDS, KIND_FIELDS, KIND_LABEL, emptyKindDraft, kindProblems, kindTouched, summarise,
  type BglTiming, type KindDraft, type NumericField, type Observation, type ObservationKind,
} from "@/lib/observations";

const label11: React.CSSProperties = { fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)", marginBottom: 6 };

function ago(iso: string): string {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 60) return `${Math.max(mins, 0)} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `${hrs} h ago`;
  return `${Math.round(hrs / 24)} days ago`;
}

const OPENED = ["Bowels opened", "Not opened"] as const;
const BRISTOL = ["1", "2", "3", "4", "5", "6", "7"] as const;

export function ObservationFields({ chart, obs, onChange }: {
  chart: ObservationChart;
  obs: Partial<Record<ObservationKind, KindDraft>>;
  onChange: (kind: ObservationKind, d: KindDraft) => void;
}) {
  if (!chart.charts.length) return null;
  return (
    <div style={{ borderTop: "2px solid var(--color-divider)", marginTop: 18, paddingTop: 12 }}>
      <div style={{ fontFamily: "var(--font-heading)", fontSize: 18, fontWeight: 700 }}>Health observations</div>
      <div style={{ fontSize: 13, color: "var(--color-neutral-700)", margin: "4px 0 12px" }}>
        The charts kept for this client. Fill in what you measured; leave the rest blank.
      </div>
      {chart.charts.map((kind) => {
        const d = obs[kind] ?? emptyKindDraft();
        const set = (patch: Partial<KindDraft>) => onChange(kind, { ...d, ...patch });
        const setVal = (f: NumericField, v: string) => set({ values: { ...d.values, [f]: v } });
        const last = chart.last[kind];
        const problems = kindTouched(kind, d) ? kindProblems(kind, d) : [];
        return (
          <div key={kind} style={{ marginBottom: 18 }}>
            <div style={{ ...label11, display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
              <span>{KIND_LABEL[kind]}</span>
              {kindTouched(kind, d) && (
                <button type="button" onClick={() => onChange(kind, emptyKindDraft())}
                  style={{ background: "none", border: 0, padding: "4px 0", minHeight: 32, cursor: "pointer", fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-accent-700)" }}>
                  Clear
                </button>
              )}
              {last && !last.this_shift && (
                <span style={{ textTransform: "none", letterSpacing: 0 }}>
                  Last: {summarise({ ...(last as unknown as Observation), kind })} · {ago(last.observed_at)}
                </span>
              )}
            </div>
            {last?.this_shift && (
              <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginBottom: 8 }}>
                Already recorded on this shift: {summarise({ ...(last as unknown as Observation), kind })}. Sending a different
                reading replaces it (the first stays on record); clearing the form here does not remove it.
              </div>
            )}
            {kind === "bowel" && (
              <>
                <Seg<(typeof OPENED)[number]> options={OPENED}
                  value={d.bowel_opened === true ? OPENED[0] : d.bowel_opened === false ? OPENED[1] : null}
                  onChange={(v) => set({ bowel_opened: v === OPENED[0], values: v === OPENED[0] ? d.values : { ...d.values, bristol_type: "" } })} />
                {d.bowel_opened && (
                  <div style={{ marginTop: 10 }}>
                    <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginBottom: 6 }}>Bristol stool type (1 hard lumps to 7 liquid)</div>
                    <Seg<(typeof BRISTOL)[number]> options={BRISTOL}
                      value={(d.values.bristol_type as (typeof BRISTOL)[number] | undefined) ?? null}
                      onChange={(v) => setVal("bristol_type", v)} />
                  </div>
                )}
              </>
            )}
            {kind !== "bowel" && (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                {KIND_FIELDS[kind].map((f) => {
                  const def = FIELDS[f];
                  const id = `wm-obs-${f}`;
                  return (
                    <div key={f} className="field" style={{ margin: 0 }}>
                      <label htmlFor={id}>{def.short}{def.unit ? ` (${def.unit})` : ""}</label>
                      <input id={id} className="input" value={d.values[f] ?? ""} onChange={(e) => setVal(f, e.target.value)}
                        inputMode={def.dp ? "decimal" : "numeric"} aria-label={def.label} />
                    </div>
                  );
                })}
              </div>
            )}
            {kind === "glucose" && (
              <div style={{ marginTop: 10 }}>
                <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginBottom: 6 }}>When</div>
                <Seg<string> options={BGL_TIMINGS.map((t) => BGL_TIMING_LABEL[t])}
                  value={d.bgl_timing ? BGL_TIMING_LABEL[d.bgl_timing] : null}
                  onChange={(v) => set({ bgl_timing: BGL_TIMINGS.find((t) => BGL_TIMING_LABEL[t] === v) as BglTiming })} stacked />
              </div>
            )}
            {problems.length > 0 && (
              <div role="alert" style={{ fontSize: 12, color: "var(--color-accent-700)", marginTop: 8 }}>{problems.join(" ")}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
