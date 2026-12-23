// The fields of a published form, for staff to fill in on the web (Client Management > Forms). The
// same rules apply when the answers are saved: validateResponse here, _form_answers_check in the
// database. The phone screens draw the same fields with their own styles (mobile/FormFields.tsx).
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TEXT_LIMITS, answerText, ratingSteps, type FormField, type FormSchema } from "@/lib/form-schema";

export type Answers = Record<string, unknown>;

interface Props {
  schema: FormSchema;
  answers: Answers;
  onChange: (key: string, value: unknown) => void;
  errors?: Record<string, string>;
  disabled?: boolean;
  /** Prefix for element ids, so two forms on one page do not share ids. */
  idPrefix?: string;
}

export function FormFill({ schema, answers, onChange, errors = {}, disabled, idPrefix = "ff" }: Props) {
  return (
    <div className="space-y-4">
      {schema.fields.map((f) => {
        const id = `${idPrefix}-${f.key}`;
        const err = errors[f.key];
        return (
          <div key={f.key} className="space-y-1.5" role="group" aria-labelledby={`${id}-label`}>
            <Label id={`${id}-label`} htmlFor={id} className="text-sm">
              {f.label}{f.required && <span className="text-destructive" aria-hidden> *</span>}
              {f.required && <span className="sr-only"> (required)</span>}
            </Label>
            {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
            <FieldInput id={id} field={f} value={answers[f.key]} disabled={disabled} invalid={!!err}
              onChange={(v) => onChange(f.key, v)} />
            {err && <p id={`${id}-error`} className="text-xs text-destructive" role="alert">{err}</p>}
          </div>
        );
      })}
    </div>
  );
}

function FieldInput({ id, field: f, value, onChange, disabled, invalid }: {
  id: string; field: FormField; value: unknown; onChange: (v: unknown) => void; disabled?: boolean; invalid: boolean;
}) {
  const a11y = { "aria-invalid": invalid || undefined, "aria-describedby": invalid ? `${id}-error` : undefined };
  const text = typeof value === "string" ? value : value == null ? "" : String(value);
  switch (f.type) {
    case "long_text":
      return <Textarea id={id} rows={4} maxLength={TEXT_LIMITS.long_text} value={text} disabled={disabled}
        onChange={(e) => onChange(e.target.value)} {...a11y} />;
    case "number":
      return <Input id={id} type="number" inputMode="decimal" className="max-w-[12rem]" value={text} disabled={disabled}
        min={f.min} max={f.max} onChange={(e) => onChange(e.target.value)} {...a11y} />;
    case "date":
      return <Input id={id} type="date" className="max-w-[12rem]" value={text} disabled={disabled}
        onChange={(e) => onChange(e.target.value)} {...a11y} />;
    case "email":
      return <Input id={id} type="email" maxLength={TEXT_LIMITS.email} value={text} disabled={disabled}
        onChange={(e) => onChange(e.target.value)} {...a11y} />;
    case "phone":
      return <Input id={id} type="tel" maxLength={TEXT_LIMITS.phone} className="max-w-[16rem]" value={text} disabled={disabled}
        onChange={(e) => onChange(e.target.value)} {...a11y} />;
    case "yes_no":
      return (
        <div id={id} className="flex gap-2" role="radiogroup" {...a11y}>
          {[true, false].map((b) => (
            <Button key={String(b)} type="button" size="sm" variant={value === b ? "default" : "outline"} disabled={disabled}
              role="radio" aria-checked={value === b} onClick={() => onChange(value === b ? null : b)}>
              {b ? "Yes" : "No"}
            </Button>
          ))}
        </div>
      );
    case "rating":
      return (
        <div id={id} className="flex flex-wrap gap-1.5" role="radiogroup" {...a11y}>
          {ratingSteps(f).map((n) => (
            <Button key={n} type="button" size="sm" className="w-10" variant={Number(value) === n ? "default" : "outline"}
              disabled={disabled} role="radio" aria-checked={Number(value) === n} aria-label={`${n}`}
              onClick={() => onChange(Number(value) === n ? null : n)}>
              {n}
            </Button>
          ))}
        </div>
      );
    case "single_choice":
      if ((f.options?.length ?? 0) > 6) {
        return (
          <Select value={text || undefined} onValueChange={onChange} disabled={disabled}>
            <SelectTrigger id={id} className="max-w-sm" {...a11y}><SelectValue placeholder="Choose one" /></SelectTrigger>
            <SelectContent>{f.options!.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
          </Select>
        );
      }
      return (
        <div id={id} className="flex flex-wrap gap-1.5" role="radiogroup" {...a11y}>
          {(f.options ?? []).map((o) => (
            <Button key={o} type="button" size="sm" variant={value === o ? "default" : "outline"} disabled={disabled}
              role="radio" aria-checked={value === o} onClick={() => onChange(value === o ? null : o)}>
              {o}
            </Button>
          ))}
        </div>
      );
    case "multi_choice": {
      const picked = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div id={id} className="space-y-1.5" {...a11y}>
          {(f.options ?? []).map((o, i) => (
            <label key={o} htmlFor={`${id}-${i}`} className="flex items-center gap-2 text-sm">
              <Checkbox id={`${id}-${i}`} checked={picked.includes(o)} disabled={disabled}
                onCheckedChange={(c) => onChange(c ? [...picked, o] : picked.filter((x) => x !== o))} />
              {o}
            </label>
          ))}
        </div>
      );
    }
    default:
      return <Input id={id} maxLength={TEXT_LIMITS.short_text} value={text} disabled={disabled}
        onChange={(e) => onChange(e.target.value)} {...a11y} />;
  }
}

/** A saved response, question by question. */
export function FormAnswersView({ schema, answers }: { schema: FormSchema; answers: Answers }) {
  return (
    <dl className="divide-y rounded border">
      {schema.fields.map((f) => (
        <div key={f.key} className="grid grid-cols-1 sm:grid-cols-[minmax(10rem,1fr)_2fr] gap-1 p-2.5 text-sm">
          <dt className="text-muted-foreground">{f.label}</dt>
          <dd className="whitespace-pre-wrap break-words">{answerText(f, answers[f.key])}</dd>
        </div>
      ))}
    </dl>
  );
}
