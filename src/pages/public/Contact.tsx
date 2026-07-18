import { useState } from "react";
import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Phone, Mail, MapPin } from "lucide-react";

const CONTACT_EMAIL = "hello@protectorcare.com.au";

export default function Contact() {
  const [form, setForm] = useState({ name: "", email: "", message: "" });
  const [sent, setSent] = useState(false);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    // Non-silent outcome: compose an email (the native form engine + submission RPC
    // lands in P1; until then this is a functional, accessible fallback).
    const subject = encodeURIComponent(`Enquiry from ${form.name || "website"}`);
    const bodyLines = [`Name: ${form.name}`, `Email: ${form.email}`, "", form.message];
    window.location.href = `mailto:${CONTACT_EMAIL}?subject=${subject}&body=${encodeURIComponent(bodyLines.join("\n"))}`;
    setSent(true);
  };

  return (
    <PublicLayout>
      <Helmet>
        <title>Contact — Protector &amp; Care</title>
        <meta name="description" content="Get in touch with Protector & Care about NDIS plan management, support coordination, or a referral." />
      </Helmet>

      <div className="mx-auto max-w-5xl px-4 py-14">
        <p className="text-sm font-semibold uppercase tracking-wide text-primary">Contact</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Get in touch</h1>
        <p className="mt-4 max-w-2xl text-lg text-muted-foreground">
          Questions about your plan, or want to refer someone? We'll get back to you within one business day.
        </p>

        <div className="mt-10 grid gap-10 lg:grid-cols-[1fr_1.2fr]">
          <div className="space-y-5">
            <a href={`mailto:${CONTACT_EMAIL}`} className="flex items-start gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Mail className="mt-0.5 h-5 w-5 text-primary" aria-hidden="true" />
              <span><span className="block text-sm font-medium">Email</span><span className="text-sm text-muted-foreground">{CONTACT_EMAIL}</span></span>
            </a>
            <a href="tel:1800000000" className="flex items-start gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Phone className="mt-0.5 h-5 w-5 text-primary" aria-hidden="true" />
              <span><span className="block text-sm font-medium">Phone</span><span className="text-sm text-muted-foreground">Mon–Fri, 9am–5pm AEST</span></span>
            </a>
            <div className="flex items-start gap-3">
              <MapPin className="mt-0.5 h-5 w-5 text-primary" aria-hidden="true" />
              <span><span className="block text-sm font-medium">Service area</span><span className="text-sm text-muted-foreground">Australia-wide</span></span>
            </div>
            <p className="rounded-md border border-border bg-secondary/40 p-4 text-xs text-muted-foreground">
              To make a complaint you can also contact the NDIS Commission on <a href="tel:1800035544" className="underline">1800 035 544</a>.
            </p>
          </div>

          <form onSubmit={submit} className="rounded-lg border border-border bg-card p-6" aria-describedby="contact-outcome">
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="c-name">Your name</Label>
                <Input id="c-name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-email">Email</Label>
                <Input id="c-email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="email" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-message">How can we help?</Label>
                <Textarea id="c-message" required rows={5} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} />
              </div>
              <Button type="submit" className="w-full">Send message</Button>
              <p id="contact-outcome" role="status" aria-live="polite" className="min-h-5 text-sm text-success">
                {sent ? "Thanks — your email app should open with your message ready to send." : ""}
              </p>
            </div>
          </form>
        </div>
      </div>
    </PublicLayout>
  );
}
