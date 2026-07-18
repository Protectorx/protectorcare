import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Search, ArrowRight } from "lucide-react";
import { searchArticles, PAGE_SIZE } from "@/content/knowledgeHub";

export default function KnowledgeHub() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const pageParam = parseInt(params.get("page") ?? "1", 10);
  const [query, setQuery] = useState(q);

  const results = searchArticles(q);
  const totalPages = Math.max(1, Math.ceil(results.length / PAGE_SIZE));
  const page = Math.min(Math.max(1, Number.isNaN(pageParam) ? 1 : pageParam), totalPages);
  const pageItems = results.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const next = new URLSearchParams();
    if (query.trim()) next.set("q", query.trim());
    setParams(next); // resets to page 1 by omitting page
  };

  const goToPage = (p: number) => {
    const next = new URLSearchParams();
    if (q) next.set("q", q);
    if (p > 1) next.set("page", String(p));
    setParams(next);
  };

  return (
    <PublicLayout>
      <Helmet>
        <title>Knowledge Hub — Protector &amp; Care</title>
        <meta name="description" content="Plain-language guides and articles about the NDIS — plan management, support categories, reviews and your rights." />
      </Helmet>

      <div className="mx-auto max-w-4xl px-4 py-14">
        <p className="text-sm font-semibold uppercase tracking-wide text-primary">Help</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Knowledge Hub</h1>
        <p className="mt-4 max-w-2xl text-lg text-muted-foreground">
          Plain-language guides to help you understand and make the most of your NDIS plan.
        </p>

        <form onSubmit={submitSearch} className="mt-8 flex gap-2" role="search" aria-label="Search articles">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search guides…"
              aria-label="Search guides"
              className="pl-9"
            />
          </div>
          <Button type="submit">Search</Button>
        </form>

        {q && (
          <p className="mt-4 text-sm text-muted-foreground" role="status" aria-live="polite">
            {results.length} result{results.length === 1 ? "" : "s"} for “{q}”.{" "}
            <button type="button" onClick={() => { setQuery(""); setParams(new URLSearchParams()); }} className="font-medium text-primary underline">Clear</button>
          </p>
        )}

        {pageItems.length === 0 ? (
          <div className="mt-10 rounded-lg border border-border bg-secondary/40 p-8 text-center">
            <p className="text-muted-foreground">No articles matched your search. Try a different term, or <Link to="/contact" className="font-medium text-primary underline">ask us directly</Link>.</p>
          </div>
        ) : (
          <ul className="mt-10 grid gap-5 sm:grid-cols-2">
            {pageItems.map((a) => (
              <li key={a.slug}>
                <Link
                  to={`/knowledge-hub/${a.slug}`}
                  className="group flex h-full flex-col rounded-lg border border-border bg-card p-6 transition hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="text-xs font-semibold uppercase tracking-wide text-primary">{a.category}</span>
                  <h2 className="mt-2 text-lg font-semibold group-hover:text-primary">{a.title}</h2>
                  <p className="mt-1 flex-1 text-sm text-muted-foreground">{a.excerpt}</p>
                  <span className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-primary">
                    Read <ArrowRight className="h-4 w-4 transition group-hover:translate-x-0.5" aria-hidden="true" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}

        {totalPages > 1 && (
          <nav className="mt-10 flex items-center justify-center gap-2" aria-label="Pagination">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => goToPage(page - 1)}>Previous</Button>
            {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
              <Button
                key={p}
                variant={p === page ? "default" : "outline"}
                size="sm"
                aria-current={p === page ? "page" : undefined}
                onClick={() => goToPage(p)}
              >
                {p}
              </Button>
            ))}
            <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => goToPage(page + 1)}>Next</Button>
          </nav>
        )}
      </div>
    </PublicLayout>
  );
}
