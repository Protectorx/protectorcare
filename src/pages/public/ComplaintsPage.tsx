import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { IntakeForm, type FormConfig } from "@/components/public/IntakeForm";
import { Scale } from "lucide-react";

const SITE = "https://prtcas.com.au";

// Public complaint → feedback_submissions with submission_type 'complaint' (preset, hidden).
const FORM: FormConfig = {
  type: "feedback",
  submitLabel: "Lodge complaint",
  successTitle: "Your complaint has been lodged",
  successMessage:
    "We take complaints seriously. We'll acknowledge your complaint and keep you informed as we work to resolve it fairly. Raising a complaint will never affect your access to supports.",
  note:
    "You can lodge a complaint anonymously by leaving your contact details blank. You may also complain directly to the NDIS Quality and Safeguards Commission (1800 035 544). Handled confidentially under the Privacy Act 1988.",
  fields: [
    { name: "feedback_type", label: "", defaultValue: "complaint", hidden: true },
    { name: "involvement", label: "Your connection to us", type: "select", placeholder: "Select…", options: [
      { value: "participant", label: "Participant" }, { value: "family_or_carer", label: "Family member / carer" },
      { value: "worker", label: "Worker / staff" }, { value: "provider", label: "Provider" },
      { value: "member_of_public", label: "Member of the public" }, { value: "other", label: "Other" } ] },
    { name: "name", label: "Your name (optional — leave blank to stay anonymous)", placeholder: "Your name", autoComplete: "name" },
    { name: "email", label: "Email (optional, if you'd like us to respond)", type: "email", placeholder: "your@email.com", autoComplete: "email" },
    { name: "phone", label: "Phone (optional)", type: "tel", placeholder: "Your phone number", autoComplete: "tel" },
    { name: "message", label: "Your complaint", type: "textarea", required: true, placeholder: "Please describe your complaint: what happened, who was involved, when, and what outcome you're seeking…" },
    { name: "confidential", label: "Please keep my complaint confidential.", type: "checkbox" },
  ],
};

export default function ComplaintsPage() {
  return (
    <PublicLayout>
      <Helmet>
        <title>Make a Complaint — Protector &amp; Care</title>
        <meta name="description" content="Lodge a complaint with Protector & Care. Complaints are handled fairly, confidentially, and never affect your access to supports. You may lodge anonymously." />
        <link rel="canonical" href={`${SITE}/complaints`} />
      </Helmet>
      <div className="mx-auto max-w-3xl px-4 py-14">
        <header className="max-w-2xl">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Your right to be heard</p>
          <h1 className="mt-2 flex items-center gap-2 text-3xl font-bold tracking-tight sm:text-4xl"><Scale className="h-8 w-8 text-primary" /> Make a complaint</h1>
          <p className="mt-4 text-lg leading-relaxed text-foreground/80">
            If something isn't right, you have every right to tell us. We'll listen, treat you with respect, and work to put it right. Making a complaint will never affect the supports you receive.
          </p>
        </header>
        <div className="mt-8"><IntakeForm config={FORM} /></div>
      </div>
    </PublicLayout>
  );
}
