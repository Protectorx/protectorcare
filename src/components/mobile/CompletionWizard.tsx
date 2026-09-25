// Worker design → completion wizard: note → wellbeing (+ incident) → travel & sign-off. The draft is
// kept on the device until it is submitted, so a reload or lost signal doesn't lose the note.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useDictation } from "@/hooks/use-dictation";
import { useCompleteShift, useTranslateNote } from "@/hooks/use-worker-mobile";
import {
  COMPLETION_STEPS, DICTATION_LANGUAGES, clearDraft, completionProblems, loadDraft, saveDraft, toCompletionPayload, type CompletionDraft,
} from "@/lib/worker-mobile";

function Chips<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-semibold">{label}</div>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
        {options.map(([v, l]) => (
          <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
            className={cn("min-h-10 border-2 px-3 text-sm font-semibold", value === v ? "border-foreground bg-foreground text-background" : "border-border bg-background")}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

export function CompletionWizard({ shiftId, clientName, onDone, onCancel }: { shiftId: string; clientName: string; onDone: () => void; onCancel: () => void }) {
  const [d, setD] = useState<CompletionDraft>(() => loadDraft(shiftId));
  const [step, setStep] = useState(0);
  const complete = useCompleteShift();
  const speech = useDictation();
  const translate = useTranslateNote();
  const [lang, setLang] = useState("en");
  const [original, setOriginal] = useState<string | null>(null);
  const speechLang = DICTATION_LANGUAGES.find(([k]) => k === lang)?.[1] ?? "en-AU";
  const problems = completionProblems(d);
  const set = <K extends keyof CompletionDraft>(k: K, v: CompletionDraft[K]) => setD((p) => ({ ...p, [k]: v }));

  useEffect(() => { saveDraft(shiftId, d); }, [shiftId, d]);

  const submit = () => complete.mutate(
    { shiftId, payload: toCompletionPayload(d) },
    { onSuccess: () => { clearDraft(shiftId); onDone(); } },
  );

  return (
    <div className="space-y-4 border-t-2 border-border pt-3">
      <div className="flex gap-1" aria-label="Progress">
        {COMPLETION_STEPS.map((s, i) => (
          <div key={s} className={cn("h-1.5 flex-1", i <= step ? "bg-primary" : "bg-muted")} title={s} />
        ))}
      </div>
      <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-primary">Step {step + 1} of {COMPLETION_STEPS.length} · {COMPLETION_STEPS[step]}</div>

      {step === 0 && (
        <div className="space-y-2">
          <Label htmlFor="wm-note">What support did you give {clientName}?</Label>
          <Textarea id="wm-note" rows={5} value={d.note} onChange={(e) => set("note", e.target.value)}
            placeholder="What you did together, how they went, anything the next worker should know." />
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Language you’re speaking or writing in" value={lang} onChange={(e) => setLang(e.target.value)}
              className="min-h-9 border-2 border-border bg-background px-2 text-sm">
              {DICTATION_LANGUAGES.map(([k, , l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            {speech.supported && (
              <Button type="button" variant="outline" size="sm"
                onClick={() => speech.listening ? speech.stop() : speech.start((t) => setD((p) => ({ ...p, note: `${p.note}${p.note ? " " : ""}${t}` })), speechLang)}>
                {speech.listening ? "Stop dictating" : "Dictate"}
              </Button>
            )}
            <Button type="button" variant="outline" size="sm" disabled={translate.isPending || d.note.trim().length < 3}
              onClick={() => translate.mutate({ text: d.note, sourceLanguage: lang }, {
                onSuccess: (r) => {
                  if (!r.was_translated) return;
                  setOriginal(d.note);
                  set("note", r.translated_text);
                },
              })}>
              {translate.isPending ? "Translating…" : "Translate to English"}
            </Button>
          </div>
          {original && (
            <p className="text-xs text-muted-foreground">
              Translated to English — check it reads right. <button type="button" className="underline" onClick={() => { set("note", original); setOriginal(null); }}>Undo</button>
            </p>
          )}
        </div>
      )}

      {step === 1 && (
        <div className="space-y-4">
          <Chips label="Mood" value={d.mood} onChange={(v) => set("mood", v)} options={[["good", "Good"], ["okay", "Okay"], ["low", "Low"]]} />
          <Chips label="Meals" value={d.meals} onChange={(v) => set("meals", v)} options={[["all", "All eaten"], ["some", "Some"], ["none", "None"]]} />
          <Chips label="Mobility" value={d.mobility} onChange={(v) => set("mobility", v)} options={[["usual", "As usual"], ["reduced", "Reduced"]]} />
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" checked={d.incident} onChange={(e) => set("incident", e.target.checked)} /> Something happened I need to report
          </label>
          {d.incident && (
            <div className="space-y-3 border-l-2 border-primary pl-3">
              <Chips label="How serious" value={d.incidentSeverity} onChange={(v) => set("incidentSeverity", v)}
                options={[["minor", "Minor"], ["moderate", "Moderate"], ["reportable", "Serious / reportable"]]} />
              <Chips label="Type" value={d.incidentType} onChange={(v) => set("incidentType", v)}
                options={[["behavioural", "Behaviour"], ["injury", "Injury or fall"], ["medication", "Medication"], ["property", "Property"], ["other", "Other"]]} />
              <div className="space-y-1.5">
                <Label htmlFor="wm-inc">What happened</Label>
                <Textarea id="wm-inc" rows={4} value={d.incidentDescription} onChange={(e) => set("incidentDescription", e.target.value)} />
              </div>
              {d.incidentSeverity === "reportable" && (
                <p className="text-xs font-semibold text-destructive">If anyone is in danger, call 000 first. Then phone your coordinator — serious incidents have strict reporting times.</p>
              )}
            </div>
          )}
        </div>
      )}

      {step === 2 && (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="wm-km">Kilometres travelled with or for the client</Label>
            <Input id="wm-km" inputMode="decimal" value={d.km} onChange={(e) => set("km", e.target.value)} placeholder="0" />
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={d.declared} onChange={(e) => set("declared", e.target.checked)} />
            <span>I declare this record is true and complete, and the support was delivered as recorded.</span>
          </label>
        </div>
      )}

      {problems[step].length > 0 && <ul className="list-disc pl-5 text-xs text-muted-foreground">{problems[step].map((p) => <li key={p}>{p}</li>)}</ul>}

      <div className="flex gap-2">
        <Button variant="outline" className="flex-1" onClick={() => (step === 0 ? onCancel() : setStep(step - 1))}>{step === 0 ? "Later" : "Back"}</Button>
        {step < COMPLETION_STEPS.length - 1 ? (
          <Button className="flex-1" disabled={problems[step].length > 0} onClick={() => setStep(step + 1)}>Next</Button>
        ) : (
          <Button className="flex-1" disabled={problems.some((p) => p.length > 0) || complete.isPending} onClick={submit}>
            {complete.isPending ? "Saving…" : "Check out & finish"}
          </Button>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">Your answers are saved on this phone until you finish.</p>
    </div>
  );
}
