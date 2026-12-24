import { useEffect, useRef } from "react";
import { Link, useParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useQuery } from "@tanstack/react-query";
import DOMPurify from "dompurify";
import { dbRpc } from "@/integrations/supabase/db";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { ArrowLeft, Loader2, Clock } from "lucide-react";
import { isOrganicReferrer, rememberArticle } from "@/lib/public-sales";
import { GuidePage } from "@/components/public/GuidePage";
import { guideBySlug } from "@/lib/knowledge-guides";

const SITE = "https://prtcas.com.au";

type Article = {
  slug: string; title: string; category: string | null; seo_title: string | null; meta_description: string | null;
  excerpt: string | null; content_html: string | null; url_path: string | null; reading_time_min: number | null;
  key_takeaways: string[] | null; table_of_contents: { heading: string; anchor: string; level: number }[] | null;
  hero_image_alt: string | null; published_at: string | null;
  // deno JSON-LD blobs
  article_schema: unknown; faq_schema: unknown; breadcrumb_schema: unknown; local_business_schema: unknown;
};

/** /knowledge/:slug: one of our own guides (src/content/knowledgeGuides.ts) when the slug is one, otherwise a
 *  published database article. */
export default function KnowledgeArticle() {
  const { slug } = useParams<{ slug: string }>();
  const guide = guideBySlug(slug);
  if (guide) return <GuidePage guide={guide} />;
  return <DbArticle slug={slug} />;
}

/** DB-backed public SEO article. Reads via the get_public_knowledge_article
 *  definer RPC (safe-column allowlist — no direct anon table access), renders the enriched
 *  content_html, and injects every JSON-LD schema block (Article, FAQ, Breadcrumb, LocalBusiness). */
function DbArticle({ slug }: { slug: string | undefined }) {

  const { data: article, isLoading, isError, refetch } = useQuery({
    queryKey: ["public_knowledge_article", slug],
    queryFn: async () => {
      const { data, error } = await dbRpc<Article[]>("get_public_knowledge_article", { _slug: slug });
      if (error) throw new Error(error.message);
      return data?.[0] ?? null;
    },
    enabled: !!slug,
  });

  // Knowledge Hub metrics (G12): one view per page load for a published article — the server counts it
  // only for a published public article and rate-limits per IP. Fire-and-forget: a failed beacon never
  // affects the reader. Also remember the article so a referral/intake sent later is attributed to it.
  const counted = useRef<string | null>(null);
  useEffect(() => {
    if (!article?.slug || counted.current === article.slug) return;
    counted.current = article.slug;
    rememberArticle(article.slug);
    const organic = typeof document !== "undefined" && isOrganicReferrer(document.referrer);
    // dbRpc resolves with { error } instead of rejecting; the rejection handler only covers a thrown
    // client error. Neither may reach the reader.
    dbRpc<boolean>("knowledge_article_record_view", { _slug: article.slug, _organic: organic }).then(undefined, () => undefined);
  }, [article?.slug]);

  if (isLoading) {
    return <PublicLayout><div className="flex justify-center py-32"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div></PublicLayout>;
  }

  if (isError) {
    return (
      <PublicLayout>
        <Helmet><title>Knowledge Hub — Protector &amp; Care</title><meta name="robots" content="noindex" /></Helmet>
        <div role="alert" className="mx-auto max-w-3xl px-4 py-24 text-center">
          <h1 className="text-2xl font-bold">We couldn't load this article</h1>
          <p className="mt-2 text-muted-foreground">Something went wrong on our side or with your connection. Please try again.</p>
          <div className="mt-6 flex justify-center gap-3">
            <Button onClick={() => refetch()}>Try again</Button>
            <Button asChild variant="outline"><Link to="/knowledge">Back to Knowledge Hub</Link></Button>
          </div>
        </div>
      </PublicLayout>
    );
  }

  if (!article) {
    return (
      <PublicLayout>
        <Helmet><title>Article not found — Protector &amp; Care</title><meta name="robots" content="noindex" /></Helmet>
        <div className="mx-auto max-w-3xl px-4 py-24 text-center">
          <h1 className="text-2xl font-bold">Article not found</h1>
          <p className="mt-2 text-muted-foreground">This article may have moved or the link is incorrect.</p>
          <Button asChild className="mt-6"><Link to="/knowledge">Back to Knowledge Hub</Link></Button>
        </div>
      </PublicLayout>
    );
  }

  const canonical = `${SITE}${article.url_path ?? `/knowledge/${article.slug}`}`;
  const schemas = [article.article_schema, article.faq_schema, article.breadcrumb_schema, article.local_business_schema].filter(Boolean);

  return (
    <PublicLayout>
      <Helmet>
        <title>{article.seo_title || `${article.title} — Protector & Care`}</title>
        {article.meta_description && <meta name="description" content={article.meta_description} />}
        <link rel="canonical" href={canonical} />
        <meta property="og:title" content={article.seo_title || article.title} />
        {article.excerpt && <meta property="og:description" content={article.excerpt} />}
        <meta property="og:type" content="article" />
        <meta property="og:url" content={canonical} />
        {schemas.map((s, i) => (
          <script key={i} type="application/ld+json">{JSON.stringify(s)}</script>
        ))}
      </Helmet>

      <article className="mx-auto max-w-3xl px-4 py-14">
        <Link to="/knowledge" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Knowledge Hub
        </Link>
        {article.category && <p className="mt-6 text-xs font-semibold uppercase tracking-wide text-primary">{article.category}</p>}
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{article.title}</h1>
        {article.reading_time_min ? (
          <p className="mt-2 inline-flex items-center gap-1 text-sm text-muted-foreground"><Clock className="h-3.5 w-3.5" /> {article.reading_time_min} min read</p>
        ) : null}

        {Array.isArray(article.key_takeaways) && article.key_takeaways.length > 0 && (
          <aside className="mt-8 rounded-lg border border-border bg-muted/40 p-5">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-primary">Key takeaways</h2>
            <ul className="mt-3 space-y-2">
              {article.key_takeaways.map((k, i) => (
                <li key={i} className="flex gap-2 text-sm text-muted-foreground">
                  <span aria-hidden="true" className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" /><span>{k}</span>
                </li>
              ))}
            </ul>
          </aside>
        )}

        {/* Enriched HTML from the enrichment pipeline. An LLM writes it from source text, so it is sanitised
            here: admin review is not a script filter, and this page is public. */}
        <div className="prose dark:prose-invert mt-10 max-w-none prose-headings:tracking-tight prose-headings:text-foreground prose-p:text-foreground prose-li:text-foreground prose-strong:text-foreground prose-a:text-primary" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(article.content_html ?? "") }} />

        <div className="mt-12 rounded-lg border border-border bg-primary/5 p-6">
          <h2 className="text-lg font-semibold">Questions about your NDIS plan?</h2>
          <p className="mt-1 text-sm text-muted-foreground">There's no cost to talk to us, and no obligation. Protector &amp; Care is a registered NDIS provider.</p>
          <Button asChild className="mt-4"><Link to="/contact">Contact us</Link></Button>
        </div>
      </article>
    </PublicLayout>
  );
}
