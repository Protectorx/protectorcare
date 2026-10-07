import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { toast } from "sonner";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetFooter,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { CheckCircle2, XCircle, User, Wallet, Shield, Phone, ListChecks, Landmark, Loader2 } from "lucide-react";
import { TaxDeclarationForm } from "@/components/worker/TaxDeclarationForm";
import { useReviewOnboarding, useStaffRecordTax, useStaffTaxDeclaration, useWorkersReadiness } from "@/hooks/use-worker-readiness";
import { taxSummary } from "@/lib/worker-readiness";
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

  const review = useReviewOnboarding();
  const readiness = useWorkersReadiness(open && employee ? [employee.id] : []);
  const r = employee ? readiness.data?.get(employee.id) ?? null : null;
  const tax = useStaffTaxDeclaration(open ? employee?.id ?? null : null);
  const recordTax = useStaffRecordTax(employee?.id ?? "");
  const [paperOpen, setPaperOpen] = useState(false);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const blockers = r ? r.items.filter((i) => i.required && !i.done && i.key !== "approval") : [];

  const decide = (decision: "approve" | "changes") => {
    if (!employee) return;
    if (decision === "changes" && rejectionReason.trim().length < 10) { toast.error("Please provide at least 10 characters of feedback"); return; }
    if (decision === "approve" && blockers.length > 0 && !confirmApprove) { setConfirmApprove(true); return; }
    review.mutate({ employeeId: employee.id, decision, reason: decision === "changes" ? rejectionReason.trim() : undefined }, {
      onSuccess: () => { setRejectionReason(""); setConfirmApprove(false); onOpenChange(false); },
    });
  };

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

          <Section title="Before the first shift" icon={ListChecks}>
            {readiness.isLoading ? <Loader2 className="h-4 w-4 animate-spin" />
              : readiness.isError ? <p className="text-sm text-destructive">Couldn’t load the readiness checklist. <button type="button" className="underline" onClick={() => readiness.refetch()}>Try again</button></p>
              : r ? (
                <ul className="space-y-1">
                  {r.items.map((i) => (
                    <li key={i.key} className="flex items-start gap-2 text-sm">
                      {i.done ? <CheckCircle2 className="h-4 w-4 text-success mt-0.5 shrink-0" /> : <XCircle className={`h-4 w-4 mt-0.5 shrink-0 ${i.required ? "text-destructive" : "text-muted-foreground"}`} />}
                      <span>{i.label}{!i.required ? " (optional)" : ""}
                        {i.pending && <span className="block text-xs text-warning-emphasis">Change request waiting in Profile change approvals</span>}
                        {!i.done && i.detail && i.key !== "approval" && <span className="block text-xs text-muted-foreground">{i.key === "details" ? `Missing ${i.detail}` : i.detail}</span>}
                      </span>
                    </li>
                  ))}
                  {r.next_shift && <li className="text-xs text-muted-foreground pt-1">First rostered shift: {new Date(`${r.next_shift.date}T00:00:00`).toLocaleDateString()}</li>}
                </ul>
              ) : <p className="text-sm text-muted-foreground">No readiness data for this worker.</p>}
          </Section>

          <Section title="Tax file number declaration" icon={Landmark}>
            {tax.isLoading ? <Loader2 className="h-4 w-4 animate-spin" />
              : tax.isError ? <p className="text-sm text-destructive">Couldn’t load the declaration.</p>
              : tax.data ? <p className="text-sm"><span className="font-medium">{taxSummary(tax.data)}</span><span className="block text-xs text-muted-foreground">Signed by {tax.data.signed_name} · {new Date(tax.data.declared_at).toLocaleDateString()} · {tax.data.source === "staff_paper" ? "paper form" : "from the worker"}</span></p>
              : <p className="text-sm text-warning-emphasis">None yet. The worker completes it in the app, or record their signed paper form.</p>}
            {!tax.isLoading && !tax.isError && (paperOpen ? (
              <div className="mt-3"><TaxDeclarationForm staff defaultName={employee.full_name} pending={recordTax.isPending} onSubmit={(f) => recordTax.mutate(f, { onSuccess: () => setPaperOpen(false) })} /></div>
            ) : (
              <Button size="sm" variant="outline" className="mt-2" onClick={() => setPaperOpen(true)}>Record a paper declaration</Button>
            ))}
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

        {confirmApprove && blockers.length > 0 && (
          <div role="alert" className="mt-4 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm">
            <p className="font-medium">Still outstanding: {blockers.map((b) => b.label.toLowerCase()).join(", ")}.</p>
            <p className="text-xs text-muted-foreground">Approving lets shifts be offered. Screening gaps still block check-in; without a TFN declaration payroll flags their tax. Approve anyway?</p>
          </div>
        )}
        <SheetFooter className="mt-6 gap-2">
          <Button variant="outline" onClick={() => decide("changes")} disabled={review.isPending}>
            <XCircle className="h-4 w-4 mr-1" /> Request changes
          </Button>
          <Button onClick={() => decide("approve")} disabled={review.isPending || readiness.isLoading}>
            <CheckCircle2 className="h-4 w-4 mr-1" /> {confirmApprove && blockers.length > 0 ? "Approve anyway" : "Approve & activate"}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
