// Events for the PRTCAS NDIS public site. Real text only (WCAG §10). Dates are ISO
// (YYYY-MM-DD) and rendered in en-AU. Add/remove entries here; the list and detail
// pages read from EVENTS. Empty array renders a friendly "no upcoming events" state.

export interface EventContent {
  slug: string;
  title: string;
  date: string;        // ISO date, e.g. "2026-08-14"
  time?: string;       // human-readable, e.g. "6:00–7:00pm AEST"
  location: string;    // "Online (webinar)" | venue
  summary: string;     // one-line, shown in the list
  register?: string;   // where to register (route or tel:)
  body: string[];      // paragraphs, shown on the detail page
}

export const EVENTS: EventContent[] = [
  {
    slug: "plan-management-explained-webinar",
    title: "Plan management explained: making your funding go further",
    date: "2026-08-14",
    time: "6:00–7:00pm AEST",
    location: "Online (webinar)",
    summary: "A free, plain-language session on how plan management works and how to keep your budget on track.",
    register: "/contact",
    body: [
      "Join our plan managers for a free, plain-language session on how NDIS plan management works — how invoices are paid, how claims are made, and how to read your monthly statement.",
      "We'll leave plenty of time for questions. You don't need to be a participant with us to attend, and there's no cost.",
    ],
  },
  {
    slug: "getting-ready-for-your-plan-review",
    title: "Getting ready for your plan review",
    date: "2026-09-11",
    time: "6:00–7:00pm AEST",
    location: "Online (webinar)",
    summary: "What to gather, what to expect, and how to make sure your next plan reflects what you actually need.",
    register: "/contact",
    body: [
      "Your plan review is your chance to make sure your next plan fits your life. In this free session we cover the evidence that helps, how to talk about your goals, and what to expect on the day.",
      "Bring your questions — our support coordinators will answer them live.",
    ],
  },
];

export function getEvent(slug: string): EventContent | undefined {
  return EVENTS.find((e) => e.slug === slug);
}

/** Upcoming first, then most recent past. Comparison is lexical on ISO dates (safe). */
export function sortedEvents(): EventContent[] {
  return [...EVENTS].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

export function formatEventDate(iso: string): string {
  // Parse as local date parts to avoid TZ drift on YYYY-MM-DD.
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString("en-AU", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });
}
