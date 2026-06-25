import { useState } from "react";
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
import { insertMutation } from "@/lib/migrate-mutation";

const demoSchema = z.object({
  name: z.string().trim().min(1, "Full name is required").max(100),
  email: z.string().trim().email("Please enter a valid email address").max(255),
  phone: z.string().trim().min(6, "Phone number is required").max(20, "Phone number is too long")
    .regex(/^[+\d\s\-()]+$/, "Please enter a valid phone number"),
  company: z.string().trim().min(1, "Company name is required").max(100),
  message: z.string().trim().max(1000).optional(),
});

type DemoForm = z.infer<typeof demoSchema>;

interface DemoRequestModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function DemoRequestModal({ open, onOpenChange }: DemoRequestModalProps) {
  const [loading, setLoading] = useState(false);
  const { register, handleSubmit, formState: { errors }, reset } = useForm<DemoForm>({
    resolver: zodResolver(demoSchema),
  });

  const onSubmit = async (data: DemoForm) => {
    setLoading(true);
    try {
      const requestId = crypto.randomUUID();

      // Store the demo request via the mutation pipeline
      await insertMutation("demo_requests", {
        id: requestId,
        name: data.name,
        email: data.email,
        phone: data.phone,
        company: data.company,
        message: data.message || null,
      });

      // Send demo invitation email
      await supabase.functions.invoke("send-transactional-email", {
        body: {
          templateName: "demo-invitation",
          recipientEmail: data.email,
          idempotencyKey: `demo-invite-${requestId}`,
          templateData: {
            name: data.name,
            company: data.company,
          },
        },
      });

      toast.success("Demo request submitted! Check your email for access details.");
      reset();
      onOpenChange(false);
    } catch {
      toast.error("Failed to submit. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Book a Demo</DialogTitle>
          <DialogDescription>Fill in your details and we'll send you instant access to explore ProtectorCare.</DialogDescription>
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
            <Textarea id="demo-message" placeholder="Tell us about your needs..." rows={3} {...register("message")} />
          </div>
          <Button type="submit" className="w-full" disabled={loading}>
            {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Book Demo & Get Access
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
