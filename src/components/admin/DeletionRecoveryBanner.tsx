import { useState } from "react";
import { AlertTriangle, RotateCcw, Loader2, ExternalLink } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Link } from "react-router-dom";
import { dbUntyped } from "@/integrations/supabase/db";

export function DeletionRecoveryBanner() {
  const { tenant, hasRole } = useAuth();
  const [restoring, setRestoring] = useState(false);

  const isAdmin = hasRole("company_admin") || hasRole("platform_admin");
  const isPendingDeletion = (tenant as any)?.org_status === "pending_deletion";

  if (!isAdmin || !isPendingDeletion || !tenant) return null;

  const deletionRequestedAt = (tenant as any)?.deletion_requested_at;
  const daysRemaining = deletionRequestedAt
    ? Math.max(0, 30 - Math.floor((Date.now() - new Date(deletionRequestedAt).getTime()) / (1000 * 60 * 60 * 24)))
    : 30;

  const handleRestore = async () => {
    setRestoring(true);
    try {
      const { error } = await dbUntyped
        .from("tenants")
        .update({
          org_status: "active",
          deletion_requested_at: null,
          deletion_requested_by: null,
        })
        .eq("id", tenant.id);

      if (error) throw error;

      toast.success("Organisation restored successfully. Reload to see changes.");
      setTimeout(() => window.location.reload(), 1500);
    } catch (e: any) {
      toast.error(e.message || "Failed to restore organisation");
    } finally {
      setRestoring(false);
    }
  };

  return (
    <Alert variant="destructive" className="rounded-none border-x-0 border-t-0 bg-destructive/10">
      <AlertTriangle className="h-4 w-4" />
      <AlertDescription className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <span className="text-sm">
          Your account is scheduled for deletion. You have{" "}
          <strong>{daysRemaining} day{daysRemaining !== 1 ? "s" : ""}</strong> to restore it before it is archived.
        </span>
        <div className="flex items-center gap-2 shrink-0">
          <Link to="/settings?tab=danger">
            <Button variant="ghost" size="sm" className="text-xs h-7">
              View Details <ExternalLink className="h-3 w-3 ml-1" />
            </Button>
          </Link>
          <Button variant="destructive" size="sm" className="h-7 text-xs" onClick={handleRestore} disabled={restoring}>
            {restoring ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <RotateCcw className="h-3 w-3 mr-1" />}
            Restore Account
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}
