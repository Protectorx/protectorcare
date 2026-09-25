import { useState, useEffect } from "react";
import { AlertTriangle, ShieldAlert, KeyRound, Building2, CheckCircle2, Loader2, Download, Database } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { insertMutation } from "@/lib/migrate-mutation";
import { useNavigate } from "react-router-dom";
import { dbUntyped } from "@/integrations/supabase/db";

export function DeleteOrganisationWizard() {
  const { user, tenant, hasRole } = useAuth();
  const navigate = useNavigate();
  const isAdmin = hasRole("company_admin") || hasRole("platform_admin");
  // 0=idle, 1=password, 2=org-name, 3=export-prompt, 4=final-confirm
  const [step, setStep] = useState(0);
  const [password, setPassword] = useState("");
  const [orgNameInput, setOrgNameInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [showFinalModal, setShowFinalModal] = useState(false);
  const [traceId] = useState(() => crypto.randomUUID());

  // Impact preview: how much data the tenant-cascade DELETE will remove. Shown
  // before the admin confirms so the scale of an irreversible cascade is visible.
  const [impact, setImpact] = useState<{ label: string; count: number }[] | null>(null);
  const [impactLoading, setImpactLoading] = useState(false);

  useEffect(() => {
    if (step !== 2 || !tenant?.id || impact) return;
    let cancelled = false;
    const IMPACT_TABLES: { table: string; label: string }[] = [
      { table: "clients", label: "Clients / participants" },
      { table: "care_plans", label: "Care plans" },
      { table: "client_shifts", label: "Shifts" },
      { table: "incidents", label: "Incidents" },
      { table: "employees", label: "Employees" },
      { table: "invoices", label: "Invoices" },
      { table: "payroll_runs", label: "Payroll runs" },
      { table: "client_documents", label: "Client documents" },
      { table: "document_compliance", label: "Worker compliance documents" },
    ];
    (async () => {
      setImpactLoading(true);
      try {
        const rows = await Promise.all(
          IMPACT_TABLES.map(async ({ table, label }) => {
            const { count } = await dbUntyped
              .from(table)
              .select("id", { count: "exact", head: true })
              .eq("tenant_id", tenant.id);
            return { label, count: count ?? 0 };
          }),
        );
        if (!cancelled) setImpact(rows.filter((r) => r.count > 0));
      } catch {
        if (!cancelled) setImpact([]);
      } finally {
        if (!cancelled) setImpactLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [step, tenant?.id, impact]);

  if (!isAdmin) return null;

  const handlePasswordVerify = async () => {
    if (!user?.email) return;
    setLoading(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: user.email,
        password,
      });
      if (error) {
        toast.error("Password verification failed");
        return;
      }
      setStep(2);
    } catch {
      toast.error("Verification error");
    } finally {
      setLoading(false);
    }
  };

  const handleNameConfirm = () => {
    if (orgNameInput.trim() !== tenant?.name) {
      toast.error("Organisation name does not match");
      return;
    }
    setStep(3);
  };

  const handleExportAndReturn = () => {
    navigate("/data-exchange");
  };

  const handleSkipExport = () => {
    setStep(4);
    setShowFinalModal(true);
  };

  const handleFinalDelete = async () => {
    if (!tenant || !user) return;
    setLoading(true);
    try {
      const gracePeriodEnds = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

      await insertMutation("org_deletion_requests", {
        tenant_id: tenant.id,
        requested_by: user.id,
        password_verified: true,
        name_confirmed: true,
        confirmed: true,
        grace_period_ends: gracePeriodEnds,
        status: "confirmed",
        execution_trace_id: traceId,
      });

      await dbUntyped.from("tenants").update({
        org_status: "pending_deletion",
        deletion_requested_at: new Date().toISOString(),
        deletion_requested_by: user.id,
        retention_expires_at: new Date(Date.now() + 5 * 365.25 * 24 * 60 * 60 * 1000).toISOString(),
      }).eq("id", tenant.id);

      toast.success("Organisation marked for deletion. 30-day grace period has started.");
      setShowFinalModal(false);
      setStep(0);
    } catch (e: any) {
      toast.error(e.message || "Failed to process deletion request");
    } finally {
      setLoading(false);
    }
  };

  const reset = () => {
    setStep(0);
    setPassword("");
    setOrgNameInput("");
    setShowFinalModal(false);
    setImpact(null);
  };

  const impactTotal = (impact ?? []).reduce((s, r) => s + r.count, 0);
  const ImpactSummary = () => (
    <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
      <div className="flex items-center gap-2 font-medium text-destructive mb-1.5">
        <Database className="h-4 w-4" /> Records that will be permanently deleted
      </div>
      {impactLoading ? (
        <p className="text-muted-foreground flex items-center gap-2"><Loader2 className="h-3 w-3 animate-spin" /> Calculating…</p>
      ) : (impact && impact.length > 0) ? (
        <ul className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-muted-foreground">
          {impact.map((r) => (
            <li key={r.label} className="flex justify-between"><span>{r.label}</span><span className="font-mono font-medium text-foreground">{r.count.toLocaleString()}</span></li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">No records found for this organisation.</p>
      )}
      {impactTotal > 0 && !impactLoading && (
        <p className="mt-2 pt-2 border-t border-destructive/20 text-xs text-muted-foreground">
          Plus all related rows across every module — deleted in a single cascade that cannot be undone after the grace period.
        </p>
      )}
    </div>
  );

  return (
    <Card className="border-destructive/30">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-destructive">
          <ShieldAlert className="h-5 w-5" />
          Delete Organisation
        </CardTitle>
        <CardDescription>
          Permanently delete your organisation. This action has a 30-day grace period and data is retained for 5 years.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {step === 0 && (
          <Button variant="destructive" onClick={() => setStep(1)}>
            <AlertTriangle className="h-4 w-4 mr-2" />
            Begin Deletion Process
          </Button>
        )}

        {step === 1 && (
          <div className="space-y-4 max-w-md">
            <div className="flex items-center gap-2 text-sm font-medium">
              <KeyRound className="h-4 w-4" />
              Step 1: Verify Your Password
            </div>
            <div className="space-y-2">
              <Label>Account Password</Label>
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your current password"
                autoFocus
              />
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={reset}>Cancel</Button>
              <Button variant="destructive" onClick={handlePasswordVerify} disabled={loading || password.length < 4}>
                {loading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
                Verify Password
              </Button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4 max-w-md">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Building2 className="h-4 w-4" />
              Step 2: Confirm Organisation Name
            </div>
            <p className="text-sm text-muted-foreground">
              Type <span className="font-bold text-foreground">"{tenant?.name}"</span> exactly to confirm.
            </p>
            <ImpactSummary />
            <div className="space-y-2">
              <Label>Organisation Name</Label>
              <Input
                value={orgNameInput}
                onChange={(e) => setOrgNameInput(e.target.value)}
                placeholder="Type organisation name exactly"
                autoFocus
              />
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={reset}>Cancel</Button>
              <Button variant="destructive" onClick={handleNameConfirm} disabled={orgNameInput.trim() !== tenant?.name}>
                <CheckCircle2 className="h-4 w-4 mr-2" />
                Confirm Name
              </Button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4 max-w-md">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Download className="h-4 w-4" />
              Step 3: Export Your Data
            </div>
            <p className="text-sm text-muted-foreground">
              Would you like to export your data before deletion? Once archived, data is no longer accessible through the normal interface.
            </p>
            <div className="flex gap-2">
              <Button variant="outline" onClick={reset}>Cancel</Button>
              <Button variant="default" onClick={handleExportAndReturn}>
                <Download className="h-4 w-4 mr-2" />
                Export Data
              </Button>
              <Button variant="destructive" onClick={handleSkipExport}>
                Skip and Continue
              </Button>
            </div>
          </div>
        )}

        {/* Final Confirmation Modal */}
        <Dialog open={showFinalModal} onOpenChange={(open) => { if (!open) reset(); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-destructive">
                <AlertTriangle className="h-5 w-5" />
                Final Confirmation — Irreversible Action
              </DialogTitle>
              <DialogDescription className="space-y-2 pt-2">
                <p>You are about to delete <strong>{tenant?.name}</strong>.</p>
                <ul className="list-disc pl-5 space-y-1 text-sm">
                  <li>A <strong>30-day grace period</strong> will begin immediately</li>
                  <li>After the grace period, the organisation will be <strong>archived</strong></li>
                  <li>Archived data is retained for <strong>5 years</strong> (non-negotiable)</li>
                  <li>During the grace period, you can cancel and restore</li>
                  <li>After archival, only admin reactivation can restore data</li>
                </ul>
                <p className="font-semibold text-destructive pt-2">
                  This action cannot be undone after the grace period expires.
                </p>
              </DialogDescription>
            </DialogHeader>
            <ImpactSummary />
            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={reset}>Cancel — Keep Organisation</Button>
              <Button variant="destructive" onClick={handleFinalDelete} disabled={loading}>
                {loading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <AlertTriangle className="h-4 w-4 mr-2" />}
                Delete Organisation
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
