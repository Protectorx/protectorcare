// "Forms" for the participant / family login: forms the provider sent them (surveys, feedback,
// intake questions). Each is answered once, against the copy that was sent; what they sent is shown
// back to them under "Sent". Only forms addressed to this login are listed (mportal_forms).
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { usePortal } from "@/components/mobile/PortalLayout";
import { usePortalAction, usePortalForms, type PortalFormOpen } from "@/hooks/use-mobile-portal";
import { answersForSubmit, displaySchema, fillableSchema, validateResponse } from "@/lib/form-schema";
import { shortDate } from "@/lib/mobile-portal";
import { MobileAnswers, MobileFormFields } from "@/components/mobile/FormFields";
import { LoadFail, Spinner, caps, h1, muted, rowBtn, ruled, sub } from "./ui";

/** The day a timestamp falls on here, as YYYY-MM-DD (not in UTC, which is the day before for a morning in Australia). */
const localDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export default function Forms() {
  const ctx = usePortal();
  const q = usePortalForms();
  const [open, setOpen] = useState<PortalFormOpen | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const provider = ctx.brand?.provider_name ?? "your provider";

  if (open) return <Answer form={open} provider={provider} onDone={() => setOpen(null)} />;

  return (
    <div data-screen-label="Forms">
      <Link to="/m/me" style={{ fontSize: 13, color: "var(--color-accent-700)" }}>← Settings</Link>
      <div style={{ ...h1, marginTop: 6 }}>Forms</div>
      <div style={sub}>Questions {provider} has asked you to answer. Your answers go straight to them.</div>
      {q.isLoading && <Spinner />}
      {q.isError && <LoadFail what="your forms" retry={() => q.refetch()} />}

      {q.data && (
        <>
          <div style={{ ...caps, marginTop: 18 }}>To fill in</div>
          {q.data.open.length === 0 && <div style={muted}>Nothing to fill in right now.</div>}
          {q.data.open.map((f) => (
            <button key={f.id} type="button" style={rowBtn} onClick={() => setOpen(f)}>
              <span>
                <span style={{ display: "block", fontSize: 14, fontWeight: 600 }}>{f.title}</span>
                <span style={{ display: "block", fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>
                  Sent {shortDate(localDay(f.sent_at))}{f.due_on ? ` · please answer by ${shortDate(f.due_on)}` : ""}
                </span>
              </span>
              <span aria-hidden>›</span>
            </button>
          ))}

          {q.data.answered.length > 0 && (
            <div style={ruled}>
              <div style={{ ...caps, marginBottom: 4 }}>Sent</div>
              {q.data.answered.map((a) => {
                const schema = displaySchema({ title: a.title, fields: a.fields });
                return (
                  <div key={a.id} style={{ borderBottom: "1px solid var(--color-neutral-300)" }}>
                    <button type="button" style={{ ...rowBtn, borderBottom: 0 }} aria-expanded={shown === a.id}
                      onClick={() => setShown(shown === a.id ? null : a.id)}>
                      <span>
                        <span style={{ display: "block", fontSize: 14, fontWeight: 600 }}>{a.title}</span>
                        <span style={{ display: "block", fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>Answered {shortDate(localDay(a.answered_at))}</span>
                      </span>
                      <span aria-hidden>{shown === a.id ? "–" : "+"}</span>
                    </button>
                    {shown === a.id && schema && <MobileAnswers schema={schema} answers={a.answers} />}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Answer({ form, provider, onDone }: { form: PortalFormOpen; provider: string; onDone: () => void }) {
  const schema = useMemo(() => fillableSchema(form), [form]);
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const send = usePortalAction<{ _request_id: string; _answers: Record<string, unknown> }>("mportal_form_answer", {
    keys: ["mp-forms"],
    onDone: () => { toast("Sent to " + provider + " — thank you"); onDone(); },
  });
  const back = <button type="button" onClick={onDone} style={{ background: "none", border: 0, padding: 0, fontSize: 13, color: "var(--color-accent-700)", cursor: "pointer", minHeight: 44 }}>← All forms</button>;

  if (!schema) {
    return (
      <div data-screen-label="Form">
        {back}
        <div className="card" style={{ marginTop: 10, padding: 16 }}>
          <div className="card-title">This form can’t be opened</div>
          <div className="card-meta" style={{ marginTop: 4 }}>Please let {provider} know.</div>
        </div>
      </div>
    );
  }
  const submit = () => {
    const v = validateResponse(schema, answers);
    setErrors(v.errors);
    if (!v.ok) { toast.error("Some answers need attention."); return; }
    // usePortalAction words any refusal (portalError covers the answer check's reasons too).
    send.mutate({ _request_id: form.id, _answers: answersForSubmit(schema, answers) });
  };

  return (
    <div data-screen-label="Form">
      {back}
      <div style={{ ...h1, fontSize: 24 }}>{schema.title}</div>
      {schema.description && <div style={sub}>{schema.description}</div>}
      {form.message && (
        <div className="card" style={{ marginTop: 12, padding: 12 }}>
          <div className="card-kicker">From {provider}</div>
          <div style={{ fontSize: 13, lineHeight: 1.5, marginTop: 4, whiteSpace: "pre-wrap" }}>{form.message}</div>
        </div>
      )}
      <MobileFormFields schema={schema} answers={answers} errors={errors} disabled={send.isPending} idPrefix="pf"
        onChange={(k, val) => { setAnswers((a) => ({ ...a, [k]: val })); setErrors((e) => { const n = { ...e }; delete n[k]; return n; }); }} />
      <button type="button" className="btn btn-primary btn-block" disabled={send.isPending} onClick={submit} style={{ minHeight: 52, marginTop: 18 }}>
        {send.isPending ? "Sending…" : "Send answers"}
      </button>
    </div>
  );
}
