import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { IntakeForm, type FormConfig } from "@/components/public/IntakeForm";
import { Users, Stethoscope, Building2, HeartHandshake, Lock, ClipboardList } from "lucide-react";

const SITE = "https://prtcas.com.au";

// Public referral hub at /refer — professional referrals + participant self-referral.
// Submissions land as form_type 'participant_referral' in form_submissions (staff Submissions Inbox).
const FORM: FormConfig = {
  type: "participant_referral",
  submitLabel: "Submit referral",
  successTitle: "Referral received — thank you",
  successMessage:
    "Our intake team will review the referral and contact you within one business day. For urgent matters, call us on the number above.",
  note:
    "Confidentiality: all referral information is handled in strict accordance with the Australian Privacy Principles and the Privacy Act 1988, and used solely to assess and provide services.",
  fields: [
    { name: "referrer_name", label: "Your name", required: true, placeholder: "Your full name", autoComplete: "name" },
    { name: "organisation", label: "Organisation (optional)", placeholder: "Your organisation" },
    { name: "email", label: "Email address", type: "email", required: true, placeholder: "your@email.com", autoComplete: "email" },
    { name: "phone", label: "Phone number", type: "tel", required: true, placeholder: "Your phone number", autoComplete: "tel" },
    { name: "participant_name", label: "Participant name", required: true, placeholder: "Participant's full name" },
    {
      name: "support_needs", label: "Brief description of support needs", type: "textarea", required: true,
      placeholder: "Please describe the participant's support needs and goals…",
    },
    {
      name: "consent", label:
        "I confirm that I have obtained consent from the participant (or their guardian/nominee) to share their information with Protector & Care for the purpose of this referral.",
      type: "checkbox", required: true,
    },
  ],
};

const REFERRER_TYPES = [
  { icon: Users, title: "Support Coordinators", body: "Refer participants in your caseload who would benefit from our services." },
  { icon: Stethoscope, title: "Allied Health Professionals", body: "Occupational therapists, physiotherapists, psychologists and other health professionals." },
  { icon: Building2, title: "Hospital & Discharge Teams", body: "Help patients transition from hospital with appropriate community supports." },
  { icon: HeartHandshake, title: "Community Organisations", body: "Community groups, advocacy organisations and disability services." },
];

const WHAT_HAPPENS_NEXT = [
  "We contact you within one business day",
  "We explain your options — plan management, coordination or self-managed",
  "You decide if and how to proceed",
];

export default function ReferralPage() {
  return (
    <PublicLayout>
      <Helmet>
        <title>Refer a Participant — Protector &amp; Care</title>
        <meta name="description" content="Refer yourself or someone you support to Protector & Care for NDIS plan management and support coordination. Quick, simple and confidential." />
        <link rel="canonical" href={`${SITE}/refer`} />
      </Helmet>

      <div className="mx-auto max-w-4xl px-4 py-14">
        <header className="max-w-2xl">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Get started</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Refer a participant</h1>
          <p className="mt-4 text-lg leading-relaxed text-foreground/80">
            Refer yourself or someone you support to Protector &amp; Care. Referring is quick and there&apos;s no obligation — tell us a little about the participant and we&apos;ll be in touch.
          </p>
        </header>

        <section aria-labelledby="what-happens-next" className="mt-10 rounded-lg border border-border bg-secondary/30 p-6">
          <h2 id="what-happens-next" className="text-xl font-semibold tracking-tight">What happens next</h2>
          <ul className="mt-4 space-y-2">
            {WHAT_HAPPENS_NEXT.map((item) => (
              <li key={item} className="flex gap-2 text-foreground/90">
                <span aria-hidden="true" className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>

        <div className="mt-8 flex flex-col items-start gap-3 rounded-lg border border-primary/30 bg-primary/5 p-5 sm:flex-row sm:items-center">
          <ClipboardList className="h-6 w-6 shrink-0 text-primary" aria-hidden="true" />
          <div className="flex-1">
            <h2 className="font-semibold">Starting services as a participant?</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Complete our detailed NDIS intake form to share participant details, support needs and plan information for faster onboarding.
            </p>
          </div>
          <Button asChild><Link to="/refer/intakes">Complete intake form</Link></Button>
        </div>

        <section aria-labelledby="who-can-refer" className="mt-12">
          <h2 id="who-can-refer" className="text-xl font-semibold tracking-tight">Who can make a referral?</h2>
          <p className="mt-2 text-sm text-muted-foreground">We accept referrals from professionals, organisations and participants working with NDIS supports.</p>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {REFERRER_TYPES.map((r) => (
              <div key={r.title} className="rounded-lg border border-border bg-card p-5">
                <r.icon className="h-6 w-6 text-primary" aria-hidden="true" />
                <h3 className="mt-3 font-semibold">{r.title}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{r.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section aria-labelledby="referral-form" className="mt-12">
          <h2 id="referral-form" className="text-xl font-semibold tracking-tight">Referral form</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Complete the form below to refer an NDIS participant. All information is treated with strict confidentiality in accordance with privacy legislation.
          </p>
          <div className="mt-5">
            <IntakeForm config={FORM} />
          </div>
        </section>

        <section className="mt-12 flex flex-col items-start gap-3 rounded-lg border border-border bg-secondary/30 p-5 sm:flex-row sm:items-center">
          <Lock className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="flex-1">
            <h2 className="font-semibold">Need to discuss a complex referral?</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              For complex cases, or to discuss a participant&apos;s needs before making a formal referral, contact our team directly.
            </p>
          </div>
          <Button asChild variant="outline"><Link to="/contact">Contact our team</Link></Button>
        </section>
      </div>
    </PublicLayout>
  );
}
