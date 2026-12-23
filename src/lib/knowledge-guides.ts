// Finding guides on /knowledge: filter by audience and topic, search the text, and the dated "what changed" cards.
import {
  AUDIENCE_LABELS, GUIDES, KNOWLEDGE_CHANGES, TOPIC_LABELS,
  type Audience, type Guide, type KnowledgeChange, type Topic,
} from "@/content/knowledgeGuides";

export const isAudience = (v: string | null | undefined): v is Audience => !!v && v in AUDIENCE_LABELS;
export const isTopic = (v: string | null | undefined): v is Topic => !!v && v in TOPIC_LABELS;

/** Lower case, accents and punctuation removed: "Self-managed" and "self managed" match. */
export function normaliseText(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9$%]+/g, " ").trim();
}

/** All of a guide's words, for searching. */
export function guideText(g: Guide): string {
  const parts = [g.title, g.summary];
  for (const s of g.sections) parts.push(s.heading, ...(s.body ?? []), ...(s.bullets ?? []));
  return normaliseText(parts.join(" "));
}

export interface GuideFilter { q?: string | null; audience?: Audience | null; topic?: Topic | null }

/**
 * The guides that match: every search word must appear somewhere in the guide, and the guide must be for the audience
 * and about the topic when those are chosen. Guides whose title matches come first; otherwise the list keeps its order.
 */
export function filterGuides(guides: Guide[], f: GuideFilter): Guide[] {
  const words = normaliseText(f.q ?? "").split(" ").filter(Boolean);
  const hits = guides.filter((g) =>
    (!f.audience || g.audiences.includes(f.audience))
    && (!f.topic || g.topics.includes(f.topic))
    && (words.length === 0 || (() => { const text = guideText(g); return words.every((w) => text.includes(w)); })()));
  if (words.length === 0) return hits;
  const inTitle = (g: Guide) => { const t = normaliseText(g.title); return words.every((w) => t.includes(w)); };
  return [...hits.filter(inTitle), ...hits.filter((g) => !inTitle(g))];
}

export const guideBySlug = (slug: string | undefined): Guide | undefined => GUIDES.find((g) => g.slug === slug);

/** Up to 3 other guides that share a topic, in the hub's order. */
export function relatedGuides(guide: Guide, all: Guide[] = GUIDES): Guide[] {
  return all.filter((g) => g.slug !== guide.slug && g.topics.some((t) => guide.topics.includes(t))).slice(0, 3);
}

/** The dated changes, newest first, each with its guide. */
export function changesNewestFirst(changes: KnowledgeChange[] = KNOWLEDGE_CHANGES): KnowledgeChange[] {
  return [...changes].sort((a, b) => b.effective.localeCompare(a.effective));
}

/** Whether a change has taken effect on `today` (YYYY-MM-DD), so a card can say "From" or "Since". */
export const changeInEffect = (c: KnowledgeChange, today: string) => c.effective <= today;

/** 23 December 2026 */
export function longDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${d} ${months[m - 1]} ${y}`;
}

/** Today's date in Australia's eastern time, as YYYY-MM-DD (the site's audience; a day either way only flips a card's wording). */
export function todaySydney(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
