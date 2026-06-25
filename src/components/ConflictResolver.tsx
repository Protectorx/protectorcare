import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { AlertTriangle, ArrowLeft, ArrowRight, Flag } from "lucide-react";
import { resolveConflict } from "@/lib/offline/sync-queue";
import { toast } from "sonner";
import type { SyncQueueItem } from "@/lib/offline/db";

interface ConflictResolverProps {
  item: SyncQueueItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onResolved?: () => void;
}

export function ConflictResolver({ item, open, onOpenChange, onResolved }: ConflictResolverProps) {
  const [resolving, setResolving] = useState(false);

  if (!item) return null;

  const handleResolve = async (resolution: "keep_local" | "keep_server" | "escalate") => {
    setResolving(true);
    try {
      await resolveConflict(item.temp_id, resolution);
      const labels = { keep_local: "Keeping your version", keep_server: "Keeping server version", escalate: "Escalated to coordinator" };
      toast.success(labels[resolution]);
      onResolved?.();
      onOpenChange(false);
    } catch (err: any) {
      toast.error(err?.message || "Failed to resolve conflict");
    } finally {
      setResolving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <AlertTriangle className="h-4 w-4 text-destructive" />
            Data Conflict
          </DialogTitle>
          <DialogDescription>
            This record was modified on another device while you were offline. Choose how to resolve.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="rounded-md border p-3 space-y-1.5">
            <div className="flex items-center gap-2">
              <Badge variant="secondary" className="text-[10px]">{item.table.replace(/_/g, " ")}</Badge>
              <span className="text-xs text-muted-foreground">{item.action}</span>
            </div>
            {item.last_error && (
              <p className="text-xs text-destructive">{item.last_error}</p>
            )}
          </div>

          <div className="grid gap-2">
            <Button
              variant="outline"
              className="justify-start gap-2 h-auto py-3"
              onClick={() => handleResolve("keep_local")}
              disabled={resolving}
            >
              <ArrowRight className="h-4 w-4 text-primary" />
              <div className="text-left">
                <p className="text-sm font-medium">Keep my version</p>
                <p className="text-xs text-muted-foreground">Overwrite server with your local changes</p>
              </div>
            </Button>

            <Button
              variant="outline"
              className="justify-start gap-2 h-auto py-3"
              onClick={() => handleResolve("keep_server")}
              disabled={resolving}
            >
              <ArrowLeft className="h-4 w-4 text-blue-500" />
              <div className="text-left">
                <p className="text-sm font-medium">Keep server version</p>
                <p className="text-xs text-muted-foreground">Discard your local changes</p>
              </div>
            </Button>

            <Button
              variant="outline"
              className="justify-start gap-2 h-auto py-3 border-destructive/30"
              onClick={() => handleResolve("escalate")}
              disabled={resolving}
            >
              <Flag className="h-4 w-4 text-destructive" />
              <div className="text-left">
                <p className="text-sm font-medium">Escalate to coordinator</p>
                <p className="text-xs text-muted-foreground">Flag for manual review by a supervisor</p>
              </div>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
