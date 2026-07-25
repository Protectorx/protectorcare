import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { IntakeForm, type FormConfig } from "@/components/public/IntakeForm";
import { EyeOff, Lock } from "lucide-react";

const SITE = "https://prtcas.com.au";

// Public whistleblower disclosure → form_type 'whistleblower' in form_submissions.
// Anonymous by design: all contact fields optional; the substantive field is 'disclosure'.
const FORM: FormConfig = {
  type: "whistleblower",
  submitLabel: "Submit disclosure",
  successTitle: "Your disclosure has been received",
  successMessage:
    "Thank you for speaking up. Your disclosure is treated as confidential and will be assessed by an authorised officer. If you provided contact details, we may reach out; if not, your anonymity is preserved.",
  note:
    "You may submit this disclosure completely anonymously — leave every contact field blank. Protected disclosures are handled confidentially, and victimising or detrimental conduct against a discloser is prohibited.",
  fields: [
    { name: "concern_type", label: "What does your concern relate to?", type: "select", placeholder: "Select…", options: [
      { value: "fraud_financial", label: "Fraud or financial misconduct" }, { value: "abuse_neglect", label: "Abuse, neglect or exploitation of a participant" },
      { value: "safety", label: "Serious safety risk" }, { value: "corruption", label: "Corruption or conflict of interest" },
      { value: "privacy", label: "Privacy or data misuse" }, { value: "unlawful", label: "Other unlawful or unethical conduct" } ] },
    { name: "disclosure", label: "Your disclosure", type: "textarea", required: true, placeholder: "Describe your concern in as much detail as you can: what is happening, who is involved, and when/where it occurs…" },
    { name: "persons_involved", label: "Person(s) or area involved (optional)", placeholder: "Names, roles or team" },
    { name: "when_occurred", label: "When did/does this occur? (optional)", placeholder: "e.g. ongoing since June, or a specific date" },
    { name: "evidence_note", label: "Any supporting evidence? (optional)", type: "textarea", placeholder: "Describe any documents or evidence — do not attach sensitive files here; we'll arrange secure handover if needed." },
    { name: "name", label: "Your name (optional)", placeholder: "Leave blank to stay anonymous", autoComplete: "name" },
    { name: "email", label: "Email (optional)", type: "email", placeholder: "Only if you want us to be able to contact you", autoComplete: "email" },
    { name: "phone", label: "Phone (optional)", type: "tel", placeholder: "Optional", autoComplete: "tel" },
  ],
};

export default function WhistleblowerPage() {
  return (
    <PublicLayout>
      <Helmet>
        <title>Whistleblower Disclosure — Protector &amp; Care</title>
        <meta name="description" content="Make a confidential or anonymous protected disclosure to Protector & Care. Report fraud, abuse, safety risks or misconduct. Disclosers are protected from detriment." />
        <link rel="canonical" href={`${SITE}/whistleblower`} />
      </Helmet>
      <div className="mx-auto max-w-3xl px-4 py-14">
        <header className="max-w-2xl">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Speak up, safely</p>
          <h1 className="mt-2 flex items-center gap-2 text-3xl font-bold tracking-tight sm:text-4xl"><EyeOff className="h-8 w-8 text-primary" /> Whistleblower disclosure</h1>
          <p className="mt-4 text-lg leading-relaxed text-foreground/80">
            If you know of serious wrongdoing — fraud, abuse, a safety risk or misconduct — you can report it here. You may do so anonymously, and you are protected: it is against our policy and the law to victimise anyone who makes a protected disclosure.
          </p>
        </header>
        <div className="mt-6 flex items-start gap-3 rounded-lg border border-border bg-secondary/30 p-4 text-sm">
          <Lock className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>To stay anonymous, leave your name, email and phone blank. We can't identify you from the form alone.</span>
        </div>
        <div className="mt-8"><IntakeForm config={FORM} /></div>
      </div>
    </PublicLayout>
  );
}
