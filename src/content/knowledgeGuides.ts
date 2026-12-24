// The Knowledge Hub's own guides (/knowledge): plain-English explanations of NDIS and aged care rules, written by us.
//
// Rules for this file:
// - Every fact comes from a primary source (the NDIA, the NDIS Quality and Safeguards Commission, the Department of
//   Health, Disability and Ageing), listed in the guide's `sources` with the page's own "last updated" date and the
//   day we checked it. Re-check a guide whenever its source page changes, and move `reviewed` forward.
// - Our own words only: summarise, never copy the source's text.
// - General information, not advice: each guide page says so and links to the sources.
// - Amounts that are indexed (budgets, caps) are given only with their "as at" date, or left to the source page.
// - No emoji.
//
// Guides published as database articles (KnowledgeHubAdmin) still appear on /knowledge below these; a slug here takes
// precedence over an article with the same slug.

export type Audience = "participants" | "families" | "providers" | "older-people";
export type Topic =
  | "claiming" | "funding" | "invoices" | "plan-management" | "pricing" | "support-at-home" | "rights" | "complaints";
export type Program = "ndis" | "aged-care";

export interface GuideSource {
  title: string;
  publisher: "NDIA" | "NDIS Quality and Safeguards Commission" | "Department of Health, Disability and Ageing";
  url: string;
  /** The page's own "last updated" date (YYYY-MM-DD). */
  updated: string;
  /** The day we read it (YYYY-MM-DD). */
  checked: string;
}

export interface GuideSection {
  heading: string;
  body?: string[];
  bullets?: string[];
}

export interface Guide {
  slug: string;
  title: string;
  /** One or two sentences for the index card and the page description. */
  summary: string;
  program: Program;
  audiences: Audience[];
  topics: Topic[];
  /** When we last checked the whole guide against its sources (YYYY-MM-DD). */
  reviewed: string;
  sections: GuideSection[];
  sources: GuideSource[];
}

/** A dated change, shown as a card on /knowledge, newest first. */
export interface KnowledgeChange {
  /** The date the change took (or takes) effect (YYYY-MM-DD). */
  effective: string;
  title: string;
  summary: string;
  guide: string;
  program: Program;
}

export const AUDIENCE_LABELS: Record<Audience, string> = {
  participants: "NDIS participants",
  families: "Families and carers",
  providers: "Providers",
  "older-people": "Older people",
};

/** The audience inside a sentence ("For NDIS participants, families and carers"). */
export const AUDIENCE_PHRASES: Record<Audience, string> = {
  participants: "NDIS participants",
  families: "families and carers",
  providers: "providers",
  "older-people": "older people",
};

export const TOPIC_LABELS: Record<Topic, string> = {
  claiming: "Claiming",
  funding: "Funding and budgets",
  invoices: "Invoices and records",
  "plan-management": "Managing a plan",
  pricing: "Prices",
  "support-at-home": "Support at Home",
  rights: "Rights",
  complaints: "Complaints",
};

export const PROGRAM_LABELS: Record<Program, string> = { ndis: "NDIS", "aged-care": "Aged care" };

const CHECKED = "2026-12-23";

const SRC = {
  ndia90day: {
    title: "New 90-day claiming timeframe starts 1 December 2026", publisher: "NDIA",
    url: "https://www.ndis.gov.au/news/11764-new-90-day-claiming-timeframe-starts-1-december-2026", updated: "2026-12-11", checked: CHECKED,
  },
  ndiaGettingPaid: {
    title: "Guide to getting paid", publisher: "NDIA",
    url: "https://www.ndis.gov.au/providers/pricing-and-payments/payments/guide-getting-paid", updated: "2026-12-09", checked: CHECKED,
  },
  ndiaFunding: {
    title: "What is NDIS funding", publisher: "NDIA",
    url: "https://www.ndis.gov.au/participants/using-your-funding/understanding-your-ndis-funding/what-ndis-funding", updated: "2026-12-10", checked: CHECKED,
  },
  ndiaRecords: {
    title: "What are the record keeping requirements", publisher: "NDIA",
    url: "https://www.ndis.gov.au/providers/working-provider/working-ndis/what-are-record-keeping-requirements", updated: "2026-12-02", checked: CHECKED,
  },
  ndiaOptions: {
    title: "Guide to your management options", publisher: "NDIA",
    url: "https://www.ndis.gov.au/participants/using-your-funding/your-management-options/guide-your-management-options", updated: "2026-11-30", checked: CHECKED,
  },
  ndiaSelf: {
    title: "What is self-managed funding", publisher: "NDIA",
    url: "https://www.ndis.gov.au/participants/using-your-funding/your-management-options/what-self-managed-funding", updated: "2026-12-10", checked: CHECKED,
  },
  ndiaPlanManaged: {
    title: "What is plan-managed funding", publisher: "NDIA",
    url: "https://www.ndis.gov.au/participants/using-your-funding/your-management-options/what-plan-managed-funding", updated: "2026-10-09", checked: CHECKED,
  },
  ndiaPricing2027: {
    title: "Pricing changes to improve quality and accountability in the NDIS", publisher: "NDIA",
    url: "https://www.ndis.gov.au/news/11789-pricing-changes-improve-quality-and-accountability-ndis", updated: "2026-12-21", checked: CHECKED,
  },
  commissionPricing: {
    title: "Registration-based pricing differentiation", publisher: "NDIS Quality and Safeguards Commission",
    url: "https://www.ndiscommission.gov.au/provider-registration/about-registration/registration-based-pricing-differentiation", updated: "2026-12-17", checked: CHECKED,
  },
  commissionComplaints: {
    title: "Report an issue or make a complaint about a provider or worker", publisher: "NDIS Quality and Safeguards Commission",
    url: "https://www.ndiscommission.gov.au/complaints/report", updated: "2026-10-28", checked: CHECKED,
  },
  sahClassifications: {
    title: "Funding classifications for Support at Home", publisher: "Department of Health, Disability and Ageing",
    url: "https://www.health.gov.au/our-work/support-at-home/funding-for-support-at-home/funding-classifications-for-support-at-home", updated: "2026-10-06", checked: CHECKED,
  },
  sahContributions: {
    title: "Support at Home participant contributions", publisher: "Department of Health, Disability and Ageing",
    url: "https://www.health.gov.au/our-work/support-at-home/charging-for-support-at-home-services/support-at-home-participant-contributions", updated: "2026-10-01", checked: CHECKED,
  },
  sahPersonalCare: {
    title: "Personal care contribution change", publisher: "Department of Health, Disability and Ageing",
    url: "https://www.health.gov.au/support-at-home/personal-care-contributions", updated: "2026-08-21", checked: CHECKED,
  },
  actAbout: {
    title: "About the new rights-based Aged Care Act", publisher: "Department of Health, Disability and Ageing",
    url: "https://www.health.gov.au/our-work/aged-care-act/about", updated: "2025-10-31", checked: CHECKED,
  },
  actMeans: {
    title: "What the new Aged Care Act means for you", publisher: "Department of Health, Disability and Ageing",
    url: "https://www.health.gov.au/our-work/aged-care-act/about/what-it-means", updated: "2025-10-31", checked: CHECKED,
  },
} satisfies Record<string, GuideSource>;

export const GUIDES: Guide[] = [
  {
    slug: "ndis-90-day-claiming",
    title: "NDIS claims must be made within 90 days",
    summary: "Since 1 December 2026 a support has to be claimed within 90 days of the day it was delivered. What that means for providers, plan managers and participants.",
    program: "ndis", audiences: ["providers", "participants", "families"], topics: ["claiming"], reviewed: CHECKED,
    sections: [
      {
        heading: "The rule",
        body: [
          "From 1 December 2026, a claim for an NDIS support has to reach the NDIA within 90 days of the date the support was delivered. A claim made later is not paid unless there were exceptional circumstances.",
          "This applies however the funding is managed: a provider claiming NDIA-managed funding, a plan manager claiming for a plan-managed participant, and participants who self-manage.",
        ],
      },
      {
        heading: "What providers should do",
        bullets: [
          "Claim, or send your invoice, soon after the support is delivered. If you invoice a plan manager or a self-managing participant, send it early enough for them to pay and claim inside the 90 days.",
          "Use the real date of the support. Changing a service date so that a late claim fits inside the window is not allowed.",
          "Keep the records that show the support was delivered. The NDIA may ask for evidence before it pays, particularly for older claims.",
          "Set up your systems so you can see which deliveries are getting close to 90 days without a claim.",
        ],
      },
      {
        heading: "What plan managers should do",
        bullets: [
          "Check each claim before it goes to the NDIA, including that the participant received the support and that it fits their plan and the funding available.",
          "Sort out missing or wrong invoice details with the provider quickly. Holding invoices or delaying approvals can mean a claim is not paid.",
        ],
      },
      {
        heading: "When a claim is late for a good reason",
        body: [
          "If exceptional circumstances stop you claiming in time, lodge a Claim and Payment Enquiry with the NDIA as soon as you can, explain what happened and include evidence. The NDIA looks at each one separately, and lodging one does not guarantee payment.",
        ],
      },
      {
        heading: "Funding periods and the 90 days",
        body: [
          "A participant and their provider can agree to claim a support from the next funding period. The claim still has to be made within 90 days of the support. See our guide to funding periods.",
        ],
      },
    ],
    sources: [SRC.ndia90day, SRC.ndiaGettingPaid, SRC.ndiaFunding],
  },
  {
    slug: "ndis-funding-periods",
    title: "How NDIS funding periods work",
    summary: "Newer NDIS plans release each part of the funding in instalments, usually every 3 months. How rollover works and what happens if a period runs out.",
    program: "ndis", audiences: ["participants", "families", "providers"], topics: ["funding"], reviewed: CHECKED,
    sections: [
      {
        heading: "What a funding period is",
        body: [
          "A newer NDIS plan shows a total amount, the amount for each funding component (core, capacity building, capital or recurring supports) and the funding periods. Each component's money is made available in instalments over the life of the plan. Each instalment covers a funding period, which is usually 3 months.",
          "Funding periods change when you can use the money, not how much you have. The plan total stays the same.",
        ],
      },
      {
        heading: "If you do not spend it all",
        body: [
          "Anything left at the end of a funding period rolls over into the next period of the same plan. It does not carry over into a new plan.",
        ],
      },
      {
        heading: "If a period runs out",
        body: [
          "When a period's money is used up, no more claims can be paid from it until the next period starts.",
          "You can agree with a provider to claim a support from the next period instead. That only works if there is enough funding left for that period and the rest of the plan, and the provider agrees to wait for payment. The claim must still be made within 90 days of the support.",
          "Claiming from a later period leaves less for that period, so review your service agreements and schedules with your providers to make the funding last to the end of the plan.",
        ],
      },
      {
        heading: "Things to keep in mind",
        bullets: [
          "Each funding component has its own funding periods.",
          "You cannot claim more than the plan's total funding. Supports that are not funded may need to be paid for yourself.",
          "You can see your funding and claims in the participant portals and the my NDIS app.",
        ],
      },
    ],
    sources: [SRC.ndiaFunding],
  },
  {
    slug: "ndis-invoice-checklist",
    title: "What an NDIS invoice needs to show",
    summary: "The details the NDIA expects on a provider's invoice, and on the records behind it, so a plan manager or participant can pay and claim it.",
    program: "ndis", audiences: ["providers"], topics: ["invoices", "claiming"], reviewed: CHECKED,
    sections: [
      {
        heading: "On every record",
        body: ["The NDIA's minimum details for any record of a support are:"],
        bullets: [
          "the participant's name and NDIS number",
          "the date or dates the support was delivered",
          "how much was delivered (quantity or hours) and the amount",
          "the type of support",
        ],
      },
      {
        heading: "On the invoice as well",
        body: ["Give the participant an invoice after you deliver a support. As well as the details above, it needs:"],
        bullets: [
          "your business name and ABN (if you are exempt from having an ABN, a plan manager needs the ATO's statement by a supplier form instead)",
          "the participant's address (with the postcode for specialist disability accommodation)",
          "the support item number from the NDIS support catalogue, and the claim type",
          "the invoice total, and the GST component if any (most NDIS supports are GST-free)",
          "for plan managers only: the ABN of the provider who delivered the support",
        ],
      },
      {
        heading: "Good practice",
        bullets: [
          "One participant per invoice. An invoice can list several supports for that participant.",
          "Send it promptly: claims must be made within 90 days of the support.",
          "Keep the records behind it (support logs, rosters for group activities, case notes, service agreements). The NDIA can review claims against them, and money may have to be repaid if the records do not support a claim.",
        ],
      },
      {
        heading: "Where the invoice goes",
        bullets: [
          "Plan-managed: to the participant's plan manager, who pays you and claims from the plan.",
          "Self-managed: to the participant, who pays you and claims through the participant portal.",
          "NDIA-managed: you make the payment request yourself in the NDIA's myplace provider portal, once you are recorded as a my provider for the participant.",
        ],
      },
    ],
    sources: [SRC.ndiaRecords, SRC.ndiaGettingPaid, SRC.ndia90day],
  },
  {
    slug: "ndis-management-options",
    title: "Three ways to manage NDIS funding",
    summary: "Self-managed, plan-managed or NDIA-managed: who pays your providers and keeps the records in each, and how to mix or change them.",
    program: "ndis", audiences: ["participants", "families"], topics: ["plan-management"], reviewed: CHECKED,
    sections: [
      {
        heading: "The three options",
        bullets: [
          "Self-managed: you, your nominee or child representative pay providers and keep the financial records. This gives the most flexibility.",
          "Plan-managed: a registered plan manager pays your providers and keeps the records for you. Funding to pay the plan manager is added to your plan, separate from your other supports.",
          "NDIA-managed (also called agency-managed): the NDIA pays your providers and keeps the records.",
        ],
      },
      {
        heading: "Mixing and changing",
        body: [
          "Your whole plan can be managed one way, or different parts can be managed differently. For example, your core supports could be self-managed while capital supports are NDIA-managed.",
          "You can ask to change how your plan is managed at any time. You do not have to wait for a new plan.",
        ],
      },
      {
        heading: "Whichever option you choose",
        bullets: [
          "Funding can only be spent on NDIS supports that fit your plan.",
          "You are responsible for checking that what is paid for matches your plan. You can see the claims against your plan in the participant portals and the my NDIS app.",
          "If you think there is a mistake by you, a provider or a plan manager, call the NDIA on 1800 800 110.",
        ],
      },
      {
        heading: "Choosing",
        body: [
          "Your planner will talk through the options and any risks at your plan meeting. Our guides to plan management and self-management cover each in more detail.",
        ],
      },
    ],
    sources: [SRC.ndiaOptions, SRC.ndiaPlanManaged, SRC.ndiaSelf],
  },
  {
    slug: "ndis-plan-management",
    title: "What a plan manager does, and what stays with you",
    summary: "A plan manager pays your providers and keeps the records, and you still choose your providers. What each side is responsible for.",
    program: "ndis", audiences: ["participants", "families"], topics: ["plan-management"], reviewed: CHECKED,
    sections: [
      {
        heading: "What a plan manager does",
        bullets: [
          "keeps the records of your supports, such as invoices and receipts",
          "pays your providers from your plan through the NDIS portals",
          "reports to you on how your funding is being spent",
          "can help you build the skills and confidence to manage your funding",
        ],
      },
      {
        heading: "Your choices stay yours",
        body: [
          "Having a plan manager does not narrow who you can use. You can still choose your own providers, registered or unregistered.",
          "A plan manager must be registered with the NDIS Quality and Safeguards Commission and recorded as a my provider for your plan. You decide what they can see about you and your plan in the provider portals.",
        ],
      },
      {
        heading: "What you are still responsible for",
        bullets: [
          "knowing how much you have spent, and only buying supports that fit your plan",
          "choosing your providers, including the plan manager",
          "approving claims",
          "making a service agreement with your plan manager",
          "raising problems with your plan manager if you are unhappy with their service",
        ],
      },
      {
        heading: "Getting a plan manager",
        body: [
          "Tell your planner at your plan meeting, or ask your my NDIS contact at any time during your plan. The NDIA can add funding to pay for plan management.",
        ],
      },
    ],
    sources: [SRC.ndiaPlanManaged, SRC.ndiaOptions],
  },
  {
    slug: "ndis-self-management",
    title: "Self-managing NDIS funding: what you take on",
    summary: "Self-management gives the most choice, including unregistered providers and negotiated prices. Here is what it involves and when it is not available.",
    program: "ndis", audiences: ["participants", "families"], topics: ["plan-management", "invoices"], reviewed: CHECKED,
    sections: [
      {
        heading: "What you gain",
        bullets: [
          "choosing your supports, who delivers them and how",
          "using registered or unregistered providers",
          "negotiating what you pay",
          "employing or contracting your own staff",
        ],
      },
      {
        heading: "What you take on",
        bullets: [
          "paying your providers, contractors and staff yourself (the NDIA cannot pay them for you)",
          "making your funding last for the whole plan and spending it in line with the plan",
          "making clear agreements with providers and deciding what to pay",
          "claiming and paying on time, and keeping invoices and receipts as evidence",
          "showing how you used the funding towards your goals when the plan ends, and telling the NDIA if your situation changes",
        ],
      },
      {
        heading: "Part or all of your plan",
        body: [
          "You can self-manage all of your funding or only part of it, for example your core supports, with the rest plan-managed or NDIA-managed. A nominee or child representative can self-manage on your behalf. You can ask to change at any time, usually without a full plan reassessment.",
        ],
      },
      {
        heading: "When self-management is not available",
        body: [
          "The NDIA will not allow self-management if the person is an insolvent under administration, has been convicted of fraud or dishonesty or of an offence punishable by 2 or more years in prison, or if it judges that self-managing would be an unreasonable risk or that the funding would not be spent in line with the plan. The same tests apply to a nominee or child representative.",
        ],
      },
    ],
    sources: [SRC.ndiaSelf, SRC.ndiaOptions],
  },
  {
    slug: "ndis-unregistered-price-limits-2027",
    title: "Lower NDIS price limits for unregistered providers from 1 January 2027",
    summary: "From 1 January 2027 some daily living and community participation supports have lower price limits when the provider is not registered for them.",
    program: "ndis", audiences: ["providers", "participants", "families"], topics: ["pricing"], reviewed: CHECKED,
    sections: [
      {
        heading: "What changes",
        bullets: [
          "Some social, economic and community participation supports: 20% lower for providers not registered with the NDIS Quality and Safeguards Commission.",
          "Some assistance with daily life supports: 6% lower for those providers.",
          "Registered providers' price limits do not change.",
        ],
      },
      {
        heading: "What is not affected",
        body: [
          "Supported Independent Living, disability-related nursing, therapy supports, home and yard maintenance, and group-based community participation supports keep their current price limits.",
        ],
      },
      {
        heading: "Registration is per registration group",
        body: [
          "A provider gets the registered price limit only when it is registered for the registration group that covers the support it delivers. A registered provider delivering a support outside its registration is treated as unregistered for that support.",
          "Where an unregistered person or business delivers under another provider's registration (brokerage or facilitation), the registered provider must make the claim, and needs the relevant registration group to claim the registered price.",
          "Providers registered only as a digital platform provider cannot claim the registered prices for these supports.",
        ],
      },
      {
        heading: "Also worth knowing",
        bullets: [
          "The Commission says unregistered providers' price limits for these supports (and for independent daily living skills) will not be indexed each year until 30 June 2030.",
          "The Commission is prioritising registration applications that include the affected registration groups.",
          "The NDIA has published a draft pricing schedule listing the affected items and their amounts from 1 January 2027.",
        ],
      },
      {
        heading: "For participants",
        body: [
          "The lower price limits apply to providers who are not registered for the support they deliver. If you are unsure, ask your providers whether they are registered with the NDIS Quality and Safeguards Commission for the supports they deliver to you.",
        ],
      },
    ],
    sources: [SRC.ndiaPricing2027, SRC.commissionPricing],
  },
  {
    slug: "ndis-raising-a-concern",
    title: "Raising a concern about an NDIS provider or worker",
    summary: "When to talk to the provider, when to go to the NDIS Quality and Safeguards Commission, and what the Commission can and cannot help with.",
    program: "ndis", audiences: ["participants", "families"], topics: ["complaints", "rights"], reviewed: CHECKED,
    sections: [
      {
        heading: "In an emergency",
        body: [
          "If someone's life is at risk, or a person with disability could be seriously hurt, call 000. If harm could happen soon but it is not an emergency, call the Commission straight away on 1800 035 544.",
        ],
      },
      {
        heading: "Start with the provider, if you are comfortable to",
        body: [
          "Many concerns are fixed quickest by raising them with the provider. Providers must make it safe to raise a concern, deal with it quickly and properly, never threaten you for raising it, and help you report it to the Commission when that is needed.",
        ],
      },
      {
        heading: "What the Commission can help with",
        bullets: [
          "neglect, abuse, harm or the risk of harm while getting NDIS supports",
          "poor-quality supports, supports that might stop, or not getting the supports in your plan",
          "a provider who does not respond to complaints properly",
          "suspected misuse of NDIS funds or unfair prices",
          "breaches of privacy, conflicts of interest, taking advantage of a participant, or unfair ways of attracting participants",
        ],
      },
      {
        heading: "What goes to the NDIA instead",
        body: [
          "Questions about who has an NDIS plan, how much funding is in a plan, NDIA decisions and response times, the portals, and providers getting paid go to the NDIA on 1800 800 110.",
        ],
      },
      {
        heading: "How to report",
        bullets: [
          "Phone 1800 035 544, or through the National Relay Service. Interpreters can be arranged.",
          "Online, using the Commission's report form.",
          "By letter to NDIS Quality and Safeguards Commission, PO Box 210, Penrith NSW 2751.",
          "You can be anonymous (the Commission keeps no contact details and cannot tell you the outcome) or confidential (your identity is not shared with those involved, and you hear about progress).",
          "Family, a friend or an independent advocate can help you report.",
        ],
      },
    ],
    sources: [SRC.commissionComplaints],
  },
  {
    slug: "support-at-home-basics",
    title: "Support at Home: classifications and quarterly budgets",
    summary: "How Support at Home funding is set and spent: 8 classifications, quarterly budgets with limited carryover, care management, and the short-term pathways.",
    program: "aged-care", audiences: ["older-people", "families", "providers"], topics: ["support-at-home", "funding"], reviewed: CHECKED,
    sections: [
      {
        heading: "Your classification",
        body: [
          "Support at Home started on 1 November 2025. For ongoing services, each person is given one of 8 funding classifications at their aged care assessment. Each classification comes with a quarterly budget. The amounts are indexed every 1 July, and the Department publishes the current figures.",
          "People who moved across from a Home Care Package kept a funding level matching their package, and keep any unspent package funds, with no carryover limit on those.",
        ],
      },
      {
        heading: "Spending the quarterly budget",
        bullets: [
          "The budget is spent with your provider on services from the Support at Home service list that match your assessed needs.",
          "Unspent money can carry into the next quarter, up to $1,000 or 10% of the quarterly budget, whichever is more.",
          "10% of each quarterly budget for ongoing services goes to care management.",
          "If the budget no longer meets your needs, you may need a reassessment for a higher classification.",
          "Services outside the budget can be bought privately, at your own cost.",
        ],
      },
      {
        heading: "Interim funding",
        body: [
          "When funding is in high demand, a person may first get interim funding of 60% of their classification, with the rest added when it becomes available. The remainder is not backdated.",
        ],
      },
      {
        heading: "Short-term pathways",
        bullets: [
          "Assistive technology and home modifications: separate funding based on need, usually for 12 months.",
          "Restorative Care Pathway: funding for up to 16 weeks.",
          "End-of-Life Pathway: funding for 12 weeks, which can be used over up to 16 weeks. The Department says a second round of funding is coming from early 2027 for people who live beyond the first period.",
        ],
      },
      {
        heading: "Paying providers",
        body: [
          "Providers claim after a service has been delivered. Services Australia holds the funding for each participant and checks each claim before paying it.",
        ],
      },
    ],
    sources: [SRC.sahClassifications, SRC.actAbout],
  },
  {
    slug: "support-at-home-contributions",
    title: "Support at Home: what you contribute",
    summary: "Contributions depend on the type of service and on your income and assets. How the rates, the lifetime cap, hardship help and the no-worse-off rule work.",
    program: "aged-care", audiences: ["older-people", "families", "providers"], topics: ["support-at-home", "funding"], reviewed: CHECKED,
    sections: [
      {
        heading: "How a contribution is worked out",
        body: [
          "For each service, you pay a percentage of its price and the government pays the rest to the provider. The percentage depends on the type of service and on your financial situation.",
        ],
        bullets: [
          "Clinical supports, such as nursing, physiotherapy and personal care: no contribution.",
          "Independence services, such as transport, respite and help to attend appointments: a moderate contribution.",
          "Everyday living services, such as cleaning, gardening, shopping and meal preparation: the highest contribution.",
        ],
      },
      {
        heading: "Your financial situation",
        body: [
          "Services Australia assesses your income and assets, much like the Age Pension means test. Full pensioners pay the lowest rates; part pensioners and Commonwealth Seniors Health Card holders pay rates based on that assessment; self-funded retirees without the card pay the highest. Someone with no government payments may still get lower rates if their income and assets are low, but they need to give Services Australia their financial details.",
          "If paying would cause genuine financial hardship, you can apply to Services Australia for hardship assistance.",
          "My Aged Care has a fee estimator you can use before you start.",
        ],
      },
      {
        heading: "The lifetime cap",
        body: [
          "There is a lifetime limit on contributions, shared with the non-clinical care contribution in residential aged care. It was $140,652.80 as at 20 September 2026, and it is indexed every 20 March and 20 September. Services Australia tells you and your provider when you reach it.",
        ],
      },
      {
        heading: "If you had a Home Care Package before 12 September 2024",
        body: [
          "People who were receiving or approved for a Home Care Package on or before 12 September 2024 will not be worse off. If they paid no income-tested care fee as at 31 October 2025, they will never pay Support at Home contributions; if they did, they will pay the same or less. A separate, lower lifetime cap applies to them.",
        ],
      },
      {
        heading: "What providers must do",
        bullets: [
          "Collect contributions only after the service has been delivered, on whatever schedule you agree with the participant.",
          "Record contributions in the participant's individualised budget and monthly statement, and refund anything overpaid.",
          "If a contribution is not paid and there is no hardship assistance, discuss other arrangements, keep a record of those conversations, and give at least 14 days' written notice before stopping services.",
        ],
      },
    ],
    sources: [SRC.sahContributions],
  },
  {
    slug: "support-at-home-personal-care-2026",
    title: "Personal care has no contribution from 1 October 2026",
    summary: "Personal care moved to the clinical supports category, so approved personal care delivered from 1 October 2026 is fully government-funded.",
    program: "aged-care", audiences: ["older-people", "families", "providers"], topics: ["support-at-home", "pricing"], reviewed: CHECKED,
    sections: [
      {
        heading: "The change",
        body: [
          "From 1 October 2026, every personal care service on the Support at Home service list moved from the independence category to the clinical supports category, for contribution purposes. The government now pays the full price, so participants pay nothing towards it.",
          "This applies when the person is approved for personal care in their support plan and has Support at Home funds available. Personal care is still paid from the participant's budget.",
        ],
      },
      {
        heading: "It goes by the date of the service",
        body: [
          "Personal care delivered before 1 October 2026 still attracts the old contribution, even if the provider claims it after that date.",
        ],
      },
      {
        heading: "What stays the same",
        bullets: [
          "What counts as personal care: help with showering, dressing, eating, personal hygiene, non-clinical continence care and taking your own medication.",
          "Who can deliver it, including personal care workers, and how it is delivered.",
          "Assessment and approval, and the service IDs providers claim against.",
          "Providers' obligations for delivery, claiming, billing and record keeping.",
        ],
      },
    ],
    sources: [SRC.sahPersonalCare, SRC.sahContributions],
  },
  {
    slug: "aged-care-rights",
    title: "Your rights under the new Aged Care Act",
    summary: "The Aged Care Act 2024 started on 1 November 2025 with a Statement of Rights. What it covers, registered supporters, and how to raise a concern.",
    program: "aged-care", audiences: ["older-people", "families", "providers"], topics: ["rights", "complaints"], reviewed: CHECKED,
    sections: [
      {
        heading: "A law built around rights",
        body: [
          "The Aged Care Act 2024 replaced the old aged care laws on 1 November 2025, the same day Support at Home began. It includes a Statement of Rights setting out what older people can expect from government-funded aged care.",
        ],
      },
      {
        heading: "What the Statement of Rights covers",
        bullets: [
          "making your own decisions about your life, and having them respected, not just accepted",
          "getting the information and support you need to decide",
          "saying what you want, need and prefer",
          "being safe and treated with respect",
          "having your culture and identity respected",
          "staying connected with your community",
          "services delivered by workers with the right qualifications, skills and experience",
        ],
      },
      {
        heading: "What providers must do",
        body: [
          "Providers must be registered with the Aged Care Quality and Safety Commission. They have to show they understand the Statement of Rights and run their services in a way that is compatible with it. They also have to follow the Code of Conduct for Aged Care and have a complaints system.",
        ],
      },
      {
        heading: "Registered supporters",
        body: [
          "Every older person is presumed able to make their own decisions. If you want help, you can choose people to support you; under the Act they can be registered supporters, who must follow supported decision-making principles.",
        ],
      },
      {
        heading: "If your rights are not upheld",
        body: [
          "Raise it with your provider first. If that does not resolve it, you can take it to the Aged Care Quality and Safety Commission, and you are protected from reprisal for doing so. The Act also sets up a compensation pathway for serious injury or illness caused by a provider breaching its duty.",
        ],
      },
    ],
    sources: [SRC.actAbout, SRC.actMeans],
  },
];

export const KNOWLEDGE_CHANGES: KnowledgeChange[] = [
  {
    effective: "2027-01-01",
    title: "Lower NDIS price limits for unregistered providers",
    summary: "20% lower for some community participation supports and 6% lower for some daily living supports, unless the provider is registered for them.",
    guide: "ndis-unregistered-price-limits-2027", program: "ndis",
  },
  {
    effective: "2026-12-01",
    title: "NDIS claims within 90 days",
    summary: "Supports must be claimed within 90 days of delivery. Late claims are paid only in exceptional circumstances.",
    guide: "ndis-90-day-claiming", program: "ndis",
  },
  {
    effective: "2026-10-01",
    title: "No contribution for personal care in Support at Home",
    summary: "Approved personal care delivered from this date is fully government-funded.",
    guide: "support-at-home-personal-care-2026", program: "aged-care",
  },
  {
    effective: "2025-11-01",
    title: "New Aged Care Act and Support at Home begin",
    summary: "A Statement of Rights for older people, and the Support at Home program begins. People on Home Care Packages moved across to it.",
    guide: "aged-care-rights", program: "aged-care",
  },
];
