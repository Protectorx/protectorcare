import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { EmailDeliveryBadge, useEmailDeliveryStatus } from "@/components/email/EmailDeliveryStatus";
import { describeSendOutcome } from "@/lib/email-delivery";

/** Statuses from which deliver-payslips will send (same rule as the function). */
export const PAYSLIP_SENDABLE_RUN_STATUSES = ["approved", "paid", "finalised"];

async function invokeError(error: unknown, data: unknown): Promise<string> {
  try {
    const ctx = (error as { context?: Response } | null)?.context;
    const body = ctx ? await ctx.clone().json() : (data as { error?: string } | null);
    return String(body?.error ?? "");
  } catch { return ""; }
}

/**
 * Payslip email status for one payroll entry, with an explicit Resend. A re-send is a deliberate new
 * email (it is not deduplicated against the automatic pay-day send) and shows its real status:
 * Queued → Sent, or Failed / Blocked with the reason.
 */
export function PayslipEmailCell({
  runId, runStatus, entryId, entryIds, hasEmail,
}: { runId: string; runStatus: string; entryId: string; entryIds: string[]; hasEmail: boolean }) {
  const qc = useQueryClient();
  const status = useEmailDeliveryStatus("payroll_entry", entryIds);
  const [deliveryConfigured, setDeliveryConfigured] = useState<boolean | undefined>(undefined);
  const row = status.data?.get(entryId);
  const canSend = PAYSLIP_SENDABLE_RUN_STATUSES.includes(runStatus);

  const resend = useMutation({
    mutationFn: async () => {
      // Never sent before → the normal (deduplicated) send, so the pay-day send can't double it.
      // Sent before → an explicit re-send with its own key.
      const { data, error } = await supabase.functions.invoke("deliver-payslips", {
        body: { run_id: runId, entry_ids: [entryId], resend: !!row?.status },
      });
      if (error || (data as { error?: string } | null)?.error) {
        const reason = (await invokeError(error, data)) || error?.message || "unknown error";
        throw new Error(reason === "payroll_run_not_finalised" ? "Payslips can only be sent for an approved or paid run." : reason);
      }
      return data as { results?: Array<{ status: string; error?: string }>; delivery_configured?: boolean; skipped_no_email?: number };
    },
    onSuccess: (d) => {
      setDeliveryConfigured(d?.delivery_configured);
      const outcome = describeSendOutcome({ ...d, status: d?.skipped_no_email ? undefined : d?.results?.[0]?.status });
      if (d?.skipped_no_email) toast.error("Not sent: this worker has no email address on file.");
      else if (outcome.ok) toast.success(`Payslip email: ${outcome.message}`);
      else toast.error(`Payslip email: ${outcome.message}`);
      qc.invalidateQueries({ queryKey: ["email-delivery-status", "payroll_entry"] });
    },
    onError: (e: Error) => toast.error(`Payslip email not queued: ${e.message}`),
  });

  if (!hasEmail) return <span className="text-xs text-muted-foreground">No email on file</span>;

  return (
    <div className="flex items-center gap-1.5">
      <EmailDeliveryBadge row={row} loading={status.isLoading} error={status.error} deliveryConfigured={deliveryConfigured} />
      {canSend && (
        <Button
          variant="ghost" size="sm" className="h-7 text-xs"
          disabled={resend.isPending}
          onClick={() => resend.mutate()}
          title="Email this payslip to the worker again"
          data-testid="payslip-resend"
        >
          {resend.isPending ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <RotateCw className="h-3 w-3 mr-1" />}
          {row?.status ? "Resend" : "Send"}
        </Button>
      )}
    </div>
  );
}
