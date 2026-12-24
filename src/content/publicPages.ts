// Content for the PRTCAS NDIS marketing/content pages (§3). Real text only — no baked
// image text (WCAG §10). Prices are NOT hardcoded here: the NDIS price search and plan
// budget calculator (src/pages/public/NdisPriceSearch.tsx, NdisBudgetCalculator.tsx) read
// the live PAPL catalogue. Advocacy is intentionally NOT offered (operating model
// Decision 9) so there is no advocacy service page.

import type { FormConfig } from "@/components/public/IntakeForm";

export interface PageSection {
  heading?: string;
  body?: string[];
  bullets?: string[];
}
export interface PageContent {
  title: string;
  description: string;
  eyebrow?: string;
  intro: string;
  sections: PageSection[];
  cta?: { label: string; to: string };
  coiNote?: boolean; // service pages must link the COI policy
  form?: FormConfig; // intake pages render a live form (P1 form engine)
}

export const PUBLIC_PAGES: Record<string, PageContent> = {
  "about-us": {
    title: "About us",
    description: "Protector & Care Advocacy Services — a registered NDIS provider focused on transparent plan management and coordination.",
    eyebrow: "About",
    intro: "We help NDIS participants get the most from their plans — with honesty, clear records, and genuine choice at the centre of everything we do.",
    sections: [
      { heading: "Who we are", body: ["Protector & Care Advocacy Services Pty Ltd (ABN 67 679 017 488) is a registered NDIS provider. We deliver plan management and support coordination, and connect participants with the providers who are right for them."] },
      { heading: "What we believe", body: ["Your plan is yours. Our job is to make it work harder for you, keep your funding on track, and never stand between you and your choice of provider. We hold ourselves to the NDIS Practice Standards and publish how we operate."] },
      { heading: "How we're different", bullets: ["A payment engine that can't see who provides your supports — neutrality you can verify.", "Clear monthly statements and digital service agreements you can access any time.", "Worker screening, incident and complaints processes built in, not bolted on."] },
    ],
  },
  "our-team": {
    title: "Our team",
    description: "Qualified plan managers and support coordinators behind Protector & Care.",
    eyebrow: "About",
    intro: "Our plan managers are qualified, and our coordinators are here to help you understand and use your plan — never to steer you.",
    sections: [
      { heading: "Qualified plan managers", body: ["Your funding is handled by qualified, in-house plan managers who validate every invoice against the current NDIS price limits before it's paid."] },
      { heading: "Support coordinators", body: ["Our coordinators help you find and connect with providers, and record your choices so you always have a clear trail of the options you were shown."] },
    ],
  },
  "our-partners": {
    title: "Our partners",
    description: "The providers and organisations we work alongside.",
    eyebrow: "About",
    intro: "We work with a broad network of providers so you have real choice — and we never favour any of them.",
    sections: [
      { heading: "An open network", body: ["We connect participants with registered and unregistered providers across the country. Provider selection is affiliation-blind and unranked — you see options on their merits, not on any relationship with us."] },
    ],
  },
  "services/support-coordination": {
    title: "Support Coordination",
    description: "Help to understand your plan, connect with providers, and build a support network — with your choices recorded.",
    eyebrow: "Services",
    intro: "A support coordinator helps you make sense of your plan and put it into action — connecting you with the right supports and building your confidence to direct them yourself over time.",
    sections: [
      { heading: "What's included", bullets: ["Understanding your plan and budgets", "Finding and connecting with providers that suit you", "Building and strengthening your support network", "Preparing for your plan review"] },
      { heading: "Your choice, always recorded", body: ["Before you choose a provider, we show you options — including providers outside our platform — and record what you were shown and what you decided. You can appoint any coordinator, on or off our platform, at any time. There is never an obligation to use providers we're connected with."] },
    ],
    coiNote: true,
    cta: { label: "Talk to us", to: "/contact" },
  },
  "services/plan-management": {
    title: "Plan Management",
    description: "We pay your providers, claim from the NDIA, and send you a clear monthly statement.",
    eyebrow: "Services",
    intro: "Plan management takes the admin off your plate. We pay your providers' invoices, claim from the NDIA, keep your financial records, and send you a monthly statement so you always know where your funding stands.",
    sections: [
      { heading: "What we do", bullets: ["Pay your chosen providers' invoices", "Validate every invoice line against the current NDIS price limits", "Claim from the NDIA on your behalf", "Send you a clear monthly statement with your remaining budget"] },
      { heading: "You keep full choice", body: ["Plan management is funded by the NDIS at no cost to your other budgets, and it never limits who you can use. Registered or unregistered — the choice is yours."] },
    ],
    coiNote: true,
    cta: { label: "Get started", to: "/refer" },
  },
  "services/self-managed-support": {
    title: "Self-Managed Support",
    description: "Tools and guidance to manage your own NDIS funding with confidence.",
    eyebrow: "Services",
    intro: "Self-managing gives you the most flexibility and control. We give you practical tools — including our plan budget calculator — and guidance to stay in control and in budget.",
    sections: [
      { heading: "Stay in control", bullets: ["Estimate what your supports will cost against each budget", "Check the current NDIS price limit for any support item", "Keep records ready for your plan review"] },
      { heading: "Try the calculator", body: ["Our plan budget calculator estimates what your supports will cost against each budget at the current NDIS price limits, so you can spot early if a budget will run short. Our NDIS price search shows the limit for any support item, in national, remote and very remote areas."] },
    ],
    cta: { label: "Open the calculator", to: "/ndis/plan-budget-calculator" },
  },
  ndis: {
    title: "Understanding the NDIS",
    description: "Plain-language guides to your NDIS plan — management types, support categories, budgets and reviews.",
    eyebrow: "NDIS",
    intro: "New to the NDIS, or want a refresher? These guides explain how plans work in plain language, so you can make confident decisions.",
    sections: [
      { heading: "Start here", bullets: ["Getting started with your plan", "Plan management types explained", "Support categories and flexibility", "Reviews and reassessments"] },
    ],
    cta: { label: "Getting started", to: "/ndis/getting-started" },
  },
  "ndis/getting-started": {
    title: "Getting started with the NDIS",
    description: "Your first steps after receiving an NDIS plan.",
    eyebrow: "NDIS",
    intro: "Just received your plan? Here's how to turn it into supports that help you reach your goals.",
    sections: [
      { heading: "First steps", bullets: ["Read your plan and note your budgets by category", "Decide how you'll manage your funding (self, plan-managed or NDIA-managed)", "Choose your providers", "Set up service agreements"] },
      { heading: "How we can help", body: ["We can plan-manage your funding, coordinate your supports, or simply give you the tools to self-manage. There's no cost to talk it through."] },
    ],
    cta: { label: "Talk to us", to: "/contact" },
  },
  "ndis/plan-management-types": {
    title: "Plan management types",
    description: "Self-managed, plan-managed and NDIA-managed — what each means for you.",
    eyebrow: "NDIS",
    intro: "There are three ways to manage the funding in your NDIS plan. You can mix them, and change at your next review.",
    sections: [
      { heading: "Self-managed", body: ["You manage your own funding and pay providers directly. Most flexibility, including unregistered providers, but more admin."] },
      { heading: "Plan-managed", body: ["A plan manager (like us) pays your providers and claims from the NDIA. Full choice of provider, funded by the NDIS at no cost to your other budgets."] },
      { heading: "NDIA-managed", body: ["The NDIA pays your providers directly. You can only use NDIS-registered providers."] },
    ],
  },
  "ndis/support-categories": {
    title: "Support categories",
    description: "Core, Capacity Building and Capital — and how flexible each is.",
    eyebrow: "NDIS",
    intro: "Your plan groups funding into categories. Some are flexible; some are locked to specific supports.",
    sections: [
      { heading: "Core", body: ["Everyday supports — assistance with daily activities, consumables, social and community participation, and transport. Core categories are generally flexible between one another."] },
      { heading: "Capacity Building", body: ["Building your skills and independence — support coordination, improved daily living, employment, health and wellbeing, and more. These are not flexible between categories."] },
      { heading: "Capital", body: ["Assistive technology, home modifications and Specialist Disability Accommodation. Capital funding is locked to the specific supports stated in your plan."] },
    ],
  },
  "ndis/reviews-and-reassessments": {
    title: "Reviews and reassessments",
    description: "How plan reviews work and how to prepare.",
    eyebrow: "NDIS",
    intro: "Your plan is reviewed periodically. Good preparation means your next plan reflects what you actually need.",
    sections: [
      { heading: "Prepare with evidence", bullets: ["Keep records of the supports you used and how they helped", "Note goals you've met and new ones", "Gather reports from your providers"] },
      { heading: "We can help", body: ["If we coordinate or plan-manage your supports, we help you prepare with clear records of your spend and progress."] },
    ],
  },
  faqs: {
    title: "Frequently asked questions",
    description: "Common questions about plan management, coordination and choosing providers.",
    eyebrow: "Help",
    intro: "Can't find your answer? Contact us or call the NDIS Commission on 1800 035 544.",
    sections: [
      { heading: "Does plan management cost me anything?", body: ["No. Plan management is funded by the NDIS in addition to your other supports, at no cost to them."] },
      { heading: "Can I use any provider?", body: ["Yes. If you're plan-managed or self-managed you can use registered or unregistered providers. We never limit your choice."] },
      { heading: "Can I change coordinators?", body: ["Absolutely — at any time, to any coordinator, on or off our platform. There's no obligation to use us."] },
      { heading: "How do you keep things fair?", body: ["Our payment and provider-search systems can't see who provides your supports, we publish our numbers, and we monitor for any drift. See our conflict-of-interest policy."] },
    ],
  },
  "provider-resources": {
    title: "Provider resources",
    description: "Information for providers working with Protector & Care participants.",
    eyebrow: "Providers",
    intro: "Deliver services to our participants? Here's how invoicing, compliance and payments work.",
    sections: [
      { heading: "Invoicing", body: ["Submit invoices with the correct NDIS support item number. We validate every line against the current price limit for the service date and pay promptly once approved."] },
      { heading: "Compliance", bullets: ["Current NDIS Worker Screening Check for anyone delivering supports", "National Police Check", "Certificate III or IV where the participant's needs require it", "Public liability, professional indemnity and WorkCover insurance", "Comprehensive car insurance for anyone transporting participants", "A signed service agreement", "Support workers paid at or above the SCHADS award rate"] },
      { heading: "Working under our umbrella — fee schedule", bullets: [
        "One flat platform fee of 18% on the amount claimed and paid — you receive 82%.",
        "The same rate applies to every service type: direct support, Supported Independent Living, sleepover and active-night, group and centre-based programs, and support coordination.",
        "No complexity or restrictive-practice loading — a participant with complex needs is charged at the same 18%.",
        "The same rate applies whether the support is delivered under NDIS or Support at Home.",
      ] },
      { heading: "How the umbrella fee works", bullets: [
        "We are the registered provider and lodge all NDIA/PRODA claims — you don't claim the plan-managed portion.",
        "The fee covers registration, PRODA claiming, rostering, compliance reporting, incident management, worker-screening tracking and the participant/family portal.",
        "Payment follows the PRODA cycle (typically 3–14 days): we remit your share within 7 days of receiving cleared NDIA payment, provided evidence and compliance are in order.",
        "Two-strike rule: two compliance faults in a rolling 90 days may place a hold on further remittances — released once remediated, never forfeited.",
      ] },
    ],
    cta: { label: "Contact us to register", to: "/contact" },
  },
  "participants-hub": {
    title: "Participants hub",
    description: "Everything in one place for current participants.",
    eyebrow: "Participants",
    intro: "Already with us? Sign in to view your budget, statements and providers — or use the quick links below.",
    sections: [
      { heading: "Quick links", bullets: ["View your plan budget and statements", "Request a reimbursement", "Give feedback or make a complaint", "Report an incident"] },
    ],
    cta: { label: "Sign in", to: "/login" },
  },
  careers: {
    title: "Careers",
    description: "Join a team that puts participants first.",
    eyebrow: "Company",
    intro: "We're building a fairer way to deliver NDIS and aged care supports. Explore our current openings or get in touch if you don't see the right role yet.",
    sections: [
      {
        heading: "Open roles",
        body: ["Browse the roles we have open right now — the list comes straight from our recruitment team, so a filled or closed role comes off it straight away."],
      },
      {
        heading: "Don't see a fit?",
        body: ["We're always interested in qualified plan managers, support coordinators and care professionals. Send us your details via our contact page."],
      },
    ],
    cta: { label: "View open roles", to: "/jobs/listings" },
  },
  privacy: {
    title: "Privacy policy",
    description: "How Protector & Care collects, uses and protects your personal information.",
    eyebrow: "Legal",
    intro: "We handle your personal and health information under the Privacy Act 1988 and the Australian Privacy Principles.",
    sections: [
      { heading: "What we collect", body: ["Only what we need to deliver your supports — your NDIS details, plan information, and contact details."] },
      { heading: "How we protect it", body: ["Your data is encrypted, access-controlled, and stored on Australian infrastructure. You can request access to, or correction of, your information at any time."] },
    ],
  },
  // DRAFT (board task LEG1, 24 Dec 2026): the "Using this website" and "Copying, scraping and automated access"
  // sections are written for the owner's lawyer to check before they take effect.
  "terms-and-conditions": {
    title: "Terms and conditions",
    description: "The terms that apply to using Protector & Care services and this website, including copying and automated access.",
    eyebrow: "Legal",
    intro: "These terms govern your use of our services and website.",
    sections: [
      { heading: "Service agreements", body: ["Specific terms for plan management and coordination are set out in your individual service agreement, which you sign digitally before we begin."] },
      {
        heading: "Using this website",
        body: [
          "The content of this website, including its text, guides, graphics, logos, page design and software, belongs to Protector & Care Advocacy Services Pty Ltd (ABN 67 679 017 488) or its licensors and is protected by copyright. You may view it, and print or save a copy of a page for your own personal, non-commercial use.",
          "The ProtectorCare software has its own terms of service, which apply when you sign up for or use it.",
        ],
      },
      {
        heading: "Copying, scraping and automated access",
        body: ["Unless we have agreed in writing, you must not:"],
        bullets: [
          "copy, republish, sell or distribute our content, other than for your own personal use as described above;",
          "scrape, crawl, harvest or data-mine this website with bots, scripts or other automated tools, or use its content to train a machine-learning model (search engines may index the pages our robots.txt file allows);",
          "reverse engineer, decompile or disassemble the website's software, except to the extent a law that cannot be excluded by agreement expressly allows it;",
          "frame or mirror the website, or remove any copyright or other notice from our content; or",
          "get around or interfere with any security or technical measure on the website, or overload it.",
        ],
      },
      {
        heading: "Questions",
        body: ["To ask for permission to use our content, or about these terms, contact us at legal@prtcas.com.au."],
      },
    ],
  },
  complaints: {
    title: "Complaints",
    description: "How to raise a concern or complaint, and your right to escalate.",
    eyebrow: "Help",
    intro: "We take complaints seriously and treat every one confidentially. You can raise a concern with us, and you can always escalate to the NDIS Commission.",
    sections: [
      { heading: "Raise it with us", body: ["Contact us and we'll acknowledge your complaint and work with you to resolve it. You can ask to remain confidential."] },
      { heading: "Escalate to the Commission", body: ["You can contact the NDIS Quality and Safeguards Commission at any time on 1800 035 544 or via ndiscommission.gov.au."] },
    ],
    cta: { label: "Contact us", to: "/contact" },
  },
  pricing: {
    title: "Pricing",
    description: "What our NDIS services cost — plan management and support coordination are funded by the NDIS at no cost to your other budgets.",
    eyebrow: "Pricing",
    intro: "Our core services are funded by the NDIS — you pay nothing out of pocket. Every claim we make is validated against the current NDIS price limits for the service date.",
    sections: [
      { heading: "Plan management — funded by the NDIS", body: ["When your plan includes Improved Life Choices, plan management is funded on top of your other supports. It costs you nothing out of pocket and never reduces the funding available for your services.", "We claim the NDIS standard rates — a one-off setup fee and a monthly financial-administration fee (currently $232.00 setup and $104.45 per month) — directly from your plan-management budget. These are the national price limits, and we never charge above them."] },
      { heading: "Support coordination — from your plan", body: ["Support coordination is funded from the Capacity Building — Support Coordination budget where it's included in your plan. We only ever claim the hours you've agreed to, at or below the NDIS price limit."] },
      { heading: "Self-managed tools — free", body: ["Our plan budget calculator and NDIS guides are free to use, whether or not you're a participant with us."] },
      { heading: "Price-regulated, and we prove it", body: ["We validate every invoice line against the National Disability Insurance Scheme Pricing Arrangements and Price Limits (PAPL) for the date the support was delivered. If a line exceeds the cap, we don't pay it — we query it."] },
    ],
    coiNote: true,
    cta: { label: "Refer a participant", to: "/refer" },
  },
  reimbursement: {
    title: "Request a reimbursement",
    description: "Paid for a support out of pocket? Claim it back from your plan-managed funding.",
    eyebrow: "Participants",
    intro: "If you've paid for an NDIS support yourself, we can reimburse you from your plan-managed budget once the expense is validated against your plan and the current price limits.",
    sections: [
      { heading: "What you'll need", bullets: ["A copy of the receipt or paid invoice showing the provider, date, amount and GST", "The support item or a short description of what the support was", "Your bank details for the reimbursement (kept securely)"] },
      { heading: "How long it takes", body: ["Once we have a valid receipt, reimbursements are usually processed within a few business days after the NDIA claim is approved."] },
    ],
    form: {
      type: "reimbursement",
      submitLabel: "Submit reimbursement request",
      successTitle: "Reimbursement request received",
      successMessage: "A support coordinator will review your request and, once approved, it'll be queued for payment from your plan. We'll email you if we need anything.",
      note: "Submitting doesn't pay you straight away — a support coordinator reviews and approves each request first. No money moves until then.",
      fields: [
        { name: "name", label: "Your name", required: true, autoComplete: "name" },
        { name: "email", label: "Email", type: "email", required: true, autoComplete: "email" },
        { name: "provider_paid", label: "Provider you paid", required: true },
        { name: "service_date", label: "Date of the support", type: "date" },
        { name: "amount", label: "Amount paid (AUD)", required: true, placeholder: "$0.00" },
        { name: "receipt_number", label: "Receipt / invoice number", help: "If it has one." },
        { name: "description", label: "What was the support?", type: "textarea", required: true },
      ],
    },
  },
  bills: {
    title: "Bills & invoices",
    description: "View provider invoices paid from your plan and track your remaining budget.",
    eyebrow: "Participants",
    intro: "See every invoice we've paid on your behalf, what it was for, and how much of your budget remains — all in one place.",
    sections: [
      { heading: "What you can see", bullets: ["Invoices received from your providers and their status", "What was claimed from the NDIA and when", "Your remaining budget by support category"] },
      { heading: "Statements", body: ["We send a clear monthly statement, and you can view your bills any time by signing in."] },
    ],
    cta: { label: "Sign in to view", to: "/participants-hub" },
  },
  "submit-a-provider": {
    title: "Submit a provider",
    description: "Nominate a provider you'd like to use — registered or unregistered, on or off our platform.",
    eyebrow: "Participants",
    intro: "Your choice of provider is yours. Tell us who you'd like to use and we'll set them up so we can pay their invoices from your plan — there's no requirement to use providers we're connected with.",
    sections: [
      { heading: "What we need", bullets: ["The provider's business name and ABN", "A contact email or phone number for the provider", "The supports you'd like them to deliver"] },
      { heading: "What happens next", body: ["We confirm the provider's details and insurances, set up a service agreement, and let you know when they're ready to invoice."] },
    ],
    coiNote: true,
    form: {
      type: "provider_registration",
      submitLabel: "Submit provider",
      successTitle: "Provider submitted",
      successMessage: "We'll confirm the provider's details and insurances, set up a service agreement, and let you know when they're ready to invoice.",
      fields: [
        { name: "name", label: "Your name", required: true, autoComplete: "name" },
        { name: "email", label: "Your email", type: "email", required: true, autoComplete: "email" },
        { name: "provider_name", label: "Provider's business name", required: true },
        { name: "provider_abn", label: "Provider ABN" },
        { name: "provider_contact", label: "Provider contact (email or phone)" },
        { name: "supports", label: "What supports would they deliver?", type: "textarea", required: true },
      ],
    },
  },
  feedback: {
    title: "Feedback",
    description: "Tell us how we're doing — the good and the not-so-good.",
    eyebrow: "Help",
    intro: "Your feedback helps us improve. Share a compliment, a suggestion, or a concern — we read every piece of it.",
    sections: [
      { heading: "Prefer to make a formal complaint?", body: ["If your feedback is a complaint, you can mark it below — you can raise it confidentially, and escalate to the NDIS Commission on 1800 035 544 at any time."] },
    ],
    form: {
      type: "feedback",
      submitLabel: "Send feedback",
      successTitle: "Thanks for your feedback",
      successMessage: "We read every piece of feedback. If you asked us to follow up, we'll be in touch.",
      fields: [
        { name: "feedback_type", label: "Type", type: "select", required: true, placeholder: "Choose one…", options: [
          { value: "compliment", label: "Compliment" },
          { value: "feedback", label: "Feedback / suggestion" },
          { value: "complaint", label: "Complaint" },
        ] },
        { name: "name", label: "Your name" },
        { name: "email", label: "Email", type: "email", autoComplete: "email", help: "So we can follow up, if you'd like." },
        { name: "phone", label: "Phone", type: "tel" },
        { name: "involvement", label: "You are a…", type: "select", placeholder: "Choose one…", options: [
          { value: "participant", label: "Participant" },
          { value: "family_or_carer", label: "Family member or carer" },
          { value: "provider", label: "Provider" },
          { value: "worker", label: "Worker" },
          { value: "member_of_public", label: "Member of the public" },
          { value: "other", label: "Other" },
        ] },
        { name: "message", label: "Your feedback", type: "textarea", required: true },
        { name: "confidential", label: "Please keep my feedback confidential", type: "checkbox" },
      ],
    },
  },
  "privacy-complaints": {
    title: "Privacy complaints",
    description: "How to raise a concern about how we handled your personal or health information.",
    eyebrow: "Legal",
    intro: "If you think we've mishandled your personal or health information, you can make a privacy complaint. We handle information under the Privacy Act 1988 and the Australian Privacy Principles.",
    sections: [
      { heading: "Raise it with us first", body: ["Contact us describing your concern. We'll investigate and respond, usually within 30 days."] },
      { heading: "Escalate to the OAIC", body: ["If you're not satisfied with our response, you can complain to the Office of the Australian Information Commissioner (OAIC) at oaic.gov.au or on 1300 363 992."] },
    ],
    form: {
      type: "privacy_complaint",
      submitLabel: "Submit privacy complaint",
      successTitle: "Privacy complaint received",
      successMessage: "We'll investigate and respond, usually within 30 days. If you'd prefer to escalate, you can contact the OAIC at any time.",
      fields: [
        { name: "name", label: "Your name", required: true, autoComplete: "name" },
        { name: "email", label: "Email", type: "email", required: true, autoComplete: "email" },
        { name: "description", label: "What happened?", type: "textarea", required: true },
      ],
    },
  },
  incidents: {
    title: "Report an incident",
    description: "Report a safety incident involving a participant or support.",
    eyebrow: "Safety",
    intro: "If someone is in immediate danger, call 000. For non-emergencies, tell us about an incident so we can respond and, where required, notify the NDIS Commission.",
    sections: [
      { heading: "When to report", bullets: ["Injury or harm to a participant", "Abuse, neglect or exploitation", "A serious near-miss or unsafe practice", "Use of a restrictive practice"] },
      { heading: "What we do", body: ["We record the incident, respond to keep people safe, and make any reportable-incident notification the NDIS Commission requires. You can ask to remain confidential."] },
    ],
    form: {
      type: "incident",
      submitLabel: "Report incident",
      successTitle: "Incident reported",
      successMessage: "Thank you — a manager has been notified and will follow up. If anyone is in immediate danger, call 000 now.",
      note: "If someone is in immediate danger, call 000. This form is for non-emergency reporting.",
      fields: [
        { name: "name", label: "Your name", required: true, autoComplete: "name" },
        { name: "email", label: "Email", type: "email", required: true, autoComplete: "email" },
        { name: "phone", label: "Phone", type: "tel" },
        { name: "participant_name", label: "Person involved (if known)" },
        { name: "when", label: "When did it happen?", type: "date" },
        { name: "description", label: "What happened?", type: "textarea", required: true },
      ],
    },
  },
  "plan-review": {
    title: "Plan review support",
    description: "Get ready for your NDIS plan review or reassessment with clear evidence.",
    eyebrow: "Participants",
    intro: "A good plan review reflects what you actually need. We help you prepare with clear records of your spend, the supports you used, and the goals you've worked toward.",
    sections: [
      { heading: "How we help you prepare", bullets: ["A summary of your funding use by category", "A record of the supports you used and how they helped", "Notes on goals met and new goals for the next plan"] },
      { heading: "On the day", body: ["If we coordinate or plan-manage your supports, we can help you talk through your evidence so your next plan fits your life."] },
    ],
    cta: { label: "Apply for a plan review", to: "/request-plan-review" },
  },
  whistleblower: {
    title: "Whistleblower disclosures",
    description: "Make a protected disclosure about serious wrongdoing, confidentially.",
    eyebrow: "Governance",
    intro: "If you know about serious wrongdoing — fraud, corruption, or conduct that endangers people — you can make a protected disclosure. We treat disclosures confidentially and protect people who speak up from reprisal.",
    sections: [
      { heading: "What you can disclose", bullets: ["Fraud, theft or misuse of NDIS or company funds", "Conduct that endangers a participant's health or safety", "Serious breaches of law or our code of conduct"] },
      { heading: "How you're protected", body: ["You can disclose confidentially, and we do not tolerate victimisation of anyone who makes a genuine disclosure. Serious matters may also be reported to the NDIS Commission or the police."] },
    ],
    form: {
      type: "whistleblower",
      submitLabel: "Make a disclosure",
      successTitle: "Disclosure received",
      successMessage: "Thank you. Your disclosure has been recorded and will be handled confidentially by an appropriate officer.",
      note: "You may leave your name and email blank to disclose anonymously — but we can't update you on an anonymous disclosure.",
      fields: [
        { name: "name", label: "Your name (optional)", autoComplete: "name" },
        { name: "email", label: "Email (optional)", type: "email", autoComplete: "email" },
        { name: "disclosure", label: "What would you like to disclose?", type: "textarea", required: true },
        { name: "confidential", label: "Keep my identity confidential", type: "checkbox" },
      ],
    },
  },
  "provider-invoice": {
    title: "Submit an invoice",
    description: "For providers: how to invoice Protector & Care for supports delivered to our participants.",
    eyebrow: "Providers",
    intro: "Deliver supports to one of our participants? Send us your invoice with the correct NDIS support item and we'll validate it against the current price limit and pay promptly once approved.",
    sections: [
      { heading: "What your invoice needs", bullets: ["Your business name, ABN and the participant's name", "The NDIS support item number for each line", "Service date, quantity, unit price and total (with GST treatment)", "Your bank details for payment"] },
      { heading: "How we handle it", body: ["We validate every line against the NDIS price limit for the service date, claim from the NDIA, and pay you once approved. If a line is over the cap or missing detail, we'll query it rather than reject it."] },
    ],
    form: {
      type: "provider_invoice",
      submitLabel: "Submit invoice details",
      successTitle: "Invoice details received",
      successMessage: "A support coordinator will review your invoice and, once approved, it'll be queued for payment. We'll be in touch if a line needs clarifying.",
      attachmentFailedMessage: "Your invoice details were received, but the invoice file didn't upload. Please email it to hello@prtcas.com.au quoting your invoice number.",
      fields: [
        { name: "provider_name", label: "Your business name", required: true },
        { name: "abn", label: "ABN", required: true },
        { name: "email", label: "Your email", type: "email", required: true, autoComplete: "email" },
        { name: "participant_name", label: "Participant name", required: true },
        { name: "invoice_number", label: "Invoice number" },
        { name: "service_date", label: "Service date", type: "date" },
        { name: "amount", label: "Invoice total (AUD)", placeholder: "$0.00" },
        { name: "item_number", label: "NDIS support item number" },
        { name: "notes", label: "Line items / description", type: "textarea", required: true },
        { name: "invoice_file", label: "Invoice (PDF or image)", type: "file", required: true, accept: ".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp,application/pdf,image/*", help: "PDF, Word or image, up to 10MB. It's virus-scanned before our team opens it." },
      ],
    },
  },
};
