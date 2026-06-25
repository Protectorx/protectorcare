import { useState } from "react";
import { AlertCircle, Lock, ShieldOff } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";

export interface BlockReason {
  qualification_type: string;
  reason: "missing" | "expired";
  expiry_date?: string;
}

const QUAL_LABELS: Record<string, string> = {
  wwcc: "Working with Children Check",
  first_aid: "First Aid",
  cpr: "CPR",
  anaphylaxis: "Anaphylaxis training",
  asthma: "Asthma training",
};

interface Props {
  reasons: BlockReason[];
  canOverride: boolean;
  onOverride: (justification: string) => Promise<void> | void;
  isOverriding?: boolean;
  /** Optional helper note (e.g. for templated rostering) shown above the dialog body. */
  contextNote?: string;
}

export function RosteringBlockAlert({
  reasons,
  canOverride,
  onOverride,
  isOverriding,
  contextNote,
}: Props) {
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [justification, setJustification] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submitOverride = async () => {
    if (justification.trim().length < 20) {
      setError("Justification must be at least 20 characters.");
      return;
    }
    setError(null);
    await onOverride(justification.trim());
    setOverrideOpen(false);
    setJustification("");
  };

  return (
    <>
      <Alert variant="destructive" className="mt-3">
        <AlertCircle className="h-4 w-4" />
        <AlertTitle>Cannot roster — regulatory requirements not met</AlertTitle>
        <AlertDescription>
          <ul className="mt-2 space-y-1 text-sm">
            {reasons.map((r, i) => (
              <li key={i} className="flex items-start gap-2">
                <Lock className="h-3 w-3 mt-1 shrink-0" />
                <span>
                  <strong>{QUAL_LABELS[r.qualification_type] ?? r.qualification_type}</strong>
                  {r.reason === "missing"
                    ? " is missing."
                    : ` expired on ${r.expiry_date}.`}
                </span>
              </li>
            ))}
          </ul>
          {contextNote && (
            <p className="mt-2 text-xs italic text-muted-foreground">{contextNote}</p>
          )}
          {canOverride && (
            <button
              type="button"
              onClick={() => setOverrideOpen(true)}
              className="mt-3 text-xs italic text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              Override regulatory block (admin only)
            </button>
          )}
        </AlertDescription>
      </Alert>

      <Dialog open={overrideOpen} onOpenChange={setOverrideOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldOff className="h-5 w-5 text-destructive" />
              Override regulatory block
            </DialogTitle>
            <DialogDescription>
              You are about to roster an educator with missing or expired qualifications.
              This action will be permanently logged and may be reviewed by regulators.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label htmlFor="override-just">Justification (required, min 20 chars)</Label>
              <Textarea
                id="override-just"
                rows={4}
                value={justification}
                onChange={(e) => setJustification(e.target.value)}
                placeholder="e.g. Educator's WWCC renewal application is in progress, copy of receipt sighted and saved to file 12 Feb 2026..."
              />
              <p className="mt-1 text-xs text-muted-foreground">
                {justification.length} / 20 minimum characters
              </p>
              {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOverrideOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={submitOverride}
              disabled={isOverriding || justification.trim().length < 20}
            >
              {isOverriding ? "Recording..." : "Confirm override"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
