import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { updateMutation } from "@/lib/migrate-mutation";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetFooter,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { CheckCircle2, XCircle, User, Wallet, Shield, Phone } from "lucide-react";
import { OnboardingAssistant } from "@/components/onboarding/OnboardingAssistant";

type Employee = {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  bank_bsb: string | null;
  bank_account_number_mask: string | null;
  bank_account_name: string | null;
  super_fund_name: string | null;
  super_member_number_mask: string | null;
  super_usi_mask: string | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  emergency_contact_relationship: string | null;
  onboarding_status: string | null;
  onboarding_submitted_at: string | null;
};

interface Props {
  employee: Employee | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function Field({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className="grid grid-cols-3 gap-2 text-sm py-1.5 border-b border-border/50 last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="col-span-2 font-medium">{value || <span className="text-muted-foreground italic">—</span>}</span>
    </div>
  );
}

function Section({ title, icon: Icon, children }: { title: string; icon: any; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <h3 className="text-sm font-semibold flex items-center gap-2 text-foreground">
        <Icon className="h-4 w-4 text-primary" /> {title}
      </h3>
      <div className="rounded-md border bg-card p-3">{children}</div>
    </div>
  );
}

export function OnboardingReviewDrawer({ employee, open, onOpenChange }: Props) {
  const { user, tenantId } = useAuth();
  const qc = useQueryClient();
  const [rejectionReason, setRejectionReason] = useState("");

  // Bank account number is encrypted at rest — decrypt via the gated, audit-logged RPC so the
  // reviewer can verify the full number against the worker's bank document.
  const { data: bankNo } = useQuery({
    queryKey: ["employee_bank", employee?.id],
    queryFn: async () => {
      const { data, error } = await dbRpc<string>("decrypt_employee_bank", { _employee_id: employee!.id });
      if (error) throw error;
      return data ?? null;
    },
    enabled: open && !!employee?.id,
  });

  const approve = useMutation({
    mutationFn: async () => {
      if (!employee || !tenantId) throw new Error("Missing data");
      await updateMutation("employees", employee.id, {
        onboarding_status: "approved",
        onboarding_approved_at: new Date().toISOString(),
        onboarding_approved_by: user?.id,
        is_active: true,
      }, { tenantId });
    },
    onSuccess: () => {
      toast.success("Onboarding approved — worker activated");
      qc.invalidateQueries({ queryKey: ["onboarding_approvals"] });
      onOpenChange(false);
    },
    onError: (e: any) => toast.error(e.message ?? "Approval failed"),
  });

  const reject = useMutation({
    mutationFn: async () => {
      if (!employee || !tenantId) throw new Error("Missing data");
      if (rejectionReason.trim().length < 10) throw new Error("Please provide at least 10 characters of feedback");
      await updateMutation("employees", employee.id, {
        onboarding_status: "rejected",
        onboarding_rejection_reason: rejectionReason.trim(),
      }, { tenantId });
    },
    onSuccess: () => {
      toast.success("Changes requested — worker has been notified");
      qc.invalidateQueries({ queryKey: ["onboarding_approvals"] });
      setRejectionReason("");
      onOpenChange(false);
    },
    onError: (e: any) => toast.error(e.message ?? "Action failed"),
  });

  if (!employee) return null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            {employee.full_name}
            <Badge variant="secondary" className="capitalize">{employee.onboarding_status?.replace("_", " ")}</Badge>
          </SheetTitle>
          <SheetDescription>
            Submitted {employee.onboarding_submitted_at ? new Date(employee.onboarding_submitted_at).toLocaleString() : "—"}
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-4 mt-4">
          <Section title="Personal" icon={User}>
            <Field label="Full name" value={employee.full_name} />
            <Field label="Email" value={employee.email} />
            <Field label="Phone" value={employee.phone} />
            <Field label="Address" value={employee.address} />
          </Section>

          <Section title="Bank details" icon={Wallet}>
            <Field label="Account name" value={employee.bank_account_name} />
            <Field label="BSB" value={employee.bank_bsb} />
            <Field label="Account number" value={bankNo ?? employee.bank_account_number_mask} />
          </Section>

          <Section title="Superannuation" icon={Shield}>
            <Field label="Fund name" value={employee.super_fund_name} />
            <Field label="Member number" value={employee.super_member_number_mask} />
            <Field label="USI" value={employee.super_usi_mask} />
          </Section>

          <Section title="Emergency contact" icon={Phone}>
            <Field label="Name" value={employee.emergency_contact_name} />
            <Field label="Phone" value={employee.emergency_contact_phone} />
            <Field label="Relationship" value={employee.emergency_contact_relationship} />
          </Section>

          <OnboardingAssistant
            kind="worker"
            title="AI onboarding assistant — next steps"
            context={[
              "Subcontractor support-worker onboarding completeness (presence only — no PII values sent):",
              `- Full name: ${employee.full_name ? "provided" : "MISSING"}`,
              `- Email: ${employee.email ? "provided" : "MISSING"}`,
              `- Phone: ${employee.phone ? "provided" : "MISSING"}`,
              `- Address: ${employee.address ? "provided" : "MISSING"}`,
              `- Bank (account name / BSB / account number): ${employee.bank_account_name ? "provided" : "MISSING"} / ${employee.bank_bsb ? "provided" : "MISSING"} / ${employee.bank_account_number_mask ? "provided" : "MISSING"}`,
              `- Super (fund / member no / USI): ${employee.super_fund_name ? "provided" : "MISSING"} / ${employee.super_member_number_mask ? "provided" : "MISSING"} / ${employee.super_usi_mask ? "provided" : "MISSING"}`,
              `- Emergency contact (name / phone / relationship): ${employee.emergency_contact_name ? "provided" : "MISSING"} / ${employee.emergency_contact_phone ? "provided" : "MISSING"} / ${employee.emergency_contact_relationship ? "provided" : "MISSING"}`,
              `- Current onboarding status: ${employee.onboarding_status || "unknown"}`,
              "Required compliance docs for umbrella subcontractor workers (all non-expired):",
              "- NDIS Worker Screening Check, National Police Check",
              "- Public Liability, Professional Indemnity and WorkCover insurance",
              "- Certificate III/IV where the participant's needs require it",
              "- Comprehensive car insurance if transporting participants",
              "- Signed service agreement under PRTCAS",
            ].join("\n")}
          />

          <Separator />

          <div className="space-y-2">
            <Label htmlFor="reason">Feedback (required if requesting changes)</Label>
            <Textarea
              id="reason"
              placeholder="What needs to be corrected or added?"
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              rows={3}
            />
          </div>
        </div>

        <SheetFooter className="mt-6 gap-2">
          <Button
            variant="outline"
            onClick={() => reject.mutate()}
            disabled={reject.isPending || approve.isPending}
          >
            <XCircle className="h-4 w-4 mr-1" /> Request changes
          </Button>
          <Button
            onClick={() => approve.mutate()}
            disabled={approve.isPending || reject.isPending}
          >
            <CheckCircle2 className="h-4 w-4 mr-1" /> Approve & activate
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
