// Content for the PRTCAS NDIS marketing/content pages (§3). Real text only — no baked
// image text (WCAG §10). Prices are NOT hardcoded here; the /pricing + calculator pages
// read the live PAPL catalogue. Advocacy is intentionally NOT offered (operating model
// Decision 9) so there is no advocacy service page.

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
}

export const PUBLIC_PAGES: Record<string, PageContent> = {
  "ndis/plan-budget-calculator": {
    title: "Plan budget calculator",
    description: "See your NDIS budget utilisation and burn rate.",
    eyebrow: "NDIS",
    intro: "Our plan budget calculator helps you see your spend, utilisation and burn rate by category — so you can tell early if funding will last your plan.",
    sections: [{ heading: "Coming soon", body: ["We're putting the finishing touches on the calculator. In the meantime, our team can walk you through your budget — just get in touch."] }],
    cta: { label: "Talk to us", to: "/contact" },
  },
  "knowledge-hub": {
    title: "Knowledge Hub",
    description: "Plain-language guides and articles about the NDIS.",
    eyebrow: "Help",
    intro: "Guides and articles to help you understand and make the most of your NDIS plan.",
    sections: [{ heading: "Coming soon", body: ["We're building our knowledge hub. For now, start with our NDIS guides."] }],
    cta: { label: "Understanding the NDIS", to: "/ndis" },
  },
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
      { heading: "Stay in control", bullets: ["Track spend and remaining budget by category", "See your burn rate and whether funding will last the plan", "Keep records ready for your plan review"] },
      { heading: "Try the calculator", body: ["Our plan budget calculator shows your utilisation and burn rate so you can spot early if a category will run short."] },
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
      { heading: "Compliance", bullets: ["Current worker screening for anyone delivering supports", "Valid insurances", "A signed service agreement"] },
    ],
    cta: { label: "Register as a provider", to: "/submit-a-provider" },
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
    intro: "We're building a fairer way to deliver NDIS supports. If that sounds like you, we'd love to hear from you.",
    sections: [{ heading: "Get in touch", body: ["We're always interested in qualified plan managers and support coordinators. Send us your details via our contact page."] }],
    cta: { label: "Contact us", to: "/contact" },
  },
  refer: {
    title: "Refer a participant",
    description: "Refer yourself or someone you support to Protector & Care.",
    eyebrow: "Get started",
    intro: "Referring is quick and there's no obligation. Tell us a little about the participant and we'll be in touch.",
    sections: [{ heading: "What happens next", bullets: ["We contact you within one business day", "We explain your options — plan management, coordination or self-managed", "You decide if and how to proceed"] }],
    cta: { label: "Contact us to refer", to: "/contact" },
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
  "terms-and-conditions": {
    title: "Terms and conditions",
    description: "The terms that apply to using Protector & Care services.",
    eyebrow: "Legal",
    intro: "These terms govern your use of our services and website.",
    sections: [{ heading: "Service agreements", body: ["Specific terms for plan management and coordination are set out in your individual service agreement, which you sign digitally before we begin."] }],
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
};
