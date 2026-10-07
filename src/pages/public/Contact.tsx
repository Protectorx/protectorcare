import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { IntakeForm, type FormConfig } from "@/components/public/IntakeForm";
import { Phone, Mail, MapPin } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { CONTACT_EMAIL, CONTACT_HOURS } from "@/content/siteContact";
import { applicationForm } from "@/lib/careers";

const ENQUIRY_FORM: FormConfig = {
  type: "enquiry",
  submitLabel: "Send message",
  successTitle: "Thanks — we've got your message",
  successMessage: "We'll get back to you within one business day.",
  fields: [
    { name: "name", label: "Your name", required: true, autoComplete: "name" },
    { name: "email", label: "Email", type: "email", required: true, autoComplete: "email" },
    { name: "phone", label: "Phone", type: "tel", autoComplete: "tel" },
    { name: "message", label: "How can we help?", type: "textarea", required: true },
  ],
};

export default function Contact() {
  const [params] = useSearchParams();
  const role = (params.get("role") ?? "").trim().slice(0, 200);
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
          {role
            ? <>Applying for <b className="text-foreground">{role}</b>. Send us a note and we'll get back to you. <Link to="/jobs/listings" className="underline">See all roles</Link></>
            : <>Questions about your plan, or want to refer someone? We'll get back to you within one business day.</>}
        </p>

        <div className="mt-10 grid gap-10 lg:grid-cols-[1fr_1.2fr]">
          <div className="space-y-5">
            <a href={`mailto:${CONTACT_EMAIL}`} className="flex items-start gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Mail className="mt-0.5 h-5 w-5 text-primary" aria-hidden="true" />
              <span><span className="block text-sm font-medium">Email</span><span className="text-sm text-muted-foreground">{CONTACT_EMAIL}</span></span>
            </a>
            <Link to="/contact" className="flex items-start gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Phone className="mt-0.5 h-5 w-5 text-primary" aria-hidden="true" />
              <span><span className="block text-sm font-medium">Phone</span><span className="text-sm text-muted-foreground">{CONTACT_HOURS} — use the form or email us</span></span>
            </Link>
            <div className="flex items-start gap-3">
              <MapPin className="mt-0.5 h-5 w-5 text-primary" aria-hidden="true" />
              <span><span className="block text-sm font-medium">Service area</span><span className="text-sm text-muted-foreground">Australia-wide</span></span>
            </div>
            <p className="rounded-md border border-border bg-secondary/40 p-4 text-xs text-muted-foreground">
              To make a complaint you can also contact the NDIS Commission on <a href="tel:1800035544" className="underline">1800 035 544</a>.
            </p>
          </div>

          <IntakeForm key={role} config={role ? applicationForm(role) : ENQUIRY_FORM} />
        </div>
      </div>
    </PublicLayout>
  );
}
