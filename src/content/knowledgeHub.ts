// Knowledge Hub articles for the PRTCAS NDIS public site. Real text only (WCAG §10).
// The hub list page supports ?q= (search) and ?page= (pagination, PAGE_SIZE per page).
// Add articles here; slugs are the /knowledge-hub/:slug route.

export interface Article {
  slug: string;
  title: string;
  category: string;
  date: string;      // ISO
  excerpt: string;
  body: { heading?: string; paragraphs?: string[]; bullets?: string[] }[];
}

export const PAGE_SIZE = 6;

export const ARTICLES: Article[] = [
  {
    slug: "what-plan-management-actually-does",
    title: "What plan management actually does for you",
    category: "Plan management",
    date: "2026-07-01",
    excerpt: "Plan management takes the admin off your plate — here's exactly what happens when an invoice lands.",
    body: [
      { paragraphs: ["Plan management is funded by the NDIS on top of your other supports, so it costs you nothing out of pocket. Its job is simple: take the paperwork off your plate while keeping your funding on track."] },
      { heading: "What happens when an invoice arrives", bullets: ["We check the support item against your plan and the current price limit", "We claim from the NDIA on your behalf", "We pay your provider", "We update your remaining budget and monthly statement"] },
      { heading: "You keep full choice", paragraphs: ["Being plan-managed never limits who you can use. Registered or unregistered — the choice stays yours."] },
    ],
  },
  {
    slug: "self-managed-vs-plan-managed",
    title: "Self-managed vs plan-managed: which is right for you?",
    category: "Getting started",
    date: "2026-06-20",
    excerpt: "Both give you full choice of provider. The difference is how much admin you want to take on.",
    body: [
      { paragraphs: ["There are three ways to manage the funding in your plan: self-managed, plan-managed, and NDIA-managed. You can mix them and change at your next review."] },
      { heading: "Self-managed", paragraphs: ["You pay providers directly and keep the records. The most flexibility — including unregistered providers — but the most admin."] },
      { heading: "Plan-managed", paragraphs: ["A plan manager pays your providers and claims from the NDIA. Full choice of provider, funded at no cost to your other budgets."] },
    ],
  },
  {
    slug: "understanding-support-categories",
    title: "Understanding your support categories",
    category: "NDIS basics",
    date: "2026-06-05",
    excerpt: "Core, Capacity Building and Capital — what each covers and how flexible it is.",
    body: [
      { heading: "Core", paragraphs: ["Everyday supports — daily activities, consumables, social participation and transport. Generally flexible between one another."] },
      { heading: "Capacity Building", paragraphs: ["Building skills and independence. Not flexible between categories."] },
      { heading: "Capital", paragraphs: ["Assistive technology, home modifications and SDA. Locked to the specific supports in your plan."] },
    ],
  },
  {
    slug: "how-to-read-your-monthly-statement",
    title: "How to read your monthly statement",
    category: "Plan management",
    date: "2026-05-18",
    excerpt: "Your statement tells you what was paid, what was claimed, and what's left. Here's how to make sense of it.",
    body: [
      { paragraphs: ["Every month we send a statement so you always know where your funding stands. Here's what each part means."] },
      { heading: "The three things to check", bullets: ["Invoices paid this month, and to whom", "What was claimed from the NDIA", "Your remaining budget by category, and your burn rate"] },
    ],
  },
  {
    slug: "choosing-a-provider-your-rights",
    title: "Choosing a provider: your rights",
    category: "Your rights",
    date: "2026-05-02",
    excerpt: "You can appoint any provider, on or off our platform, at any time. Here's what that means in practice.",
    body: [
      { paragraphs: ["Your choice of provider is absolute. We show you options — including providers outside our platform — and record what you chose."] },
      { heading: "What we never do", bullets: ["Require you to use providers we're connected with", "Rank providers by any relationship with us", "Charge you an exit fee for leaving"] },
    ],
  },
  {
    slug: "preparing-for-a-plan-reassessment",
    title: "Preparing for a plan reassessment",
    category: "Reviews",
    date: "2026-04-15",
    excerpt: "Good evidence means your next plan reflects what you actually need. Start gathering it early.",
    body: [
      { heading: "Gather early", bullets: ["Records of the supports you used and how they helped", "Goals you've met and new ones", "Reports from your providers"] },
      { heading: "We can help", paragraphs: ["If we coordinate or plan-manage your supports, we help you prepare with clear records of your spend and progress."] },
    ],
  },
  {
    slug: "what-the-price-limits-mean",
    title: "What the NDIS price limits mean for you",
    category: "Plan management",
    date: "2026-04-01",
    excerpt: "Every support has a maximum price. Here's how we use the price limits to protect your budget.",
    body: [
      { paragraphs: ["The NDIS publishes price limits (PAPL) for each support item. Providers can't charge more than the limit for that support on that date."] },
      { heading: "How we protect your budget", paragraphs: ["We validate every invoice line against the price limit for the service date. If a line is over the cap, we query it rather than pay it — protecting your funding."] },
    ],
  },
];

export function getArticle(slug: string): Article | undefined {
  return ARTICLES.find((a) => a.slug === slug);
}

/** Newest first, optionally filtered by a case-insensitive query over title/excerpt/category. */
export function searchArticles(q: string): Article[] {
  const sorted = [...ARTICLES].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const term = q.trim().toLowerCase();
  if (!term) return sorted;
  return sorted.filter((a) =>
    `${a.title} ${a.excerpt} ${a.category}`.toLowerCase().includes(term),
  );
}

export function formatArticleDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" });
}
