import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Smartphone, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useQueryClient } from "@tanstack/react-query";
import { useWorkerMobileStatus } from "@/hooks/use-worker-mobile-status";

interface Props {
  employeeId: string;
  /** Pass it where the page has it (null = none on file, checked before calling). Omit it and the
   *  server checks — it refuses a worker without an email and returns the address it used. */
  employeeEmail?: string | null;
  size?: "sm" | "default";
}

export function WorkerMobileInviteButton({ employeeId, employeeEmail, size = "sm" }: Props) {
  const qc = useQueryClient();
  const [loading, setLoading] = useState(false);
  const { data } = useWorkerMobileStatus(employeeId);

  const status = data?.status ?? "not_set";
  const label =
    status === "active"
      ? "Mobile: Active"
      : status === "invited"
      ? "Mobile: Resend invite"
      : "Invite to mobile";

  async function send() {
    if (employeeEmail === null || employeeEmail === "") {
      toast.error("Add an email to this employee first");
      return;
    }
    setLoading(true);
    try {
      const { data: res, error } = await supabase.functions.invoke(
        "worker-mobile-issue-invite",
        { body: { employee_id: employeeId } },
      );
      const rawMsg = ((res as any)?.error || error?.message || "").toString();
      if (error || (res && (res as any).error)) {
        // Not the whole response: it can carry the worker's invite details (board task SEC3).
        console.error("Worker mobile invite failed:", rawMsg || error);
        let userMessage =
          "We couldn't send the invite. Please try again, or email hello@prtcas.com.au if this keeps happening.";
        const lower = rawMsg.toLowerCase();
        if (lower.includes("already")) {
          userMessage =
            "This worker already has an active invite. Check the status badge or wait for them to complete setup.";
        } else if (lower.includes("permission") || lower.includes("role required") || lower.includes("forbidden")) {
          userMessage = "Only managers and admins can send mobile invites.";
        } else if (lower.includes("email")) {
          userMessage = "This employee needs a valid email address before we can send a mobile invite.";
        }
        toast.error(userMessage);
        return;
      }
      // The invite exists either way. Only claim "emailed" when the platform can actually deliver;
      // otherwise hand the admin the setup link so the worker can still be onboarded today.
      const r = res as { email_queued?: boolean; delivery_configured?: boolean; setup_url?: string; email_sent_to?: string } | null;
      const sentTo = r?.email_sent_to ?? employeeEmail ?? "the worker";
      const setupUrl = r?.setup_url;
      const copyLink = setupUrl
        ? {
            label: "Copy link",
            onClick: () => {
              navigator.clipboard?.writeText(setupUrl).then(
                () => toast.success("Setup link copied"),
                () => toast.error("Couldn't copy — select the link from the console instead"),
              );
            },
          }
        : undefined;
      if (r?.delivery_configured === false || r?.email_queued === false) {
        toast.warning(
          `Invite created for ${sentTo}, but email delivery isn't set up yet. Copy the setup link and send it to them yourself.`,
          { duration: 15000, action: copyLink },
        );
      } else {
        toast.success(`Invite emailed to ${sentTo}`, { action: copyLink });
      }
      qc.invalidateQueries({ queryKey: ["worker-mobile-status", employeeId] });
    } catch (e: any) {
      console.error("Worker mobile invite failed:", e);
      toast.error(
        "We couldn't send the invite. Please try again, or email hello@prtcas.com.au if this keeps happening.",
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <Button
      type="button"
      variant={status === "active" ? "secondary" : "outline"}
      size={size}
      onClick={send}
      disabled={loading}
      className="gap-1.5"
    >
      {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Smartphone className="h-3.5 w-3.5" />}
      {label}
    </Button>
  );
}
