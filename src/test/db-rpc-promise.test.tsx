// E2E bug #9: every Knowledge Hub article crashed to the error boundary with
// "dbRpc(...).catch is not a function". supabase.rpc() returns a PostgREST builder — a lazy thenable
// with no .catch/.finally that sends nothing until .then() is called — while dbRpc claimed to return a
// Promise. These tests use a builder of the same shape, so they fail against the old cast.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HelmetProvider } from "react-helmet-async";

type Result = { data: unknown; error: { message: string } | null };
const sent: Array<{ fn: string; args: unknown }> = [];
let respond: (fn: string) => Result;

/** A PostgREST-builder look-alike: PromiseLike only, and the request is "sent" inside then(). */
function lazyBuilder(fn: string, args: unknown): PromiseLike<Result> {
  return {
    then(onFulfilled, onRejected) {
      sent.push({ fn, args });
      return Promise.resolve(respond(fn)).then(onFulfilled, onRejected);
    },
  };
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (fn: string, args: unknown) => lazyBuilder(fn, args) },
}));

import { dbRpc } from "@/integrations/supabase/db";
import KnowledgeArticle from "@/pages/public/KnowledgeArticle";

beforeEach(() => {
  sent.length = 0;
  respond = () => ({ data: true, error: null });
});

describe("dbRpc returns a real Promise (bug #9)", () => {
  it("has .catch and .finally, and resolves with { data, error }", async () => {
    const p = dbRpc<boolean>("knowledge_article_record_view", { _slug: "x" });
    expect(p).toBeInstanceOf(Promise);
    expect(typeof p.catch).toBe("function");
    expect(typeof p.finally).toBe("function");
    await expect(p.catch(() => "rejected")).resolves.toEqual({ data: true, error: null });
  });

  it("sends the request even when nobody awaits it (a bare `void dbRpc(...)` used to be a no-op)", async () => {
    void dbRpc("notify_tenant_managers", { _title: "t" });
    await Promise.resolve();
    await Promise.resolve();
    expect(sent.map((s) => s.fn)).toEqual(["notify_tenant_managers"]);
  });

  it("passes a refused call through as { error }, not as a rejection", async () => {
    respond = () => ({ data: null, error: { message: "permission denied" } });
    await expect(dbRpc("x")).resolves.toEqual({ data: null, error: { message: "permission denied" } });
  });
});

describe("Knowledge Hub article page (bug #9)", () => {
  const article = {
    slug: "ndis-plan-reviews", title: "How NDIS plan reviews work", category: "Guides", seo_title: null,
    meta_description: null, excerpt: null, content_html: "<p>Body text of the article.</p>", url_path: null,
    reading_time_min: 4, key_takeaways: ["Ask early"], table_of_contents: null, hero_image_alt: null,
    published_at: "2026-10-01", article_schema: null, faq_schema: null, breadcrumb_schema: null, local_business_schema: null,
  };

  it("renders the article and records one view, without crashing", async () => {
    respond = (fn) => (fn === "get_public_knowledge_article" ? { data: [article], error: null } : { data: true, error: null });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <HelmetProvider>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/knowledge/ndis-plan-reviews"]}>
            <Routes><Route path="/knowledge/:slug" element={<KnowledgeArticle />} /></Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </HelmetProvider>,
    );
    expect(await screen.findByRole("heading", { level: 1, name: "How NDIS plan reviews work" })).toBeInTheDocument();
    expect(screen.getByText("Body text of the article.")).toBeInTheDocument();
    await waitFor(() => expect(sent.filter((s) => s.fn === "knowledge_article_record_view")).toHaveLength(1));
    expect(sent.find((s) => s.fn === "knowledge_article_record_view")?.args).toEqual({ _slug: "ndis-plan-reviews", _organic: false });
  });

  it("a failed view beacon never reaches the reader", async () => {
    respond = (fn) => (fn === "get_public_knowledge_article" ? { data: [article], error: null } : { data: null, error: { message: "rate limited" } });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <HelmetProvider>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/knowledge/ndis-plan-reviews"]}>
            <Routes><Route path="/knowledge/:slug" element={<KnowledgeArticle />} /></Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </HelmetProvider>,
    );
    expect(await screen.findByRole("heading", { level: 1, name: "How NDIS plan reviews work" })).toBeInTheDocument();
    await waitFor(() => expect(sent.some((s) => s.fn === "knowledge_article_record_view")).toBe(true));
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
  });
});
