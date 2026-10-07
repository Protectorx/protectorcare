import { useState } from "react";
import { QueryError } from "@/components/QueryError";
import { Link, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Search, ArrowRight, Loader2 } from "lucide-react";

const SITE = "https://prtcas.com.au";
type Row = { slug: string; title: string; category: string | null; excerpt: string | null; reading_time_min: number | null };

/** DB-backed public Knowledge Hub index at /knowledge — lists published SEO articles via the
 *  anon-granted list_public_knowledge_articles RPC (no tenant leakage). */
export default function KnowledgeIndex() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const [query, setQuery] = useState(q);

  const { data: results = [], isLoading, error, refetch } = useQuery({
    queryKey: ["public_knowledge_list", q],
    queryFn: async () => {
      const { data, error } = await dbRpc<Row[]>("list_public_knowledge_articles", { _q: q || null, _category: null, _limit: 100 });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const next = new URLSearchParams();
    if (query.trim()) next.set("q", query.trim());
    setParams(next);
  };

  return (
    <PublicLayout>
      <Helmet>
        <title>NDIS Knowledge Hub — Protector &amp; Care</title>
        <meta name="description" content="Plain-language NDIS guides for participants, families and carers across Australia — plan management, support coordination, reviews and your rights." />
        <link rel="canonical" href={`${SITE}/knowledge`} />
      </Helmet>

      <div className="mx-auto max-w-4xl px-4 py-14">
        <p className="text-sm font-semibold uppercase tracking-wide text-primary">Help</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">NDIS Knowledge Hub</h1>
        <p className="mt-4 max-w-2xl text-lg leading-relaxed text-foreground/80">Plain-language guides to help NDIS participants across Australia understand and make the most of a plan.</p>

        <form onSubmit={submitSearch} className="mt-8 flex gap-2" role="search" aria-label="Search articles">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search guides…" aria-label="Search guides" className="pl-9" />
          </div>
          <Button type="submit">Search</Button>
        </form>

        {q && (
          <p className="mt-4 text-sm text-muted-foreground" role="status" aria-live="polite">
            {results.length} result{results.length === 1 ? "" : "s"} for “{q}”.{" "}
            <button type="button" onClick={() => { setQuery(""); setParams(new URLSearchParams()); }} className="font-medium text-primary underline">Clear</button>
          </p>
        )}

        {isLoading ? (
          <div className="flex justify-center py-20"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : error ? (
          <div className="mt-10"><QueryError what="the guides" error={error} onRetry={() => refetch()} /></div>
        ) : results.length === 0 ? (
          <div className="mt-10 rounded-lg border border-border bg-secondary/40 p-8 text-center">
            <p className="text-muted-foreground">No articles yet. <Link to="/contact" className="font-medium text-primary underline">Ask us directly</Link> — we're happy to help.</p>
          </div>
        ) : (
          <ul className="mt-10 grid gap-5 sm:grid-cols-2">
            {results.map((a) => (
              <li key={a.slug}>
                <Link to={`/knowledge/${a.slug}`} className="group flex h-full flex-col rounded-lg border border-border bg-card p-6 transition hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {a.category && <span className="text-xs font-semibold uppercase tracking-wide text-primary">{a.category}</span>}
                  <h2 className="mt-2 text-lg font-semibold group-hover:text-primary">{a.title}</h2>
                  <p className="mt-1 flex-1 text-sm text-foreground/80">{a.excerpt}</p>
                  <span className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-primary">Read <ArrowRight className="h-4 w-4 transition group-hover:translate-x-0.5" aria-hidden="true" /></span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </PublicLayout>
  );
}
