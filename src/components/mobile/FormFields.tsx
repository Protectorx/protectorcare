// The fields of a published form on the phone (worker app and participant / family portal), drawn
// with the Worker design's field styles. Same rules as the web (validateResponse) and the database.
import { TEXT_LIMITS, answerText, ratingSteps, type FormField, type FormSchema } from "@/lib/form-schema";
import { segStyle } from "@/pages/mobile/portal/ui";

type Answers = Record<string, unknown>;

const errStyle: React.CSSProperties = { fontSize: 12, color: "var(--color-accent-700)", marginTop: 4 };
const helpStyle: React.CSSProperties = { fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2, lineHeight: 1.45 };
const rowStyle: React.CSSProperties = { display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 };

export function MobileFormFields({ schema, answers, onChange, errors = {}, disabled, idPrefix = "mf" }: {
  schema: FormSchema; answers: Answers; onChange: (key: string, value: unknown) => void;
  errors?: Record<string, string>; disabled?: boolean; idPrefix?: string;
}) {
  return (
    <div>
      {schema.fields.map((f) => {
        const id = `${idPrefix}-${f.key}`;
        const err = errors[f.key];
        return (
          <div key={f.key} className="field" style={{ marginTop: 14 }} role="group" aria-labelledby={`${id}-label`}>
            <label id={`${id}-label`} htmlFor={id}>
              {f.label}{f.required ? " *" : ""}
              {f.required && <span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}> (required)</span>}
            </label>
            {f.help && <div style={helpStyle}>{f.help}</div>}
            <Input id={id} field={f} value={answers[f.key]} disabled={disabled} invalid={!!err} onChange={(v) => onChange(f.key, v)} />
            {err && <div id={`${id}-error`} role="alert" style={errStyle}>{err}</div>}
          </div>
        );
      })}
    </div>
  );
}

function Input({ id, field: f, value, onChange, disabled, invalid }: {
  id: string; field: FormField; value: unknown; onChange: (v: unknown) => void; disabled?: boolean; invalid: boolean;
}) {
  const a11y = { "aria-invalid": invalid || undefined, "aria-describedby": invalid ? `${id}-error` : undefined };
  const text = typeof value === "string" ? value : value == null ? "" : String(value);
  const choice = (label: string, on: boolean, pick: () => void, aria?: string) => (
    <button key={label} type="button" role="radio" aria-checked={on} aria-label={aria} disabled={disabled}
      onClick={pick} style={{ ...segStyle(on), minHeight: 44, minWidth: 44 }}>{label}</button>
  );
  switch (f.type) {
    case "long_text":
      return <textarea id={id} className="input" rows={4} maxLength={TEXT_LIMITS.long_text} value={text} disabled={disabled}
        onChange={(e) => onChange(e.target.value)} {...a11y} />;
    case "number":
      return <input id={id} className="input" type="number" inputMode="decimal" value={text} min={f.min} max={f.max}
        disabled={disabled} onChange={(e) => onChange(e.target.value)} {...a11y} />;
    case "date":
      return <input id={id} className="input" type="date" value={text} disabled={disabled} onChange={(e) => onChange(e.target.value)} {...a11y} />;
    case "email":
      return <input id={id} className="input" type="email" inputMode="email" maxLength={TEXT_LIMITS.email} value={text}
        disabled={disabled} onChange={(e) => onChange(e.target.value)} {...a11y} />;
    case "phone":
      return <input id={id} className="input" type="tel" inputMode="tel" maxLength={TEXT_LIMITS.phone} value={text}
        disabled={disabled} onChange={(e) => onChange(e.target.value)} {...a11y} />;
    case "yes_no":
      return (
        <div id={id} role="radiogroup" style={rowStyle} {...a11y}>
          {choice("Yes", value === true, () => onChange(value === true ? null : true))}
          {choice("No", value === false, () => onChange(value === false ? null : false))}
        </div>
      );
    case "rating":
      return (
        <div id={id} role="radiogroup" style={rowStyle} {...a11y}>
          {ratingSteps(f).map((n) => choice(String(n), Number(value) === n, () => onChange(Number(value) === n ? null : n), `${n}`))}
        </div>
      );
    case "single_choice":
      return (
        <div id={id} role="radiogroup" style={rowStyle} {...a11y}>
          {(f.options ?? []).map((o) => choice(o, value === o, () => onChange(value === o ? null : o)))}
        </div>
      );
    case "multi_choice": {
      const picked = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div id={id} style={{ marginTop: 4 }} {...a11y}>
          {(f.options ?? []).map((o, i) => (
            <label key={o} htmlFor={`${id}-${i}`} style={{ display: "flex", gap: 10, alignItems: "center", minHeight: 44, fontSize: 14 }}>
              <input id={`${id}-${i}`} type="checkbox" checked={picked.includes(o)} disabled={disabled} style={{ width: 20, height: 20 }}
                onChange={(e) => onChange(e.target.checked ? [...picked, o] : picked.filter((x) => x !== o))} />
              {o}
            </label>
          ))}
        </div>
      );
    }
    default:
      return <input id={id} className="input" maxLength={TEXT_LIMITS.short_text} value={text} disabled={disabled}
        onChange={(e) => onChange(e.target.value)} {...a11y} />;
  }
}

/** Answers already sent, question by question. */
export function MobileAnswers({ schema, answers }: { schema: FormSchema; answers: Answers }) {
  return (
    <div style={{ marginTop: 8 }}>
      {schema.fields.map((f) => (
        <div key={f.key} style={{ padding: "8px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
          <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>{f.label}</div>
          <div style={{ fontSize: 14, marginTop: 2, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{answerText(f, answers[f.key])}</div>
        </div>
      ))}
    </div>
  );
}
