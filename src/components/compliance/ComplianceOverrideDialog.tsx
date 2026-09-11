import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { logAuditAction } from "@/lib/audit-log";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";

const OVERRIDE_TYPES = [
  { value: "missing_checkout", label: "Missing Check-Out" },
  { value: "late_documentation", label: "Late Documentation" },
  { value: "duration_variance", label: "Duration Variance" },
  { value: "incomplete_checklist", label: "Incomplete Checklist" },
  { value: "vague_notes", label: "Vague Notes Override" },
  { value: "other", label: "Other" },
];

interface ComplianceOverrideDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shiftId: string;
  shiftLabel?: string;
}

export default function ComplianceOverrideDialog({
  open, onOpenChange, shiftId, shiftLabel,
}: ComplianceOverrideDialogProps) {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [overrideType, setOverrideType] = useState("");
  const [reason, setReason] = useState("");

  const reasonValid = reason.trim().length >= 50;

  const submitOverride = useMutation({
    mutationFn: async () => {
      if (!tenantId || !user?.id) throw new Error("Not authenticated");
      if (!reasonValid) throw new Error("Reason must be at least 50 characters");

      await insertMutation("compliance_overrides", {
        tenant_id: tenantId,
        shift_id: shiftId,
        override_type: overrideType,
        reason: reason.trim(),
        overridden_by: user.id,
        override_used: true,
      });
      // Update shift compliance_status to allow re-processing
      await dbUntyped.from("client_shifts")
        .update({ compliance_status: "completed", updated_at: new Date().toISOString() })
        .eq("id", shiftId);

      logAuditAction(tenantId, user.id, "compliance_override", "client_shift", shiftId, null, {
        override_type: overrideType,
        reason: reason.trim(),
        override_used: true,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client_shifts"] });
      qc.invalidateQueries({ queryKey: ["compliance_overrides"] });
      toast.success("Override recorded and logged");
      setOverrideType("");
      setReason("");
      onOpenChange(false);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-warning-emphasis" />
            Compliance Override
          </DialogTitle>
          <DialogDescription>
            Override a compliance requirement for {shiftLabel || `shift ${shiftId.slice(0, 8)}`}.
            This action is fully audited and cannot be reversed.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <Label>Override Type *</Label>
            <Select value={overrideType} onValueChange={setOverrideType}>
              <SelectTrigger><SelectValue placeholder="Select type…" /></SelectTrigger>
              <SelectContent>
                {OVERRIDE_TYPES.map(t => (
                  <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label>Reason * <span className="text-muted-foreground text-xs">(min 50 characters)</span></Label>
            <Textarea
              value={reason}
              onChange={e => setReason(e.target.value)}
              rows={4}
              placeholder="Provide a detailed justification for this override. This will be recorded in the audit log and visible in compliance reports…"
            />
            <div className="flex justify-between mt-1">
              <span className={`text-xs ${reasonValid ? "text-success" : "text-muted-foreground"}`}>
                {reason.trim().length}/50 characters
              </span>
              {!reasonValid && reason.trim().length > 0 && (
                <Badge variant="outline" className="text-xs text-destructive">Too short</Badge>
              )}
            </div>
          </div>

          <div className="p-3 rounded-md bg-warning/10 border border-warning/20 text-sm">
            <p className="font-medium text-warning-emphasis">⚠️ Audit Warning</p>
            <p className="text-muted-foreground text-xs mt-1">
              This override will be flagged in compliance reports. External auditors will see this record 
              including your identity, timestamp, and reason.
            </p>
          </div>

          <Button
            className="w-full"
            variant="destructive"
            onClick={() => submitOverride.mutate()}
            disabled={!overrideType || !reasonValid || submitOverride.isPending}
          >
            {submitOverride.isPending ? "Recording…" : "Submit Override"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
