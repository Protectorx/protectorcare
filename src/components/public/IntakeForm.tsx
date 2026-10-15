import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CheckCircle2, AlertCircle } from "lucide-react";
import { submitForm, submitErrorMessage } from "@/lib/submitForm";
import { checkAttachment } from "@/lib/public-sales";

export type FieldType = "text" | "email" | "tel" | "number" | "date" | "textarea" | "select" | "checkbox" | "file";

export interface FormField {
  name: string;
  label: string;
  type?: FieldType;
  required?: boolean;
  placeholder?: string;
  autoComplete?: string;
  help?: string;
  options?: { value: string; label: string }[];
  defaultValue?: string;  // pre-fills the field (used with `hidden` to fix a value, e.g. feedback_type)
  hidden?: boolean;       // value is submitted but the field isn't rendered
  accept?: string;        // file fields: the input's accept list
}

export interface FormConfig {
  type: string; // form_type enum value
  fields: FormField[];
  submitLabel: string;
  successTitle?: string;
  successMessage: string;
  note?: string;
  /** Shown instead of successMessage when the details were saved but the attached file wasn't. */
  attachmentFailedMessage?: string;
}


const inputCls =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";

export function IntakeForm({ config }: { config: FormConfig }) {
  const [values, setValues] = useState<Record<string, string>>(
    () => Object.fromEntries(config.fields.filter((f) => f.defaultValue != null).map((f) => [f.name, f.defaultValue as string])),
  );
  const [hp, setHp] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [errorCode, setErrorCode] = useState<string | undefined>();
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [attachmentFailed, setAttachmentFailed] = useState(false);
  const fileField = config.fields.find((f) => f.type === "file" && !f.hidden);
  const idempotencyKey = useMemo(
    () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${config.type}-${Date.now()}`),
    [config.type],
  );

  const set = (name: string, v: string) => setValues((prev) => ({ ...prev, [name]: v }));

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state === "sending") return;
    if (fileField?.required && !file) { setFileError("Attach the document."); return; }
    if (fileError) return;
    setState("sending");
    setErrorCode(undefined);
    const res = await submitForm(config.type, values, { hp, idempotencyKey, file });
    if (res.ok) {
      setAttachmentFailed(!!file && res.attachment === "failed");
      setState("sent");
    } else {
      setErrorCode(res.error);
      setState("error");
    }
  };

  if (state === "sent") {
    return (
      <div className="rounded-lg border border-border bg-success/5 p-6" role="status" aria-live="polite">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-success" aria-hidden="true" />
          <div>
            <h2 className="text-lg font-semibold">{config.successTitle ?? "Thank you — we've received it"}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{config.successMessage}</p>
            {attachmentFailed && (
              <p role="alert" className="mt-3 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{config.attachmentFailedMessage ?? "Your details were received, but the attached file didn't upload. Please email it to hello@prtcas.com.au quoting your details."}</span>
              </p>
            )}
            <div className="mt-4 flex flex-wrap gap-3">
              <Button asChild variant="outline" size="sm"><Link to="/">Back to home</Link></Button>
              <Button asChild variant="ghost" size="sm"><Link to="/contact">Contact us</Link></Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="rounded-lg border border-border bg-card p-6" noValidate>
      {/* Honeypot — hidden from users and assistive tech; bots fill it and get dropped. */}
      <div aria-hidden="true" className="hidden">
        <label>Company website<input tabIndex={-1} autoComplete="off" value={hp} onChange={(e) => setHp(e.target.value)} /></label>
      </div>

      <div className="space-y-4">
        {config.fields.map((f) => {
          const id = `f-${f.name}`;
          const type = f.type ?? "text";
          if (f.hidden) return null;
          if (type === "file") {
            return (
              <div key={f.name} className="space-y-1.5">
                <Label htmlFor={id}>
                  {f.label}{f.required && <span className="ml-0.5 text-destructive" aria-hidden="true">*</span>}
                </Label>
                <Input id={id} type="file" required={f.required} accept={f.accept}
                  onChange={(e) => { const picked = e.target.files?.[0] ?? null; const err = checkAttachment(picked); setFileError(err); setFile(err ? null : picked); }} />
                {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
                {fileError && <p role="alert" className="text-xs text-destructive">{fileError}</p>}
              </div>
            );
          }
          if (type === "checkbox") {
            return (
              <div key={f.name} className="flex items-start gap-2">
                <input
                  id={id}
                  type="checkbox"
                  required={f.required}
                  className="mt-1 h-4 w-4 rounded border-input text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  checked={/^(true|on|yes|1)$/i.test(values[f.name] || "")}
                  onChange={(e) => set(f.name, e.target.checked ? "true" : "")}
                />
                <Label htmlFor={id} className="text-sm font-normal leading-snug">{f.label}</Label>
              </div>
            );
          }
          return (
            <div key={f.name} className="space-y-1.5">
              <Label htmlFor={id}>
                {f.label}{f.required && <span className="ml-0.5 text-destructive" aria-hidden="true">*</span>}
              </Label>
              {type === "textarea" ? (
                <Textarea id={id} required={f.required} rows={5} placeholder={f.placeholder}
                  value={values[f.name] || ""} onChange={(e) => set(f.name, e.target.value)} />
              ) : type === "select" ? (
                <select id={id} required={f.required} className={inputCls}
                  value={values[f.name] || ""} onChange={(e) => set(f.name, e.target.value)}>
                  <option value="" disabled>{f.placeholder ?? "Select…"}</option>
                  {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : (
                <Input id={id} type={type} required={f.required} placeholder={f.placeholder}
                  autoComplete={f.autoComplete}
                  value={values[f.name] || ""} onChange={(e) => set(f.name, e.target.value)} />
              )}
              {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
            </div>
          );
        })}

        {config.note && <p className="text-xs text-muted-foreground">{config.note}</p>}

        {state === "error" && (
          <p role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{submitErrorMessage(errorCode)}</span>
          </p>
        )}

        <Button type="submit" className="w-full" disabled={state === "sending"}>
          {state === "sending" ? "Sending…" : config.submitLabel}
        </Button>
      </div>
    </form>
  );
}
