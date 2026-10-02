import { useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { TurnstileWidget, type TurnstileHandle } from "@/components/security/TurnstileWidget";
import { turnstileSiteKey } from "@/lib/turnstile";

const demoSchema = z.object({
  name: z.string().trim().min(1, "Full name is required").max(100),
  email: z.string().trim().email("Please enter a valid email address").max(255),
  phone: z.string().trim().min(6, "Phone number is required").max(20, "Phone number is too long")
    .regex(/^[+\d\s\-()]+$/, "Please enter a valid phone number"),
  company: z.string().trim().min(1, "Company name is required").max(100),
  message: z.string().trim().max(1000).optional(),
});

type DemoForm = z.infer<typeof demoSchema>;

export type DemoRequestMode = "demo" | "contact_sales";

interface DemoRequestModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "contact_sales": the Pricing page's Enterprise enquiry — goes to PRTCAS sales as a lead, no demo access email. */
  mode?: DemoRequestMode;
  /** Plan the visitor is asking about (e.g. "enterprise"); recorded on the lead. */
  plan?: "starter" | "professional" | "business" | "enterprise";
}

const DEMO_MODE_COPY: Record<DemoRequestMode, { title: string; description: string; submit: string; messagePlaceholder: string }> = {
  demo: {
    title: "Book a Demo",
    description: "Fill in your details and we'll email you access to explore ProtectorCare.",
    submit: "Book Demo & Get Access",
    messagePlaceholder: "Tell us about your needs...",
  },
  contact_sales: {
    title: "Contact sales",
    description: "Tell us about your organisation and our sales team will contact you about Enterprise.",
    submit: "Send to sales",
    messagePlaceholder: "Sites, number of workers, SSO or governance needs…",
  },
};

async function edgeErrorBody(error: unknown, data: unknown): Promise<{ error?: string; message?: string }> {
  try {
    const ctx = (error as { context?: Response } | null)?.context;
    return (ctx ? await ctx.clone().json() : data) ?? {};
  } catch { return {}; }
}

export function DemoRequestModal({ open, onOpenChange, mode = "demo", plan }: DemoRequestModalProps) {
  const copy = DEMO_MODE_COPY[mode];
  const [loading, setLoading] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const captcha = useRef<TurnstileHandle>(null);
  const captchaConfigured = !!turnstileSiteKey();
  const { register, handleSubmit, formState: { errors }, reset } = useForm<DemoForm>({
    resolver: zodResolver(demoSchema),
  });

  const onSubmit = async (data: DemoForm) => {
    if (!captchaToken) { setFormError("Please complete the verification check."); return; }
    setLoading(true);
    setFormError(null);
    try {
      // Stored server-side only after the Turnstile token is verified (submit-demo-request).
      const { data: saved, error: saveErr } = await supabase.functions.invoke("submit-demo-request", {
        body: { ...data, message: data.message || "", turnstile_token: captchaToken, source: mode, plan_interest: plan ?? null },
      });
      const requestId = (saved as { id?: string } | null)?.id;
      if (saveErr || !requestId) {
        const b = await edgeErrorBody(saveErr, saved);
        setFormError(b.message || "We couldn't submit your request. Please try again.");
        return;
      }

      // Contact sales: the server created the lead in the PRTCAS CRM (it fails the request otherwise),
      // so the enquiry is with sales. No demo-access email for a sales enquiry.
      if (mode === "contact_sales") {
        toast.success(`Thanks — our sales team has your enquiry and will contact you at ${data.email}.`);
        reset();
        onOpenChange(false);
        return;
      }

      // Demo invitation email. The server sends it only for this just-recorded request, to its email,
      // with no free text from the form (anti-relay), and throttles per IP and recipient.
      const { data: sent, error: sendErr } = await supabase.functions.invoke("send-transactional-email", {
        body: { templateName: "demo-invitation", demoRequestId: requestId },
      });
      const res = sendErr ? null : (sent as { queued?: boolean; already_sent?: boolean; delivery_configured?: boolean } | null);
      // Say exactly what happened. "Queued" is not "delivered"; queued mail only leaves once outbound
      // email is configured, so never promise an email that cannot go.
      if (res?.already_sent) {
        toast.success("Demo request submitted. We already emailed your access details — check your inbox and spam folder.");
      } else if (res?.queued === true && res.delivery_configured !== false) {
        toast.success("Demo request submitted. Your access email is queued and should arrive within a few minutes.");
      } else if (res?.queued === true) {
        toast.warning("We've saved your demo request, but our email delivery isn't set up yet, so no access email will arrive. Please reach us through the Contact page.");
      } else {
        // The request itself is stored; only the automatic email failed. Say so.
        toast.warning("We've saved your demo request, but the access email could not be sent. Please reach us through the Contact page.");
      }
      reset();
      onOpenChange(false);
    } catch {
      setFormError("Failed to submit. Please try again.");
    } finally {
      // Turnstile tokens are single-use.
      captcha.current?.reset();
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4 mt-2">
          <div className="space-y-1.5">
            <Label htmlFor="demo-name">Full Name *</Label>
            <Input id="demo-name" placeholder="Your full name" {...register("name")} />
            {errors.name && <p className="text-xs text-destructive">{errors.name.message}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="demo-email">Work Email *</Label>
            <Input id="demo-email" type="email" placeholder="you@company.com" {...register("email")} />
            {errors.email && <p className="text-xs text-destructive">{errors.email.message}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="demo-phone">Phone Number *</Label>
            <Input id="demo-phone" type="tel" placeholder="+61 400 000 000" {...register("phone")} />
            {errors.phone && <p className="text-xs text-destructive">{errors.phone.message}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="demo-company">Company Name *</Label>
            <Input id="demo-company" placeholder="Your company" {...register("company")} />
            {errors.company && <p className="text-xs text-destructive">{errors.company.message}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="demo-message">Message (optional)</Label>
            <Textarea id="demo-message" placeholder={copy.messagePlaceholder} rows={3} {...register("message")} />
          </div>
          <TurnstileWidget ref={captcha} action="demo_request" onToken={setCaptchaToken} />
          {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
          <Button type="submit" className="w-full" disabled={loading || !captchaConfigured || !captchaToken}>
            {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {copy.submit}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
