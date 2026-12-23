// The public Knowledge Hub pages: /knowledge lists our guides (filters and search in the address, dated what-changed
// cards) and any published database articles, and never hides the guides when the articles fail to load;
// /knowledge/:slug shows a guide with its dated sources, or falls back to a database article.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HelmetProvider } from "react-helmet-async";

type Result = { data: unknown; error: { message: string } | null };
const sent: Array<{ fn: string; args: unknown }> = [];
let respond: (fn: string, args: unknown) => Result;

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (fn: string, args: unknown) => ({
      then(ok: (v: Result) => unknown, bad: (e: unknown) => unknown) {
        sent.push({ fn, args });
        return Promise.resolve(respond(fn, args)).then(ok, bad);
      },
    }),
  },
}));

import KnowledgeIndex from "@/pages/public/KnowledgeIndex";
import KnowledgeArticle from "@/pages/public/KnowledgeArticle";
import { GUIDES } from "@/content/knowledgeGuides";

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

const at = (path: string) => render(
  <HelmetProvider>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/knowledge" element={<><KnowledgeIndex /><Where /></>} />
          <Route path="/knowledge/:slug" element={<><KnowledgeArticle /><Where /></>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  </HelmetProvider>,
);

const dbArticle = { slug: "a-db-article", title: "A database article", category: "News", excerpt: "From the article pipeline.", reading_time_min: 3 };

beforeEach(() => {
  sent.length = 0;
  respond = (fn) => (fn === "list_public_knowledge_articles" ? { data: [], error: null } : { data: true, error: null });
});

describe("/knowledge", () => {
  it("lists every guide and the dated what-changed cards", async () => {
    at("/knowledge");
    expect(screen.getByRole("heading", { level: 1, name: "Knowledge Hub" })).toBeInTheDocument();
    const guides = screen.getByRole("region", { name: "Guides" });
    for (const g of GUIDES) expect(within(guides).getByRole("heading", { name: g.title })).toBeInTheDocument();
    const changed = screen.getByRole("region", { name: "What changed" });
    expect(within(changed).getByText(/1 January 2027/)).toBeInTheDocument();
    expect(within(changed).getByRole("link", { name: /claims within 90 days/i })).toHaveAttribute("href", "/knowledge/ndis-90-day-claiming");
  });

  it("filters by audience and topic through the address, and clears", async () => {
    at("/knowledge");
    fireEvent.click(within(screen.getByRole("group", { name: "Who is it for" })).getByRole("button", { name: "Providers" }));
    expect(screen.getByTestId("where").textContent).toBe("/knowledge?audience=providers");
    const guides = () => within(screen.getByRole("region", { name: "Guides" }));
    expect(guides().queryByRole("heading", { name: /What a plan manager does/ })).toBeNull();
    expect(guides().getByRole("heading", { name: /What an NDIS invoice needs to show/ })).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("group", { name: "Topic" })).getByRole("button", { name: "Support at Home" }));
    expect(screen.getByTestId("where").textContent).toBe("/knowledge?audience=providers&topic=support-at-home");
    expect(guides().getAllByRole("listitem").length).toBe(GUIDES.filter((g) => g.audiences.includes("providers") && g.topics.includes("support-at-home")).length);
    // the what-changed cards and the database articles are for the unfiltered hub
    expect(screen.queryByRole("region", { name: "What changed" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByTestId("where").textContent).toBe("/knowledge");
  });

  it("searches the guides and passes the words to the articles search", async () => {
    at("/knowledge");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search guides" }), { target: { value: "lifetime cap" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(screen.getByTestId("where").textContent).toBe("/knowledge?q=lifetime+cap");
    const guides = within(screen.getByRole("region", { name: "Guides" }));
    expect(guides.getAllByRole("listitem")).toHaveLength(1);
    expect(guides.getByRole("heading", { name: "Support at Home: what you contribute" })).toBeInTheDocument();
    await waitFor(() => expect(sent.at(-1)).toEqual({ fn: "list_public_knowledge_articles", args: { _q: "lifetime cap", _category: null, _limit: 100 } }));
  });

  it("says so when nothing matches", () => {
    at("/knowledge?q=zzzz-no-such-word");
    expect(screen.getByText(/No guides match/)).toBeInTheDocument();
  });

  it("lists published database articles under the guides, and a guide wins a shared slug", async () => {
    respond = (fn) => (fn === "list_public_knowledge_articles"
      ? { data: [dbArticle, { ...dbArticle, slug: "ndis-funding-periods", title: "Old funding periods article" }], error: null }
      : { data: true, error: null });
    at("/knowledge");
    expect(await screen.findByRole("link", { name: /A database article/ })).toHaveAttribute("href", "/knowledge/a-db-article");
    const more = screen.getByRole("region", { name: "More articles" });
    expect(within(more).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.queryByText("Old funding periods article")).toBeNull();
  });

  it("keeps the guides when the articles fail to load", async () => {
    respond = (fn) => (fn === "list_public_knowledge_articles" ? { data: null, error: { message: "boom" } } : { data: true, error: null });
    at("/knowledge");
    const more = await screen.findByRole("region", { name: "More articles" });
    await waitFor(() => expect(within(more).getByRole("button", { name: /try again|retry/i })).toBeInTheDocument());
    expect(within(screen.getByRole("region", { name: "Guides" })).getAllByRole("listitem")).toHaveLength(GUIDES.length);
  });

  it("does not ask for database articles when an audience or topic is chosen", () => {
    at("/knowledge?topic=claiming");
    expect(sent.filter((s) => s.fn === "list_public_knowledge_articles")).toHaveLength(0);
  });
});

describe("/knowledge/:slug", () => {
  it("shows a guide with its sources, dates and related guides, without calling the database", () => {
    at("/knowledge/ndis-90-day-claiming");
    expect(screen.getByRole("heading", { level: 1, name: "NDIS claims must be made within 90 days" })).toBeInTheDocument();
    const sources = screen.getByRole("region", { name: "Sources" });
    const link = within(sources).getByRole("link", { name: /New 90-day claiming timeframe/ });
    expect(link).toHaveAttribute("href", "https://www.ndis.gov.au/news/11764-new-90-day-claiming-timeframe-starts-1-december-2026");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(within(sources).getByText(/Page last updated 11 December 2026; checked 23 December 2026/)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Related guides" })).toBeInTheDocument();
    expect(screen.getByText(/General information, not advice/)).toBeInTheDocument();
    expect(sent).toHaveLength(0);
  });

  it("falls back to a database article for any other slug", async () => {
    respond = (fn) => (fn === "get_public_knowledge_article"
      ? { data: [{ ...dbArticle, seo_title: null, meta_description: null, content_html: "<p>Article body.</p>", url_path: null, key_takeaways: null, table_of_contents: null, hero_image_alt: null, published_at: null, article_schema: null, faq_schema: null, breadcrumb_schema: null, local_business_schema: null }], error: null }
      : { data: true, error: null });
    at("/knowledge/a-db-article");
    expect(await screen.findByRole("heading", { level: 1, name: "A database article" })).toBeInTheDocument();
    expect(screen.getByText("Article body.")).toBeInTheDocument();
  });
});
