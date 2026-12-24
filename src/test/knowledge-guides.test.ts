// The Knowledge Hub's own guides (src/content/knowledgeGuides.ts): the content keeps its rules (enough guides, every
// fact sourced from a primary page with dates, no emoji), and finding guides works (search, audience, topic).
import { describe, expect, it } from "vitest";
import {
  AUDIENCE_LABELS, AUDIENCE_PHRASES, GUIDES, KNOWLEDGE_CHANGES, TOPIC_LABELS, type Audience, type Topic,
} from "@/content/knowledgeGuides";
import {
  changeInEffect, changesNewestFirst, filterGuides, guideBySlug, longDate, normaliseText, relatedGuides, todaySydney,
} from "@/lib/knowledge-guides";

const PRIMARY_HOSTS = ["www.ndis.gov.au", "www.ndiscommission.gov.au", "www.health.gov.au"];
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const realDate = (s: string) => ISO.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const allText = (g: (typeof GUIDES)[number]) =>
  [g.title, g.summary, ...g.sections.flatMap((s) => [s.heading, ...(s.body ?? []), ...(s.bullets ?? [])])].join("\n");

describe("guide content", () => {
  it("has at least 10 guides with unique, URL-safe slugs", () => {
    expect(GUIDES.length).toBeGreaterThanOrEqual(10);
    const slugs = GUIDES.map((g) => g.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const s of slugs) expect(s).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it("covers the topics the hub was asked for", () => {
    const topics = new Set(GUIDES.flatMap((g) => g.topics));
    for (const t of ["claiming", "funding", "invoices", "plan-management", "support-at-home"] as Topic[]) expect(topics.has(t)).toBe(true);
  });

  it("gives every audience and every topic at least one guide, so no filter is empty", () => {
    for (const a of Object.keys(AUDIENCE_LABELS) as Audience[]) expect(GUIDES.some((g) => g.audiences.includes(a))).toBe(true);
    for (const t of Object.keys(TOPIC_LABELS) as Topic[]) expect(GUIDES.some((g) => g.topics.includes(t))).toBe(true);
  });

  it.each(GUIDES.map((g) => [g.slug, g] as const))("%s: is complete and sourced from primary pages with dates", (_slug, g) => {
    expect(g.title.trim().length).toBeGreaterThan(10);
    expect(g.summary.length).toBeGreaterThan(40);
    expect(g.summary.length).toBeLessThanOrEqual(220);
    expect(g.audiences.length).toBeGreaterThan(0);
    expect(g.topics.length).toBeGreaterThan(0);
    for (const a of g.audiences) expect(Object.keys(AUDIENCE_LABELS)).toContain(a);
    for (const t of g.topics) expect(Object.keys(TOPIC_LABELS)).toContain(t);
    expect(g.sections.length).toBeGreaterThanOrEqual(2);
    for (const s of g.sections) expect((s.body?.length ?? 0) + (s.bullets?.length ?? 0)).toBeGreaterThan(0);
    expect(new Set(g.sections.map((s) => s.heading)).size).toBe(g.sections.length);
    expect(realDate(g.reviewed)).toBe(true);
    expect(g.sources.length).toBeGreaterThan(0);
    for (const src of g.sources) {
      const url = new URL(src.url);
      expect(url.protocol).toBe("https:");
      expect(PRIMARY_HOSTS).toContain(url.host);
      expect(realDate(src.updated)).toBe(true);
      expect(realDate(src.checked)).toBe(true);
      expect(src.updated <= src.checked).toBe(true);
      expect(src.checked <= g.reviewed).toBe(true);
    }
  });

  it("has a sentence form for every audience that keeps NDIS in capitals", () => {
    expect(Object.keys(AUDIENCE_PHRASES).sort()).toEqual(Object.keys(AUDIENCE_LABELS).sort());
    expect(AUDIENCE_PHRASES.participants).toContain("NDIS");
  });

  it("uses no emoji", () => {
    for (const g of GUIDES) expect(allText(g)).not.toMatch(/\p{Extended_Pictographic}/u);
    for (const c of KNOWLEDGE_CHANGES) expect(`${c.title} ${c.summary}`).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("dates every indexed amount it quotes", () => {
    // A dollar figure that changes with indexation must say when it applied ("as at").
    for (const g of GUIDES) {
      for (const line of allText(g).split("\n")) {
        if (/\$\d{1,3},\d{3}\.\d{2}/.test(line)) expect(line).toMatch(/as at \d{1,2} \w+ \d{4}/);
      }
    }
  });

  it("links every what-changed card to a guide, with a real date", () => {
    for (const c of KNOWLEDGE_CHANGES) {
      expect(guideBySlug(c.guide)).toBeDefined();
      expect(realDate(c.effective)).toBe(true);
    }
    const sorted = changesNewestFirst();
    for (let i = 1; i < sorted.length; i++) expect(sorted[i - 1].effective >= sorted[i].effective).toBe(true);
  });
});

describe("finding guides", () => {
  it("searches the whole guide, ignoring case, hyphens and word order", () => {
    expect(filterGuides(GUIDES, { q: "self managed" }).map((g) => g.slug)).toContain("ndis-self-management");
    expect(filterGuides(GUIDES, { q: "STATEMENT BY A SUPPLIER" }).map((g) => g.slug)).toEqual(["ndis-invoice-checklist"]);
    expect(filterGuides(GUIDES, { q: "periods funding" }).map((g) => g.slug)).toContain("ndis-funding-periods");
    expect(filterGuides(GUIDES, { q: "zzzz-no-such-word" })).toEqual([]);
  });

  it("puts guides whose title matches first", () => {
    expect(filterGuides(GUIDES, { q: "invoice" })[0].slug).toBe("ndis-invoice-checklist");
    expect(filterGuides(GUIDES, { q: "contribute" })[0].slug).toBe("support-at-home-contributions");
  });

  it("filters by audience and topic, together with search", () => {
    const providers = filterGuides(GUIDES, { audience: "providers" });
    expect(providers.every((g) => g.audiences.includes("providers"))).toBe(true);
    expect(providers.map((g) => g.slug)).not.toContain("ndis-plan-management");
    const sah = filterGuides(GUIDES, { topic: "support-at-home" });
    expect(sah.length).toBeGreaterThanOrEqual(3);
    expect(sah.every((g) => g.program === "aged-care")).toBe(true);
    expect(filterGuides(GUIDES, { topic: "support-at-home", q: "lifetime cap" }).map((g) => g.slug)).toEqual(["support-at-home-contributions"]);
    expect(filterGuides(GUIDES, { audience: "older-people", topic: "claiming" })).toEqual([]);
  });

  it("returns everything, in order, with no filter", () => {
    expect(filterGuides(GUIDES, {})).toEqual(GUIDES);
  });

  it("normalises text for matching", () => {
    expect(normaliseText("Self-Managed  Funding!")).toBe("self managed funding");
  });
});

describe("helpers", () => {
  it("words dates and today's date in Sydney", () => {
    expect(longDate("2027-01-01")).toBe("1 January 2027");
    // 23 December 2026 14:30 UTC is 24 December 2026 in Sydney (AEDT, UTC+11)
    expect(todaySydney(new Date("2026-12-23T14:30:00Z"))).toBe("2026-12-24");
    expect(todaySydney(new Date("2026-12-23T12:00:00Z"))).toBe("2026-12-23");
  });

  it("says Since for a change in effect and From for one still to come", () => {
    const c = KNOWLEDGE_CHANGES.find((x) => x.effective === "2027-01-01")!;
    expect(changeInEffect(c, "2026-12-31")).toBe(false);
    expect(changeInEffect(c, "2027-01-01")).toBe(true);
  });

  it("relates guides that share a topic, at most 3, never the guide itself", () => {
    const g = guideBySlug("support-at-home-basics")!;
    const r = relatedGuides(g);
    expect(r.length).toBeGreaterThan(0);
    expect(r.length).toBeLessThanOrEqual(3);
    expect(r.map((x) => x.slug)).not.toContain(g.slug);
    for (const x of r) expect(x.topics.some((t) => g.topics.includes(t))).toBe(true);
  });
});
