import type { FormConfig } from "@/components/public/IntakeForm";

/** Careers "Apply" links arrive as /contact?role=<title>. The role travels with the submission as
 *  `applying_for` so the enquiry says which job it is about (before, the role was dropped). */
export function applicationForm(role: string): FormConfig {
  return {
    type: "enquiry",
    submitLabel: "Send application",
    successTitle: "Thanks — we've got your application",
    successMessage: `We'll be in touch about the ${role} role within a few business days.`,
    fields: [
      { name: "applying_for", label: "Applying for", defaultValue: role, hidden: true },
      { name: "name", label: "Your name", required: true, autoComplete: "name" },
      { name: "email", label: "Email", type: "email", required: true, autoComplete: "email" },
      { name: "phone", label: "Phone", type: "tel", autoComplete: "tel" },
      { name: "message", label: "Tell us about your experience and why this role", type: "textarea", required: true },
      { name: "resume_link", label: "Link to your résumé or LinkedIn (optional)", autoComplete: "url" },
    ],
  };
}
