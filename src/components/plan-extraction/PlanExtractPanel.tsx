// "Upload the NDIS plan → details are extracted and staged for your confirmation" (Desktop design,
// SC and subcontractor Onboard client). Extraction only fills the form below it: the person reviews
// every field and nothing is saved until they press the dialog's own submit button.
import { useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { extractPlanFromFile, type PlanExtractionResult } from "@/lib/plan-extraction";

export function PlanExtractPanel({ id, segmentHint, label, onExtracted, onFile }: {
  id: string;
  segmentHint: "ndis" | "aged_care";
  label: string;
  onExtracted: (r: PlanExtractionResult) => void;
  /** The chosen file, whether or not extraction succeeds (e.g. to attach it to the request). */
  onFile?: (f: File | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [staged, setStaged] = useState<PlanExtractionResult | null>(null);

  const pick = async (file: File | null) => {
    onFile?.(file);
    setError(null); setStaged(null);
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (!lower.endsWith(".pdf") && !lower.endsWith(".docx")) {
      setError(`${file.name} is attached, but only PDF and DOCX plans can be read automatically — enter the details below by hand.`);
      return;
    }
    setBusy(true);
    try {
      const r = await extractPlanFromFile(file, { segmentHint });
      setStaged(r);
      onExtracted(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The plan couldn’t be extracted — enter the details below by hand.");
    } finally {
      setBusy(false);
    }
  };

  const conf = staged?.data.confidence;
  const unsure = staged?.data.low_confidence_fields ?? [];
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/*"
        disabled={busy} onChange={(e) => { void pick(e.target.files?.[0] ?? null); }} />
      {busy && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Extracting participant details, supports and funding…</p>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {staged && (
        <div role="status" className="border-l-2 border-primary bg-primary/5 px-3 py-2 text-xs">
          <div className="flex items-center gap-1.5 font-semibold"><Sparkles className="h-3.5 w-3.5" /> Extracted from {staged.fileName} — review every field below. Nothing is saved until you confirm.</div>
          {conf != null && <div className="mt-0.5 text-muted-foreground">Extraction confidence {Math.round(conf * 100)}%{conf < 0.7 ? " — check carefully" : ""}.</div>}
          {unsure.length > 0 && <div className="mt-0.5 text-muted-foreground">Unsure about: {unsure.join(", ")}.</div>}
          {staged.data.segment_signal && <div className="mt-0.5 text-muted-foreground">Programme evidence: {staged.data.segment_signal}.</div>}
        </div>
      )}
    </div>
  );
}
