import { useMemo, useState } from "react";
import { QueryError } from "@/components/QueryError";
import { Link, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Search, ArrowRight, Loader2, CalendarClock } from "lucide-react";
import { AUDIENCE_LABELS, GUIDES, PROGRAM_LABELS, TOPIC_LABELS, type Audience, type Topic } from "@/content/knowledgeGuides";
import { changeInEffect, changesNewestFirst, filterGuides, guideBySlug, isAudience, isTopic, longDate, todaySydney } from "@/lib/knowledge-guides";

const SITE = "https://prtcas.com.au";
type Row = { slug: string; title: string; category: string | null; excerpt: string | null; reading_time_min: number | null };

const chip = (on: boolean) =>
  `rounded-full border px-3 py-1.5 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
    on ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground/80 hover:border-primary/40"}`;

/**
 * The public Knowledge Hub at /knowledge: our own guides (src/content/knowledgeGuides.ts), filtered by audience and
 * topic and searched in the page, with dated "what changed" cards; then any published database articles
 * (list_public_knowledge_articles, the anon-granted RPC: no tenant leakage). A failure to load the articles never
 * hides the guides.
 */
export default function KnowledgeIndex() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const audienceParam = params.get("audience");
  const topicParam = params.get("topic");
  const audience: Audience | null = isAudience(audienceParam) ? audienceParam : null;
  const topic: Topic | null = isTopic(topicParam) ? topicParam : null;
  const [query, setQuery] = useState(q);
  const today = todaySydney();

  const guides = useMemo(() => filterGuides(GUIDES, { q, audience, topic }), [q, audience, topic]);
  const changes = useMemo(() => changesNewestFirst(), []);
  const filtered = !!(q || audience || topic);

  // Database articles carry no audience or topic, so they are listed only when neither filter is set.
  const showArticles = !audience && !topic;
  const { data: articles = [], isLoading, error, refetch } = useQuery({
    queryKey: ["public_knowledge_list", q],
    enabled: showArticles,
    queryFn: async () => {
      const { data, error } = await dbRpc<Row[]>("list_public_knowledge_articles", { _q: q || null, _category: null, _limit: 100 });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  // A guide of ours wins over an article with the same slug (/knowledge/:slug opens the guide).
  const extraArticles = articles.filter((a) => !guideBySlug(a.slug));

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next);
  };
  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setParam("q", query.trim() || null);
  };
  const clearAll = () => { setQuery(""); setParams(new URLSearchParams()); };

  return (
    <PublicLayout>
      <Helmet>
        <title>NDIS and aged care Knowledge Hub — Protector &amp; Care</title>
        <meta name="description" content="Plain-English guides to NDIS claiming, funding periods, invoices and plan management, and to Support at Home and aged care rights, checked against official sources." />
        <link rel="canonical" href={`${SITE}/knowledge`} />
      </Helmet>

      <div className="mx-auto max-w-5xl px-4 py-14">
        <p className="text-sm font-semibold uppercase tracking-wide text-primary">Help</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Knowledge Hub</h1>
        <p className="mt-4 max-w-2xl text-lg leading-relaxed text-foreground/80">
          Plain-English guides to the NDIS and aged care rules that affect participants, families and providers. Each guide lists the official pages it is based on and when we last checked them.
        </p>

        <form onSubmit={submitSearch} className="mt-8 flex gap-2" role="search" aria-label="Search guides">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search guides, for example: invoice, funding period, contributions" aria-label="Search guides" className="pl-9" />
          </div>
          <Button type="submit">Search</Button>
        </form>

        <div className="mt-6 space-y-3">
          <div role="group" aria-label="Who is it for" className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-sm font-medium text-muted-foreground">For</span>
            <button type="button" className={chip(!audience)} aria-pressed={!audience} onClick={() => setParam("audience", null)}>Everyone</button>
            {(Object.keys(AUDIENCE_LABELS) as Audience[]).map((a) => (
              <button key={a} type="button" className={chip(audience === a)} aria-pressed={audience === a}
                onClick={() => setParam("audience", audience === a ? null : a)}>{AUDIENCE_LABELS[a]}</button>
            ))}
          </div>
          <div role="group" aria-label="Topic" className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-sm font-medium text-muted-foreground">Topic</span>
            <button type="button" className={chip(!topic)} aria-pressed={!topic} onClick={() => setParam("topic", null)}>All topics</button>
            {(Object.keys(TOPIC_LABELS) as Topic[]).map((t) => (
              <button key={t} type="button" className={chip(topic === t)} aria-pressed={topic === t}
                onClick={() => setParam("topic", topic === t ? null : t)}>{TOPIC_LABELS[t]}</button>
            ))}
          </div>
        </div>

        {!filtered && (
          <section aria-labelledby="what-changed" className="mt-10">
            <h2 id="what-changed" className="flex items-center gap-2 text-xl font-semibold"><CalendarClock className="h-5 w-5 text-primary" aria-hidden="true" /> What changed</h2>
            <ul className="mt-4 grid gap-4 sm:grid-cols-2">
              {changes.map((c) => (
                <li key={`${c.effective}-${c.guide}`}>
                  <Link to={`/knowledge/${c.guide}`} className="group flex h-full flex-col rounded-lg border border-border bg-secondary/30 p-5 transition hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <span className="text-xs font-semibold uppercase tracking-wide text-primary">
                      {changeInEffect(c, today) ? "Since" : "From"} {longDate(c.effective)} · {PROGRAM_LABELS[c.program]}
                    </span>
                    <h3 className="mt-1.5 font-semibold group-hover:text-primary">{c.title}</h3>
                    <p className="mt-1 flex-1 text-sm text-foreground/80">{c.summary}</p>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="guides" className="mt-10">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="guides" className="text-xl font-semibold">Guides</h2>
            <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
              {guides.length} guide{guides.length === 1 ? "" : "s"}{q ? ` for “${q}”` : ""}
              {audience ? ` · ${AUDIENCE_LABELS[audience]}` : ""}{topic ? ` · ${TOPIC_LABELS[topic]}` : ""}
              {filtered && <> · <button type="button" onClick={clearAll} className="font-medium text-primary underline">Clear</button></>}
            </p>
          </div>
          {guides.length === 0 ? (
            <div className="mt-4 rounded-lg border border-border bg-secondary/40 p-8 text-center">
              <p className="text-muted-foreground">No guides match. Try fewer words, or <Link to="/contact" className="font-medium text-primary underline">ask us directly</Link>.</p>
            </div>
          ) : (
            <ul className="mt-4 grid gap-5 sm:grid-cols-2">
              {guides.map((g) => (
                <li key={g.slug}>
                  <Link to={`/knowledge/${g.slug}`} className="group flex h-full flex-col rounded-lg border border-border bg-card p-6 transition hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <span className="text-xs font-semibold uppercase tracking-wide text-primary">{PROGRAM_LABELS[g.program]} · {g.topics.map((t) => TOPIC_LABELS[t]).join(", ")}</span>
                    <h3 className="mt-2 text-lg font-semibold group-hover:text-primary">{g.title}</h3>
                    <p className="mt-1 flex-1 text-sm text-foreground/80">{g.summary}</p>
                    <span className="mt-3 text-xs text-muted-foreground">For {g.audiences.map((a) => AUDIENCE_LABELS[a].toLowerCase()).join(", ")} · Checked {longDate(g.reviewed)}</span>
                    <span className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-primary">Read <ArrowRight className="h-4 w-4 transition group-hover:translate-x-0.5" aria-hidden="true" /></span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        {showArticles && (isLoading || error || extraArticles.length > 0) && (
          <section aria-labelledby="articles" className="mt-12">
            <h2 id="articles" className="text-xl font-semibold">More articles</h2>
            {isLoading ? (
              <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-label="Loading articles" /></div>
            ) : error ? (
              <div className="mt-4"><QueryError what="the articles" error={error} onRetry={() => refetch()} /></div>
            ) : (
              <ul className="mt-4 grid gap-5 sm:grid-cols-2">
                {extraArticles.map((a) => (
                  <li key={a.slug}>
                    <Link to={`/knowledge/${a.slug}`} className="group flex h-full flex-col rounded-lg border border-border bg-card p-6 transition hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      {a.category && <span className="text-xs font-semibold uppercase tracking-wide text-primary">{a.category}</span>}
                      <h3 className="mt-2 text-lg font-semibold group-hover:text-primary">{a.title}</h3>
                      <p className="mt-1 flex-1 text-sm text-foreground/80">{a.excerpt}</p>
                      <span className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-primary">Read <ArrowRight className="h-4 w-4 transition group-hover:translate-x-0.5" aria-hidden="true" /></span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <p className="mt-12 text-xs leading-relaxed text-muted-foreground">
          These guides are general information, not advice about your situation. Rules change: each guide links to the official pages it is based on, which are the final word.
        </p>
      </div>
    </PublicLayout>
  );
}
