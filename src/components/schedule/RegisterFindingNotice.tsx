// The chosen worker's register check findings, in the add-shift dialog (Q22): why they are refused, or a warning.
import { AlertTriangle, Ban } from "lucide-react";
import { rosterNotice, type RegisterFinding } from "@/lib/register-findings";

export default function RegisterFindingNotice({ findings }: { findings: RegisterFinding[] }) {
  const n = rosterNotice(findings);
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
