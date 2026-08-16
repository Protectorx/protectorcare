import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { IntakeForm, type FormConfig } from "@/components/public/IntakeForm";
import { ShieldAlert } from "lucide-react";

const SITE = "https://prtcas.com.au";

/**
 * Privacy complaints — a real form, at last.
 *
 * This route existed in the navigation and the sitemap but redirected to /complaints, which files a
 * generic `feedback` row. A complaint about the handling of personal information has obligations a
 * feedback item does not: acknowledgement, a response deadline, and a route to the OAIC. Filing it
 * as feedback lost all three.
 *
 * Submissions land in form_submissions as `privacy_complaint` — a value that has been in the
 * form_type enum since the form engine was built and was unreachable from any UI — and a database
 * trigger bridges each one into public.privacy_complaints, where the statutory clocks start.
 */
const FORM: FormConfig = {
  type: "privacy_complaint",
  submitLabel: "Lodge privacy complaint",
  successTitle: "Your privacy complaint has been lodged",
  successMessage:
    "We have recorded your complaint and started our response clock. We will acknowledge it in writing, " +
    "investigate, and write to you with the outcome. If you are not satisfied with how we handle it, you " +
    "can take your complaint to the Office of the Australian Information Commissioner.",
  note:
    "You can lodge anonymously by leaving your contact details blank, though we will not be able to write " +
    "back to you with an outcome. You may also complain directly to the OAIC (1300 363 992, oaic.gov.au). " +
    "Making a privacy complaint will never affect your access to supports.",
  fields: [
    {
      name: "acting_for_individual", label: "Who is this about?", type: "select",
      placeholder: "Select…",
      options: [
        { value: "no", label: "My own personal information" },
        { value: "yes", label: "Someone else's, and I am authorised to act for them" },
      ],
    },
    { name: "name", label: "Your name", placeholder: "Leave blank to stay anonymous" },
    { name: "email", label: "Email", type: "email", placeholder: "So we can send you the outcome" },
    { name: "phone", label: "Phone", placeholder: "Optional" },
    {
      name: "what_happened", label: "What happened?", type: "textarea", required: true,
      placeholder: "Tell us what was done with the information, and by whom if you know",
    },
    {
      name: "information_involved", label: "What information was involved?", type: "textarea",
      placeholder: "For example: health information, contact details, plan or funding details",
    },
    { name: "occurred_on", label: "When did it happen?", type: "date" },
    {
      name: "desired_outcome", label: "What outcome are you looking for?", type: "textarea",
      placeholder: "For example: an apology, a correction, confirmation it will not happen again",
    },
  ],
};

export default function PrivacyComplaintsPage() {
  return (
    <PublicLayout>
      <Helmet>
        <title>Privacy complaints — Protector &amp; Care</title>
        <meta
          name="description"
          content="Complain about how Protector & Care has handled your personal information. We acknowledge every privacy complaint and respond in writing."
        />
        <link rel="canonical" href={`${SITE}/privacy-complaints`} />
      </Helmet>

      <div className="mx-auto max-w-3xl px-4 py-10">
        <div className="mb-6 flex items-start gap-3">
          <ShieldAlert className="mt-1 h-6 w-6 shrink-0 text-muted-foreground" />
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">Privacy complaints</h1>
            <p className="mt-2 text-muted-foreground">
              If you think we have mishandled your personal information — collected it unfairly, used
              it for something you did not agree to, disclosed it to someone who should not have it,
              or refused you access to it — you can complain here.
            </p>
          </div>
        </div>

        <div className="mb-6 rounded-md border bg-muted/40 p-4 text-sm">
          <p className="font-medium">What happens next</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>We record your complaint and give it a reference.</li>
            <li>We acknowledge it in writing.</li>
            <li>We investigate and write to you with the outcome.</li>
            <li>
              If you are unhappy with our response, you can take it to the Office of the Australian
              Information Commissioner at <span className="font-mono">oaic.gov.au</span>.
            </li>
          </ol>
        </div>

        <IntakeForm config={FORM} />
      </div>
    </PublicLayout>
  );
}
