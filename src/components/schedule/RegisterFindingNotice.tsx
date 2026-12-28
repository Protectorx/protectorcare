// The chosen worker's register check findings (Q22): why they are refused, or a warning. Q41: the same notice, with
// the picker's own wording, in the Assign Workers dialog and the early childhood team's add-practitioner picker.
import { AlertTriangle, Ban } from "lucide-react";
import { workerNotice, type RegisterFinding } from "@/lib/register-findings";

export default function RegisterFindingNotice({ findings, past = "rostered", base = "roster" }:
  { findings: RegisterFinding[]; past?: string; base?: string }) {
  const n = workerNotice(findings, past, base);
  if (!n) return null;
  const block = n.kind === "block";
  return (
    <div role={block ? "alert" : "status"}
      className={`flex gap-2 rounded-md border p-2 text-sm ${block ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-warning/40 bg-warning/10 text-warning-emphasis"}`}>
      {block ? <Ban className="h-4 w-4 shrink-0 mt-0.5" /> : <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />}
      <span>{n.text}</span>
    </div>
  );
}
