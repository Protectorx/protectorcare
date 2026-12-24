import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { ClientAlertList, useClientAlerts } from "@/components/clients/ClientAlertsPanel";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Shield, AlertTriangle, CheckCircle2, FileText, User, Clock, MapPin } from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";
import { segmentOf, shiftBillingCode, terminologyFor } from "@/lib/segment-config";
import { toast } from "sonner";

interface PreShiftComplianceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shift: any;
  clientId: string;
  onConfirm: () => void;
}

export default function PreShiftComplianceDialog({
  open, onOpenChange, shift, clientId, onConfirm,
}: PreShiftComplianceDialogProps) {
  const { tenantId, user } = useAuth();

  const [workerVerified, setWorkerVerified] = useState(false);
  const [clientVerified, setClientVerified] = useState(false);
  const [carePlanReviewed, setCarePlanReviewed] = useState(false);
  const [risksChecked, setRisksChecked] = useState(false);
  const [shiftConfirmed, setShiftConfirmed] = useState(false);

  // Fetch active care plan for this client
  const { data: carePlan } = useQuery({
    queryKey: ["client_care_plan", clientId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("care_plans")
        .select("*, care_plan_goals(*)")
        .eq("client_id", clientId)
        .eq("status", "active")
        .order("plan_start_date", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: !!clientId && open,
  });

  // Fetch recent incidents for alerts
  const { data: recentIncidents = [] } = useQuery({
    queryKey: ["client_recent_incidents", clientId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("incidents")
        .select("id, incident_type, description, severity, reported_at")
        .eq("client_id", clientId)
        .order("reported_at", { ascending: false })
        .limit(5);
      if (error) throw error;
      return data || [];
    },
    enabled: !!clientId && open,
  });

  // Fetch recent eMAR alerts
  const { data: emarAlerts = [] } = useQuery({
    queryKey: ["client_emar_alerts", clientId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("emar_records")
        .select("id, status, scheduled_time, medications(medication_name)")
        .eq("client_id", clientId)
        .in("status", ["missed", "refused"])
        .order("scheduled_time", { ascending: false })
        .limit(5);
      if (error) throw error;
      return data || [];
    },
    enabled: !!clientId && open,
  });

  // The client's alerts as this worker is shown them (client_alert_summary): allergies, staff alerts, restrictive
  // practices, conditions, needs, contact preference.
  const clientAlerts = useClientAlerts(open ? clientId : null, shift?.shift_date ?? null);
  const alertItems = clientAlerts.data?.alerts ?? [];

  const allChecked = workerVerified && clientVerified && carePlanReviewed && risksChecked && shiftConfirmed;

  const handleProceed = async () => {
    // Record pre-shift timestamp on the shift. If this write fails, do NOT
    // proceed past the compliance gate — surface the error and stop.
    if (shift?.id) {
      try {
        await updateMutation("client_shifts", shift.id, {
          pre_shift_completed_at: new Date().toISOString(),
        } as any);
      } catch (err: any) {
        toast.error(err?.message || "Failed to record pre-shift check");
        return;
      }
    }
    onConfirm();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-primary" />
            Pre-Shift Compliance Check
          </DialogTitle>
          <DialogDescription>
            Complete all verification steps before checking in.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Shift Details */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-xs text-muted-foreground">Shift Details</CardTitle>
            </CardHeader>
            <CardContent className="text-sm space-y-1">
              <p className="flex items-center gap-2"><User className="h-3.5 w-3.5" /> <strong>Client:</strong> {shift?.clients?.name || "Unknown"}</p>
              <p className="flex items-center gap-2"><Clock className="h-3.5 w-3.5" /> <strong>Time:</strong> {shift?.start_time} – {shift?.end_time}</p>
              <p className="flex items-center gap-2"><MapPin className="h-3.5 w-3.5" /> <strong>Date:</strong> {shift?.shift_date}</p>
              {shiftBillingCode(shift ?? {}) && (
                <p className="flex items-center gap-2"><FileText className="h-3.5 w-3.5" /> <strong>{terminologyFor(segmentOf(shift ?? null)).billingItemTitle}:</strong> {shiftBillingCode(shift ?? {})}</p>
              )}
            </CardContent>
          </Card>

          {/* Care Plan Summary */}
          {carePlan && (
            <Card className="border-primary/20">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs flex items-center gap-2"><FileText className="h-3.5 w-3.5 text-primary" /> Active Care Plan</CardTitle>
              </CardHeader>
              <CardContent className="text-xs space-y-1">
                <p><strong>Type:</strong> {carePlan.plan_type} | <strong>Segment:</strong> {carePlan.segment}</p>
                <p><strong>Period:</strong> {carePlan.plan_start_date} → {carePlan.plan_end_date}</p>
                {carePlan.care_plan_goals?.length > 0 && (
                  <div className="mt-2">
                    <p className="font-medium">Goals:</p>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {carePlan.care_plan_goals.slice(0, 3).map((g: any) => (
                        <li key={g.id}>{g.goal_text} <Badge variant="outline" className="text-[9px] ml-1">{g.status}</Badge></li>
                      ))}
                    </ul>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {clientAlerts.isError && (
            <p className="rounded-md border border-destructive/40 bg-destructive/5 p-2.5 text-xs" role="alert">
              The client's alerts could not be loaded. Ask the office about allergies and risks before you start.
            </p>
          )}
          {alertItems.length > 0 && (
            <Card className={alertItems.some((a) => a.level === "critical") ? "border-destructive/40" : "border-warning/40"}>
              <CardHeader className="pb-2">
                <CardTitle className="text-xs flex items-center gap-2"><AlertTriangle className="h-3.5 w-3.5 text-destructive" /> Know before you start</CardTitle>
              </CardHeader>
              <CardContent>
                <ClientAlertList alerts={alertItems} className="text-xs" />
              </CardContent>
            </Card>
          )}

          {/* Risk Alerts */}
          {(recentIncidents.length > 0 || emarAlerts.length > 0) && (
            <Card className="border-warning/15">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs flex items-center gap-2 text-warning-emphasis"><AlertTriangle className="h-3.5 w-3.5" /> Alerts & Risks</CardTitle>
              </CardHeader>
              <CardContent className="text-xs space-y-2">
                {recentIncidents.map((inc: any) => (
                  <div key={inc.id} className="flex items-center gap-2">
                    <Badge variant="destructive" className="text-[9px]">{inc.severity}</Badge>
                    <span>{inc.incident_type}{inc.description ? ` — ${inc.description}` : ""}</span>
                    <span className="text-muted-foreground ml-auto">{inc.reported_at ? new Date(inc.reported_at).toLocaleDateString() : ""}</span>
                  </div>
                ))}
                {emarAlerts.map((med: any) => (
                  <div key={med.id} className="flex items-center gap-2">
                    <Badge variant="secondary" className="text-[9px]">Med</Badge>
                    <span>{med.medications?.medication_name ?? "Medication"} — {med.status}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {/* Verification Checklist */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-xs">Verification Checklist</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={workerVerified} onCheckedChange={v => setWorkerVerified(!!v)} />
                Worker identity verified (logged in with correct credentials)
              </label>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={clientVerified} onCheckedChange={v => setClientVerified(!!v)} />
                Client identity verified (name & DOB / plan ID confirmed)
              </label>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={carePlanReviewed} onCheckedChange={v => setCarePlanReviewed(!!v)} />
                Service agreement / care plan reviewed
              </label>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={risksChecked} onCheckedChange={v => setRisksChecked(!!v)} />
                Risks, alerts & notes checked (medication, behaviours, mobility)
              </label>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={shiftConfirmed} onCheckedChange={v => setShiftConfirmed(!!v)} />
                Shift details confirmed (time, location, support type)
              </label>
            </CardContent>
          </Card>

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button onClick={handleProceed} disabled={!allChecked}>
              {allChecked ? <><CheckCircle2 className="h-4 w-4 mr-1" /> Proceed to Check-In</> : "Complete all checks"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
