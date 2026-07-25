import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { IntakeForm, type FormConfig } from "@/components/public/IntakeForm";
import { MessageSquareHeart } from "lucide-react";

const SITE = "https://prtcas.com.au";

// Public feedback → feedback_submissions (submission_type compliment|feedback|complaint).
const FORM: FormConfig = {
  type: "feedback",
  submitLabel: "Send feedback",
  successTitle: "Thank you for your feedback",
  successMessage:
    "We value every piece of feedback. If you asked us to follow up, we'll be in touch. Complaints are acknowledged and handled in line with our complaints process.",
  note: "Your feedback helps us improve. All information is handled confidentially under the Privacy Act 1988.",
  fields: [
    { name: "feedback_type", label: "What kind of feedback is this?", type: "select", required: true, placeholder: "Select…", options: [
      { value: "compliment", label: "Compliment" }, { value: "feedback", label: "General feedback / suggestion" }, { value: "complaint", label: "Complaint" } ] },
    { name: "involvement", label: "Your connection to us", type: "select", placeholder: "Select…", options: [
      { value: "participant", label: "Participant" }, { value: "family_or_carer", label: "Family member / carer" },
      { value: "worker", label: "Worker / staff" }, { value: "provider", label: "Provider" },
      { value: "member_of_public", label: "Member of the public" }, { value: "other", label: "Other" } ] },
    { name: "name", label: "Your name (optional)", placeholder: "Your name", autoComplete: "name" },
    { name: "email", label: "Email (optional, if you'd like a reply)", type: "email", placeholder: "your@email.com", autoComplete: "email" },
    { name: "phone", label: "Phone (optional)", type: "tel", placeholder: "Your phone number", autoComplete: "tel" },
    { name: "message", label: "Your message", type: "textarea", required: true, placeholder: "Tell us what's on your mind — what went well, or what we could do better…" },
    { name: "confidential", label: "Please keep my feedback confidential.", type: "checkbox" },
  ],
};

export default function FeedbackPage() {
  return (
    <PublicLayout>
      <Helmet>
        <title>Feedback &amp; Complaints — Protector &amp; Care</title>
        <meta name="description" content="Share a compliment, suggestion or complaint with Protector & Care. We welcome all feedback and handle complaints fairly and confidentially." />
        <link rel="canonical" href={`${SITE}/feedback`} />
      </Helmet>
      <div className="mx-auto max-w-3xl px-4 py-14">
        <header className="max-w-2xl">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">We're listening</p>
          <h1 className="mt-2 flex items-center gap-2 text-3xl font-bold tracking-tight sm:text-4xl"><MessageSquareHeart className="h-8 w-8 text-primary" /> Feedback &amp; complaints</h1>
          <p className="mt-4 text-lg leading-relaxed text-foreground/80">
            Tell us what you think. A compliment, a suggestion, or a complaint — all of it helps us do better. You can raise a complaint without fear of it affecting your supports, and you may ask to remain confidential.
          </p>
          <p className="mt-3 text-sm text-muted-foreground">
            You can also complain directly to the NDIS Quality and Safeguards Commission on 1800 035 544.
          </p>
        </header>
        <div className="mt-8"><IntakeForm config={FORM} /></div>
      </div>
    </PublicLayout>
  );
}
