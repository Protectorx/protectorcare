// Worker design → Completion wizard (Worker.dc.html, "Completion wizard"): 1 supports delivered,
// 2 progress note (dictation in the worker's own language, translated to English; draft from the
// entries), 3 wellbeing & incidents, 4 medication, travel & submit. A note that already covers
// wellbeing jumps from 2 to 4 with those answers filled in. The draft stays on the phone until it
// is submitted. Step 3 also asks for the client's active observation charts (P03); those are recorded
// (worker_mobile_record_observations) just before the shift is completed.
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { useCompleteShift, useObservationChart, useRecordObservations, useShift, useTranslateNote } from "@/hooks/use-worker-mobile";
import { toast } from "sonner";
import { ObservationFields } from "@/components/mobile/ObservationFields";
import { breachLabel, observationsToSend, unrecordedSummary } from "@/lib/observations";
import { workerMobileError } from "@/lib/worker-mobile";
import { useDictation } from "@/hooks/use-dictation";
import {
  cantSubmit, clearShiftDraft, composeDraft, loadShiftDraft, prefillFromNote, prefillSummary, saveShiftDraft, toCompletePayload,
  type IncidentChoice, type Meals, type MedChoice, type Mobility, type Mood, type Severity, type ShiftDraft,
} from "@/lib/worker-shift";
import { TaskRows, Tick, tickBox } from "./OnShift";
import { Seg, LoadError } from "@/components/mobile/ds";

const label11: React.CSSProperties = { fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)", marginBottom: 6 };
const h22: React.CSSProperties = { fontFamily: "var(--font-heading)", fontSize: 22, fontWeight: 700 };
const sub13: React.CSSProperties = { fontSize: 13, color: "var(--color-neutral-700)", margin: "6px 0 14px" };
const heardBox: React.CSSProperties = { border: "2px solid var(--color-divider)", background: "var(--color-neutral-100)", padding: "10px 12px" };
const Mic = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19v3" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><rect x="9" y="2" width="6" height="13" rx="3" /></svg>;
const Sparkle = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" /></svg>;

/** The phone's language for speech recognition, and its name in that language ("Türkçe"). */
function deviceLanguage(): { tag: string; code: string; english: boolean } {
  const tag = (typeof navigator !== "undefined" && navigator.language) || "en-AU";
  const code = tag.split("-")[0].toLowerCase();
  return { tag, code, english: code === "en" };
}
function languageName(code: string): string {
  try { return new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code; } catch { return code; }
}

/** Dictation into a text field: English straight in; any other language heard, then translated. */
function useNoteDictation(onEnglish: (text: string) => void, onHeard: (orig: string, lang: string) => void, onTranslated: () => void) {
  const speech = useDictation();
  const translate = useTranslateNote();
  const lang = deviceLanguage();
  const start = () => speech.start((text) => {
    if (lang.english) { onEnglish(text); return; }
    onHeard(text, languageName(lang.code));
    translate.mutate({ text, sourceLanguage: lang.code }, {
      onSuccess: (r) => {
        if (r.original_language) onHeard("", languageName(r.original_language.split("-")[0]));
        onEnglish(r.was_translated ? r.translated_text : text);
        if (r.was_translated) onTranslated();
      },
    });
  }, lang.tag);
  return { ...speech, start, detecting: speech.listening && !lang.english };
}

export default function CompleteShift() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data: shift, isLoading, isError, refetch, isFetching } = useShift(id);
  const complete = useCompleteShift();
  const { data: chart, isLoading: chartLoading } = useObservationChart(id);
  const recordObs = useRecordObservations();
  // why the observations were not recorded; the worker can fix them or complete the shift without them
  const [obsError, setObsError] = useState<string | null>(null);
  const [d, setD] = useState<ShiftDraft | null>(null);
  const [wiz, setWiz] = useState(1);
  const [drafting, setDrafting] = useState(false);
  const draftTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => { if (shift && !d) setD(loadShiftDraft(shift.id, shift.tasks)); }, [shift, d]);
  useEffect(() => { if (shift && d) saveShiftDraft(shift.id, d); }, [shift, d]);
  useEffect(() => () => { if (draftTimer.current) clearInterval(draftTimer.current); }, []);

  const set = <K extends keyof ShiftDraft>(k: K, v: ShiftDraft[K]) => setD((p) => p && ({ ...p, [k]: v }));
  const append = (k: "note" | "incNote") => (text: string) => setD((p) => p && ({ ...p, [k]: p[k] ? `${p[k]} ${text}` : text }));

  const noteDict = useNoteDictation(append("note"),
    (orig, lang) => setD((p) => p && ({ ...p, heard: orig ? (p.heard ? `${p.heard} ${orig}` : orig) : p.heard, heardLang: lang })),
    () => set("translated", true));
  const incDict = useNoteDictation(append("incNote"),
    (orig, lang) => setD((p) => p && ({ ...p, incHeard: orig ? (p.incHeard ? `${p.incHeard} ${orig}` : orig) : p.incHeard, heardLang: lang })),
    () => set("incTranslated", true));

  if (isError) return <LoadError what="this shift" onRetry={() => refetch()} busy={isFetching} />;
  if (isLoading || !shift || !d) {
    return <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}><Loader2 className="h-6 w-6 animate-spin" style={{ color: "var(--color-neutral-600)" }} /></div>;
  }

  const first = shift.client.first ?? "the client";
  const missed = d.tasks.filter((t) => !t.done).length;
  const kmNum = parseFloat(d.km) || 0;
  const rate = Number(shift.km_rate) || 0;
  const toggleTask = (i: number) => setD((p) => p && ({ ...p, tasks: p.tasks.map((t, j) => (j === i ? { ...t, done: !t.done } : t)) }));

  const aiAssist = () => {
    if (drafting) { if (draftTimer.current) clearInterval(draftTimer.current); setDrafting(false); return; }
    noteDict.stop();
    const words = composeDraft(first, d).split(" ");
    let i = 0;
    setD((p) => p && ({ ...p, note: "", heard: "", translated: false, aiDone: false }));
    setDrafting(true);
    draftTimer.current = setInterval(() => {
      if (i >= words.length) { if (draftTimer.current) clearInterval(draftTimer.current); setDrafting(false); set("aiDone", true); return; }
      const w = words[i++];
      setD((p) => p && ({ ...p, note: p.note ? `${p.note} ${w}` : w }));
    }, 60);
  };

  const next = () => {
    if (wiz === 2 && d.note.trim()) {
      const r = prefillFromNote(d.note, d);
      // a note that covers wellbeing skips step 3, unless the client has observation charts to fill in
      if (r) { setD((p) => p && ({ ...p, ...r.patch })); setWiz(r.skip && !chartLoading && !chart?.charts.length ? 4 : 3); return; }
    }
    setWiz((w) => Math.min(4, w + 1));
  };
  const back = () => (wiz === 1 ? navigate(`/m/shift/${shift.id}/on`) : setWiz((w) => w - 1));

  const submit = async (withoutObservations = false) => {
    // the observations first: a refused value stops here, before the shift is closed, unless the worker chooses
    // to complete the shift without them
    const obs = withoutObservations ? { payload: [], problem: null } : observationsToSend(chart?.charts, d.obs ?? {});
    if (obs.problem) { setObsError(obs.problem); toast.error(obs.problem); return; }
    if (obs.payload.length) {
      try {
        const r = await recordObs.mutateAsync({ shiftId: shift.id, observations: obs.payload });
        const out = Object.values(r?.breaches ?? {}).flat();
        if (out.length) toast.warning(`Outside ${first}’s usual range: ${out.map(breachLabel).join(", ")}. The office has been told.`);
      } catch (e) {
        const msg = workerMobileError(e);
        setObsError(msg); toast.error(msg); return;
      }
    }
    setObsError(null);
    const payload = toCompletePayload(d);
    // completing without the observations: what was entered goes into the progress note, so it is not lost
    const unrecorded = withoutObservations ? unrecordedSummary(chart?.charts, d.obs ?? {}) : null;
    if (unrecorded) payload._note = `${payload._note}\n\n${unrecorded}`;
    const withOriginal = d.translated && d.heard ? `${payload._note}\n\nOriginal (${d.heardLang}): ${d.heard}` : payload._note;
    const incident = payload._incident && d.incTranslated && d.incHeard
      ? { ...payload._incident, description: `${payload._incident.description}\n\nOriginal (${d.heardLang}): ${d.incHeard}` } : payload._incident;
    complete.mutate({ shiftId: shift.id, payload: { ...payload, _note: withOriginal, _incident: incident } }, {
      onSuccess: (r) => {
        try { sessionStorage.setItem(`pc_wm_done_${shift.id}`, JSON.stringify({ ...r, first, client: shift.client.name, service: shift.service, checked_out_at: new Date().toISOString() })); } catch { /* ignore */ }
        clearShiftDraft(shift.id);
        navigate(`/m/shift/${shift.id}/done`, { replace: true });
      },
    });
  };

  const cells = [1, 2, 3, 4].map((n) => <span key={n} style={{ height: 6, background: n <= wiz ? "var(--color-accent)" : "var(--color-neutral-300)" }} />);
  const medSub = shift.medications.length ? `Scheduled: ${shift.medications.join(", ")}.` : "No scheduled medication on the chart for this shift.";

  return (
    <div data-screen-label="Completion wizard" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
      <div style={{ padding: "12px 20px 0", paddingTop: "calc(12px + env(safe-area-inset-top))" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <div style={{ fontFamily: "var(--font-heading)", fontWeight: 700, fontSize: 16 }}>Complete shift</div>
          <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>Step {wiz} of 4</div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 3, marginTop: 10 }}>{cells}</div>
      </div>

      <div style={{ flex: 1, overflow: "auto", padding: "18px 20px" }}>
        {wiz === 1 && (
          <>
            <div style={h22}>Supports delivered</div>
            <div style={sub13}>These were rostered by your coordinator from {first}’s care plan — tick what was delivered. Anything left unticked needs a reason at submit.</div>
            {d.tasks.length ? <TaskRows draft={d} onToggle={toggleTask} />
              : <div style={{ fontSize: 13, color: "var(--color-neutral-700)" }}>No supports are listed on {first}’s care plan for this shift.</div>}
          </>
        )}

        {wiz === 2 && (
          <>
            <div style={h22}>Progress note</div>
            <div style={sub13}>Saved to {first}’s client record. Plain, objective language.</div>
            {(d.heard || noteDict.detecting) && (
              <div style={{ ...heardBox, marginBottom: 10 }}>
                <div style={{ fontSize: 10, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)" }}>
                  {!d.heard ? "Listening — detecting language…" : `Heard · ${d.heardLang} detected`}
                </div>
                <div style={{ fontSize: 13, lineHeight: 1.5, marginTop: 4, fontStyle: "italic" }}>{d.heard || "· · ·"}</div>
              </div>
            )}
            <textarea className="input" value={d.note} onChange={(e) => set("note", e.target.value)} placeholder="What happened during the shift…"
              style={{ width: "100%", minHeight: 180, boxSizing: "border-box", resize: "vertical", fontFamily: "var(--font-body)", fontSize: 14, lineHeight: 1.55 }} />
            <div style={{ display: "flex", gap: 10, marginTop: 10 }}>
              <button className="btn btn-secondary" disabled={!noteDict.supported} onClick={() => (noteDict.listening ? noteDict.stop() : noteDict.start())} style={{ flex: 1, minHeight: 44, display: "inline-flex", gap: 8, alignItems: "center" }}>
                <Mic />{noteDict.listening ? "Listening… tap to stop" : "Dictate note"}
              </button>
              <button className="btn btn-secondary" onClick={aiAssist} style={{ flex: 1, minHeight: 44, display: "inline-flex", gap: 8, alignItems: "center" }}>
                <Sparkle />{drafting ? "Drafting… tap to stop" : "AI assist"}
              </button>
            </div>
            {d.translated && (
              <div style={{ marginTop: 10 }}><span className="tag tag-accent">Translated to English</span><span style={{ fontSize: 11, color: "var(--color-neutral-600)", marginLeft: 8 }}>Original transcript attached to the record</span></div>
            )}
            {d.aiDone && (
              <div style={{ marginTop: 10 }}><span className="tag tag-outline">AI-assisted draft</span><span style={{ fontSize: 11, color: "var(--color-neutral-600)", marginLeft: 8 }}>Drafted from your shift entries — review & edit before submitting</span></div>
            )}
          </>
        )}

        {wiz === 3 && (
          <>
            <div style={h22}>Wellbeing & incidents</div>
            <div style={sub13}>Quick observations — flags trends for the care team.</div>
            <div style={label11}>Mood</div>
            <div style={{ marginBottom: 16 }}><Seg<Mood> options={["Good", "Flat", "Distressed"]} value={d.mood} onChange={(v) => set("mood", v)} /></div>
            <div style={label11}>Meals</div>
            <div style={{ marginBottom: 16 }}><Seg<Meals> options={["Ate well", "Partial", "Refused"]} value={d.meals} onChange={(v) => set("meals", v)} /></div>
            <div style={label11}>Mobility</div>
            <Seg<Mobility> options={["Independent", "Assisted"]} value={d.mob} onChange={(v) => set("mob", v)} />
            <div style={{ borderTop: "2px solid var(--color-divider)", marginTop: 18, paddingTop: 12 }}>
              <div style={{ fontFamily: "var(--font-heading)", fontSize: 18, fontWeight: 700 }}>Incidents</div>
              <div style={{ fontSize: 13, color: "var(--color-neutral-700)", margin: "4px 0 12px" }}>Reportable incidents escalate to your coordinator immediately.</div>
            </div>
            <Seg<IncidentChoice> stacked options={["No incident to report", "Report an incident"]} value={d.incident} onChange={(v) => set("incident", v)} />
            {d.incident === "Report an incident" && (
              <>
                {(d.incHeard || incDict.detecting) && (
                  <div style={{ ...heardBox, marginTop: 12 }}>
                    <div style={{ fontSize: 10, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)" }}>
                      {!d.incHeard ? "Listening — detecting language…" : `Heard · ${d.heardLang} detected`}
                    </div>
                    <div style={{ fontSize: 13, lineHeight: 1.5, marginTop: 4, fontStyle: "italic" }}>{d.incHeard || "· · ·"}</div>
                  </div>
                )}
                <textarea className="input" value={d.incNote} onChange={(e) => set("incNote", e.target.value)} placeholder="What happened, when, who was involved…"
                  style={{ width: "100%", minHeight: 110, boxSizing: "border-box", marginTop: 12, fontFamily: "var(--font-body)", fontSize: 14 }} />
                <div style={{ ...label11, margin: "12px 0 6px" }}>Severity</div>
                <Seg<Severity> options={["Minor", "Moderate", "Reportable"]} value={d.sev} onChange={(v) => set("sev", v)} />
                <button className="btn btn-secondary" disabled={!incDict.supported} onClick={() => (incDict.listening ? incDict.stop() : incDict.start())} style={{ marginTop: 14, minHeight: 44, display: "inline-flex", gap: 8, alignItems: "center" }}>
                  <Mic />{incDict.listening ? "Listening… tap to stop" : "Dictate note"}
                </button>
                {d.incTranslated && (
                  <div style={{ marginTop: 10 }}><span className="tag tag-accent">Translated to English</span><span style={{ fontSize: 11, color: "var(--color-neutral-600)", marginLeft: 8 }}>Original transcript attached to the incident record</span></div>
                )}
              </>
            )}
            {chart && <ObservationFields chart={chart} obs={d.obs ?? {}} onChange={(kind, v) => setD((p) => p && ({ ...p, obs: { ...(p.obs ?? {}), [kind]: v } }))} />}
          </>
        )}

        {wiz === 4 && (
          <>
            <div style={h22}>Medication, travel & submit</div>
            <div style={sub13}>{medSub}</div>
            {d.prefilled && (
              <div style={{ border: "2px solid var(--color-divider)", background: "var(--color-neutral-100)", padding: "12px 14px", marginBottom: 14 }}>
                <div style={{ fontSize: 10, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)" }}>Completed from your note — review before submitting</div>
                <div style={{ fontSize: 13, lineHeight: 1.6, marginTop: 6 }}>{prefillSummary(d)}</div>
                <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 6 }}>Tap Back to adjust wellbeing or incidents. The declaration is pre-ticked — just check and submit.</div>
              </div>
            )}
            <Seg<MedChoice> stacked options={["Prompted & taken", "Refused — coordinator notified", "Not scheduled"]} value={d.meds} onChange={(v) => set("meds", v)} />
            <div style={{ ...label11, margin: "18px 0 8px" }}>Travel this shift</div>
            <div className="field"><label htmlFor="wm-km">Distance (km) — travel for this shift</label>
              <input id="wm-km" className="input" value={d.km} onChange={(e) => set("km", e.target.value)} inputMode="decimal" /></div>
            <button onClick={() => set("transported", !d.transported)} style={{ marginTop: 12, padding: "12px 14px", minHeight: 44, width: "100%", textAlign: "left", border: "2px solid var(--color-divider)", background: d.transported ? "var(--color-text)" : "var(--color-bg)", color: d.transported ? "var(--color-neutral-100)" : "var(--color-text)", fontFamily: "var(--font-body)", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>
              {d.transported ? "✓ Client was transported" : "Client was transported"}
            </button>
            <div style={{ borderTop: "2px solid var(--color-divider)", marginTop: 14, paddingTop: 10, display: "flex", justifyContent: "space-between", fontSize: 14 }}>
              <span style={{ color: "var(--color-neutral-700)" }}>Claim @ ${rate.toFixed(2)}/km</span>
              <span style={{ fontFamily: "var(--font-heading)", fontWeight: 700 }}>${(kmNum * rate).toFixed(2)}</span>
            </div>
            {obsError && (
              <div role="alert" style={{ border: "2px solid var(--color-accent)", padding: "12px 14px", marginTop: 14 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: "var(--color-accent-700)" }}>The observations were not recorded</div>
                <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 2 }}>{obsError}</div>
                <div style={{ display: "flex", gap: 10, marginTop: 10, flexWrap: "wrap" }}>
                  <button className="btn btn-secondary" onClick={() => { setObsError(null); setWiz(3); }} style={{ minHeight: 44 }}>Fix observations</button>
                  <button className="btn btn-ghost" onClick={() => submit(true)} disabled={cantSubmit(d) || complete.isPending || recordObs.isPending} style={{ minHeight: 44 }}>Complete without them</button>
                </div>
              </div>
            )}
            {missed > 0 && (
              <div style={{ border: "2px solid var(--color-accent)", padding: "12px 14px", marginTop: 14 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: "var(--color-accent-700)" }}>{missed} rostered support{missed === 1 ? "" : "s"} not completed</div>
                <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 2 }}>Your coordinator is notified. Briefly explain why — required.</div>
                <textarea className="input" value={d.missReason} onChange={(e) => set("missReason", e.target.value)} placeholder={`e.g. ${first} declined the outing today; rescheduled`}
                  style={{ width: "100%", minHeight: 70, boxSizing: "border-box", marginTop: 8, fontFamily: "var(--font-body)", fontSize: 13 }} />
              </div>
            )}
            <button role="checkbox" aria-checked={d.declared} onClick={() => set("declared", !d.declared)}
              style={{ display: "flex", gap: 12, alignItems: "center", width: "100%", marginTop: 16, padding: "12px 0", background: "none", border: 0, borderTop: "2px solid var(--color-divider)", cursor: "pointer", minHeight: 44, fontFamily: "var(--font-body)", color: "var(--color-text)" }}>
              <span style={tickBox(d.declared)}>{d.declared && <Tick />}</span>
              <span style={{ fontSize: 13, lineHeight: 1.5, textAlign: "left" }}>I declare this record is true and accurate.</span>
            </button>
          </>
        )}
      </div>

      <div style={{ display: "flex", gap: 10, padding: "14px 20px", paddingBottom: "calc(14px + env(safe-area-inset-bottom))", borderTop: "2px solid var(--color-divider)" }}>
        <button className="btn btn-ghost" onClick={back} style={{ minHeight: 48, minWidth: 88 }}>{wiz === 1 ? "Cancel" : "Back"}</button>
        {wiz < 4
          ? <button className="btn btn-primary" onClick={next} style={{ flex: 1, minHeight: 48 }}>Next</button>
          : <button className="btn btn-primary" onClick={() => submit()} disabled={cantSubmit(d) || complete.isPending || recordObs.isPending} style={{ flex: 1, minHeight: 48 }}>{complete.isPending || recordObs.isPending ? "Submitting…" : "Submit & check out"}</button>}
      </div>
    </div>
  );
}
