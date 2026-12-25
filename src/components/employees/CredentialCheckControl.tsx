// Office staff record that they checked a worker's credential, and how (20261225003300). Participants see "checked"
// only after this. The database refuses the worker, a staff member's own credential and an expired one.
import { useState } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CHECK_METHODS, methodDone, type CheckMethod, type StaffCheckMethod } from "@/lib/credentials";

const when = (ts: string) => new Date(ts).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });

export function CredentialCheckControl({ checkedAt, method, expired, pending, onCheck }: {
  checkedAt: string | null;
  method: string | null;
  expired: boolean;
  pending: boolean;
  onCheck: (method: StaffCheckMethod) => void;
}) {
  const [choice, setChoice] = useState<StaffCheckMethod | "">("");
  if (expired) return <span className="text-[11px] text-muted-foreground">Expired: record the renewed one, then check it</span>;
  if (checkedAt) {
    const how = methodDone(method as CheckMethod | null);
    return <span className="text-[11px] text-muted-foreground">Checked {when(checkedAt)}{how ? `, ${how}` : ""}</span>;
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <select aria-label="How you checked it" value={choice} onChange={(e) => setChoice(e.target.value as StaffCheckMethod | "")}
        className="h-7 rounded-md border border-input bg-background px-1 text-[11px]">
        <option value="">How did you check it?</option>
        {CHECK_METHODS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
      </select>
      <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" disabled={!choice || pending}
        onClick={() => { if (choice) onCheck(choice); }}>
        <Check className="mr-0.5 h-3 w-3" />Mark checked
      </Button>
    </span>
  );
}
