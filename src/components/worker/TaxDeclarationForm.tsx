// Tax file number declaration — the questions from the ATO's TFN declaration that decide how pay is
// withheld. One form for the phone, the web worker portal and a manager recording a paper form.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  emptyTaxForm, RESIDENCY_LABEL, TFN_STATUS_LABEL, taxFormProblems,
  type Residency, type TaxForm, type TfnStatus,
} from "@/lib/worker-readiness";

function Choice<T extends string | boolean>({ name, value, options, onChange }: { name: string; value: T | null; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={name} className="flex flex-col gap-1.5">
      {options.map(([v, label]) => (
        <button key={String(v)} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={cn("min-h-11 border-2 px-3 py-2 text-left text-sm font-medium transition-colors",
            value === v ? "border-foreground bg-foreground text-background" : "border-border bg-background hover:bg-muted")}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function TaxDeclarationForm({ defaultName, pending, onSubmit, staff }: {
  defaultName?: string | null; pending?: boolean; onSubmit: (f: TaxForm) => void;
  /** A manager keying in the worker's signed paper form. */
  staff?: boolean;
}) {
  const [f, setF] = useState<TaxForm>(() => emptyTaxForm(defaultName ?? ""));
  const [touched, setTouched] = useState(false);
  const problems = taxFormProblems(f);
  const set = (p: Partial<TaxForm>) => setF((x) => ({ ...x, ...p }));

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); setTouched(true); if (!problems.length) onSubmit(f); }}>
      <div className="space-y-1.5">
        <Label>Tax file number</Label>
        <Choice name="Tax file number" value={f.status} onChange={(v: TfnStatus) => set({ status: v, tfn: v === "provided" ? f.tfn : "" })}
          options={(Object.keys(TFN_STATUS_LABEL) as TfnStatus[]).map((k) => [k, TFN_STATUS_LABEL[k]])} />
        {f.status === "provided" && (
          <Input aria-label="Tax file number digits" inputMode="numeric" autoComplete="off" placeholder="123 456 789" value={f.tfn}
            onChange={(e) => set({ tfn: e.target.value.replace(/[^\d\s-]/g, "").slice(0, 11) })} className="mt-2 tracking-widest" />
        )}
        {(f.status === "applied" || f.status === "not_provided") && (
          <p className="text-xs text-muted-foreground">
            {f.status === "applied" ? "You have 28 days to give us the number. After that, and whenever no TFN is quoted, the law requires tax at the top rate (47%)."
              : "Without a TFN the law requires tax at the top rate (47% for residents)."}
          </p>
        )}
      </div>
      <div className="space-y-1.5">
        <Label>Residency for tax purposes</Label>
        <Choice name="Residency" value={f.residency} onChange={(v: Residency) => set({ residency: v, threshold: v === "resident" ? f.threshold : false })}
          options={(Object.keys(RESIDENCY_LABEL) as Residency[]).map((k) => [k, RESIDENCY_LABEL[k]])} />
      </div>
      {f.residency === "resident" && (
        <div className="space-y-1.5">
          <Label>Claim the tax-free threshold from this employer?</Label>
          <p className="text-xs text-muted-foreground">Claim it from one employer only — usually the one that pays you most.</p>
          <Choice name="Tax-free threshold" value={f.threshold} onChange={(v: boolean) => set({ threshold: v })} options={[[true, "Yes, claim it here"], [false, "No — I claim it elsewhere"]]} />
        </div>
      )}
      <div className="space-y-1.5">
        <Label>Do you have a HELP, VSL, SFSS, SSL or TSL study loan?</Label>
        <Choice name="Study loan" value={f.studyLoan} onChange={(v: boolean) => set({ studyLoan: v })} options={[[true, "Yes"], [false, "No"]]} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="tfn-sign">{staff ? "Name as signed on the paper form" : "Sign with your full name"}</Label>
        <Input id="tfn-sign" autoComplete="name" value={f.signedName} onChange={(e) => set({ signedName: e.target.value })} />
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 h-4 w-4" checked={f.agree} onChange={(e) => set({ agree: e.target.checked })} />
        <span>{staff ? "I’ve checked this matches the worker’s signed TFN declaration." : "I declare the information I’ve given is true and correct."}</span>
      </label>
      {touched && problems.length > 0 && <ul role="alert" className="list-disc pl-5 text-xs text-destructive">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      <Button type="submit" className="w-full" disabled={pending}>{pending ? "Saving…" : staff ? "Record declaration" : "Save tax declaration"}</Button>
      <p className="text-[11px] text-muted-foreground">Your tax file number is stored encrypted and shown only as the last 3 digits. It’s used only to work out the tax taken from your pay.</p>
    </form>
  );
}
