// Worker app: forms on a shift. The organisation's published forms (checklists, assessments, intake),
// filled in about the shift's client and filed against the shift. Opened from "In shift".
import { useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useShift, useShiftForms, useSubmitShiftForm, type ShiftFormDef } from "@/hooks/use-worker-mobile";
import { answersForSubmit, fillableSchema, formSaveError, validateResponse } from "@/lib/form-schema";
import { workerMobileError } from "@/lib/worker-mobile";
import { MobileFormFields } from "@/components/mobile/FormFields";
import { LoadError } from "@/components/mobile/ds";
import { clock12 } from "@/lib/worker-shift";

const kicker: React.CSSProperties = { fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)" };
const rowBtn: React.CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, width: "100%", padding: "12px 0", background: "none", border: 0, borderBottom: "1px solid var(--color-neutral-300)", cursor: "pointer", minHeight: 44, textAlign: "left", fontFamily: "var(--font-body)", color: "var(--color-text)" };

const KIND_LABEL: Record<string, string> = { checklist: "Checklist", assessment: "Assessment", intake: "Intake", feedback: "Feedback", survey: "Survey" };

export default function ShiftForms() {
  const { id } = useParams();
  const navigate = useNavigate();
  const shift = useShift(id);
  const q = useShiftForms(id);
  const [open, setOpen] = useState<ShiftFormDef | null>(null);

  if (q.isError) return <LoadError what="the forms" onRetry={() => q.refetch()} busy={q.isFetching} />;
  if (q.isLoading || !q.data) {
    return <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}><Loader2 className="h-6 w-6 animate-spin" style={{ color: "var(--color-neutral-600)" }} /></div>;
  }
  const first = shift.data?.client.first ?? "the client";

  if (open) return <FillForm form={open} shiftId={id!} clientFirst={first} onDone={() => setOpen(null)} />;

  return (
    <div data-screen-label="Shift forms" style={{ flex: 1, overflow: "auto", padding: "18px 20px", paddingTop: "calc(18px + env(safe-area-inset-top))" }}>
      <button type="button" onClick={() => navigate(`/m/shift/${id}/on`)} style={{ background: "none", border: 0, padding: 0, fontSize: 13, color: "var(--color-accent-700)", cursor: "pointer", minHeight: 44 }}>← Back to the shift</button>
      <div style={{ fontFamily: "var(--font-heading)", fontSize: 24, fontWeight: 700 }}>Forms</div>
      <div style={{ fontSize: 13, color: "var(--color-neutral-700)", marginTop: 4 }}>Filled in about {first} and saved with this shift.</div>

      <div style={{ ...kicker, marginTop: 18 }}>Fill in</div>
      {q.data.forms.length === 0
        ? <div style={{ fontSize: 13, color: "var(--color-neutral-700)", padding: "12px 0" }}>Your organisation hasn’t published any forms yet.</div>
        : q.data.forms.map((f) => (
          <button key={f.id} type="button" style={rowBtn} onClick={() => setOpen(f)}>
            <span>
              <span style={{ display: "block", fontSize: 14, fontWeight: 600 }}>{f.title}</span>
              <span style={{ display: "block", fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{KIND_LABEL[f.kind] ?? f.kind}</span>
            </span>
            <span aria-hidden>›</span>
          </button>
        ))}

      {q.data.done.length > 0 && (
        <>
          <div style={{ ...kicker, marginTop: 22 }}>Filled on this shift</div>
          {q.data.done.map((d) => (
            <div key={d.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--color-neutral-300)", display: "flex", justifyContent: "space-between", gap: 10 }}>
              <span style={{ fontSize: 14 }}>{d.title}</span>
              <span style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>{clock12(d.submitted_at)}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function FillForm({ form, shiftId, clientFirst, onDone }: { form: ShiftFormDef; shiftId: string; clientFirst: string; onDone: () => void }) {
  const schema = useMemo(() => fillableSchema({ title: form.title, description: form.description, fields: form.fields }), [form]);
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submit = useSubmitShiftForm(shiftId);

  const back = <button type="button" onClick={onDone} style={{ background: "none", border: 0, padding: 0, fontSize: 13, color: "var(--color-accent-700)", cursor: "pointer", minHeight: 44 }}>← All forms</button>;
  if (!schema) {
    return (
      <div style={{ flex: 1, padding: "18px 20px", paddingTop: "calc(18px + env(safe-area-inset-top))" }}>
        {back}
        <div className="card" style={{ marginTop: 10, padding: 16 }}>
          <div className="card-title">This form can’t be filled in</div>
          <div className="card-meta" style={{ marginTop: 4 }}>Let your coordinator know — the form needs fixing in Forms.</div>
        </div>
      </div>
    );
  }
  const save = () => {
    const v = validateResponse(schema, answers);
    setErrors(v.errors);
    if (!v.ok) { toast.error("Some answers need attention."); return; }
    submit.mutate({ surveyId: form.id, answers: answersForSubmit(schema, answers) }, {
      onSuccess: () => { toast("Form saved with this shift"); onDone(); },
      onError: (e) => {
        const m = e instanceof Error ? e.message : "";
        toast.error(m.startsWith("answer") || m.startsWith("form_") || m === "rate_limited" ? formSaveError(e) : workerMobileError(e));
      },
    });
  };

  return (
    <div data-screen-label="Fill in a form" style={{ flex: 1, overflow: "auto", padding: "18px 20px", paddingTop: "calc(18px + env(safe-area-inset-top))" }}>
      {back}
      <div style={{ fontFamily: "var(--font-heading)", fontSize: 22, fontWeight: 700 }}>{schema.title}</div>
      <div style={{ fontSize: 13, color: "var(--color-neutral-700)", marginTop: 4 }}>{schema.description ?? `About ${clientFirst}.`}</div>
      <MobileFormFields schema={schema} answers={answers} errors={errors} disabled={submit.isPending} idPrefix="wmf"
        onChange={(k, val) => { setAnswers((a) => ({ ...a, [k]: val })); setErrors((e) => { const n = { ...e }; delete n[k]; return n; }); }} />
      <div style={{ paddingTop: 18, paddingBottom: "calc(16px + env(safe-area-inset-bottom))" }}>
        <button type="button" className="btn btn-primary btn-block" disabled={submit.isPending} onClick={save} style={{ minHeight: 52 }}>
          {submit.isPending ? "Saving…" : "Save form"}
        </button>
      </div>
    </div>
  );
}
