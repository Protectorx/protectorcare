// PRODA1: Settings, Company. A company admin turns "Send claims to NDIA from the app" on or off for the organisation.
import { useState } from "react";
import { AlertCircle, Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useCanClaimDirectly } from "@/components/registration/ClaimingGate";
import { DIRECT_LODGEMENT_NOT_AVAILABLE, NDIA_CLAIMING_LABEL, ndiaClaimingOn, ndiaClaimingSaveError } from "@/lib/ndia-claiming";

export function NdiaClaimingCard() {
  const { tenant, hasRole, retryUserData } = useAuth();
  const canChange = hasRole("company_admin");
  const on = ndiaClaimingOn(tenant);
  const { canClaim, isLoading: registrationLoading, ctx: registration } = useCanClaimDirectly("ndis");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (next: boolean) => {
    setBusy(true);
    setError(null);
    const { error: e } = await dbRpc("set_tenant_ndia_claiming", { _enabled: next });
    setBusy(false);
    if (e) {
      setError(ndiaClaimingSaveError(e.message));
      return;
    }
    toast.success(next ? "Sending claims to the NDIA from the app is on. Direct lodgement isn't available yet." : "Sending claims to the NDIA from the app is off.");
    retryUserData();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2"><Send className="h-4 w-4" /> Claims to the NDIA</CardTitle>
        <CardDescription>
          Off by default. When it's on, the app may send your organisation's NDIS claims to the NDIA through its PRODA
          device, once direct lodgement is available; your company admins and managers (and platform admins) would send them. Only a company
          admin can turn it on or off, and every change is recorded in the audit log.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="ndia-claiming-enabled">{NDIA_CLAIMING_LABEL}</Label>
          <div className="flex items-center gap-2">
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            <Switch id="ndia-claiming-enabled" checked={on} disabled={!canChange || busy} onCheckedChange={(v) => void change(v)} />
          </div>
        </div>
        <p className="text-sm">{on ? "On: the app may send your claims to the NDIA once direct lodgement is available." : "Off: no claim is sent to the NDIA from the app."}</p>
        {!canChange && <p className="text-xs text-muted-foreground">Only a company admin can change this.</p>}
        {/* only when the registration was read (a failed read is not "not verified") */}
        {!registrationLoading && registration && !canClaim && (
          <p className="text-xs text-muted-foreground">
            Your organisation isn't verified as registered for the NDIS, so its claims go through its umbrella provider and
            can't be sent from here, even with this on.
          </p>
        )}
        <p className="text-xs text-muted-foreground">{DIRECT_LODGEMENT_NOT_AVAILABLE}</p>
        {error && (
          <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
