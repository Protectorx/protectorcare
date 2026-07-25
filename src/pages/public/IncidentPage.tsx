import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { IntakeForm, type FormConfig } from "@/components/public/IntakeForm";
import { ShieldAlert, Phone } from "lucide-react";

const SITE = "https://prtcas.com.au";

// Public incident report → form_type 'incident' in form_submissions (staff Submissions Inbox).
const FORM: FormConfig = {
  type: "incident",
  submitLabel: "Submit incident report",
  successTitle: "Incident report received",
  successMessage:
    "Thank you. Our team reviews every report promptly. Reportable incidents are escalated in line with the NDIS (Incident Management and Reportable Incidents) Rules. If this is an emergency, call 000.",
  note:
    "For a life-threatening emergency, call 000 immediately. This form is for reporting after immediate safety has been addressed. Information is handled confidentially under the Privacy Act 1988.",
  fields: [
    { name: "involvement", label: "Your role", type: "select", required: true, placeholder: "Select your role…", options: [
      { value: "worker", label: "Support worker / staff" }, { value: "participant", label: "Participant" },
      { value: "family_or_carer", label: "Family member / carer" }, { value: "provider", label: "Provider" },
      { value: "member_of_public", label: "Member of the public" }, { value: "other", label: "Other" } ] },
    { name: "reporter_name", label: "Your name (optional)", placeholder: "Your full name", autoComplete: "name" },
    { name: "email", label: "Email (optional, for follow-up)", type: "email", placeholder: "your@email.com", autoComplete: "email" },
    { name: "phone", label: "Phone (optional)", type: "tel", placeholder: "Your phone number", autoComplete: "tel" },
    { name: "participant_name", label: "Person(s) involved", placeholder: "Participant or person involved" },
    { name: "incident_date", label: "Date of incident", type: "date" },
    { name: "incident_time", label: "Approx. time", placeholder: "e.g. 3:30 PM" },
    { name: "location", label: "Location", placeholder: "Where did it happen?" },
    { name: "incident_type", label: "Type of incident", type: "select", placeholder: "Select type…", options: [
      { value: "injury", label: "Injury / harm" }, { value: "medication", label: "Medication error" },
      { value: "behaviour", label: "Behaviour of concern" }, { value: "abuse_neglect", label: "Abuse, neglect or exploitation" },
      { value: "restrictive_practice", label: "Unauthorised restrictive practice" }, { value: "missing_person", label: "Missing person" },
      { value: "death", label: "Death of a participant" }, { value: "property", label: "Property / environment" }, { value: "other", label: "Other" } ] },
    { name: "severity", label: "Severity", type: "select", placeholder: "Select severity…", options: [
      { value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }, { value: "critical", label: "Critical" } ] },
    { name: "description", label: "What happened?", type: "textarea", required: true, placeholder: "Describe the incident: what happened, who was involved, and any contributing factors…" },
    { name: "immediate_action", label: "Immediate action taken", type: "textarea", placeholder: "What was done at the time to make people safe?" },
    { name: "witnesses", label: "Witnesses (optional)", placeholder: "Names of any witnesses" },
    { name: "consent", label: "I confirm the information provided is accurate to the best of my knowledge.", type: "checkbox", required: true },
  ],
};

export default function IncidentPage() {
  return (
    <PublicLayout>
      <Helmet>
        <title>Report an Incident — Protector &amp; Care</title>
        <meta name="description" content="Report a safety incident to Protector & Care. Reportable incidents are managed under the NDIS Incident Management rules. Confidential and handled promptly." />
        <link rel="canonical" href={`${SITE}/incidents`} />
      </Helmet>
      <div className="mx-auto max-w-3xl px-4 py-14">
        <header className="max-w-2xl">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Safety &amp; quality</p>
          <h1 className="mt-2 flex items-center gap-2 text-3xl font-bold tracking-tight sm:text-4xl"><ShieldAlert className="h-8 w-8 text-primary" /> Report an incident</h1>
          <p className="mt-4 text-lg leading-relaxed text-foreground/80">
            Use this form to report an incident involving a participant, worker or the public. Every report is reviewed, and reportable incidents are escalated to the NDIS Commission within the required timeframes.
          </p>
        </header>
        <div className="mt-6 flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm">
          <Phone className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
          <span><strong>Emergency?</strong> If someone is in immediate danger, call <strong>000</strong> now. Complete this form once everyone is safe.</span>
        </div>
        <div className="mt-8"><IntakeForm config={FORM} /></div>
      </div>
    </PublicLayout>
  );
}
