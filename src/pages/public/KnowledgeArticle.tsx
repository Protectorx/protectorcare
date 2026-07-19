import { Link, useParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useQuery } from "@tanstack/react-query";
import { dbUntyped } from "@/integrations/supabase/db";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { ArrowLeft, Loader2, Clock } from "lucide-react";

const SITE = "https://prtcas.com.au";

type Article = {
  slug: string; title: string; category: string | null; seo_title: string | null; meta_description: string | null;
  excerpt: string | null; content_html: string | null; url_path: string | null; reading_time_min: number | null;
  key_takeaways: string[] | null; table_of_contents: { heading: string; anchor: string; level: number }[] | null;
  hero_image_alt: string | null; published_at: string | null;
  // deno JSON-LD blobs
  article_schema: unknown; faq_schema: unknown; breadcrumb_schema: unknown; local_business_schema: unknown;
};

const SELECT = "slug, title, category, seo_title, meta_description, excerpt, content_html, url_path, reading_time_min, key_takeaways, table_of_contents, hero_image_alt, published_at, article_schema, faq_schema, breadcrumb_schema, local_business_schema";

/** DB-backed public SEO article at /knowledge/:slug. Renders the enriched content_html and injects
 *  every JSON-LD schema block the enrichment produced (Article, FAQ, Breadcrumb, LocalBusiness). */
export default function KnowledgeArticle() {
  const { slug } = useParams<{ slug: string }>();

  const { data: article, isLoading } = useQuery({
    queryKey: ["public_knowledge_article", slug],
    queryFn: async () => {
      const { data } = await dbUntyped.from("knowledge_articles").select(SELECT)
        .eq("slug", slug).eq("is_public", true).eq("is_published", true).is("deleted_at", null).maybeSingle();
      return (data as Article | null) ?? null;
    },
    enabled: !!slug,
  });

  if (isLoading) {
    return <PublicLayout><div className="flex justify-center py-32"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div></PublicLayout>;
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

        {/* Enriched, first-party, admin-reviewed HTML from the enrichment pipeline. */}
        <div className="prose prose-slate mt-10 max-w-none prose-headings:tracking-tight prose-a:text-primary" dangerouslySetInnerHTML={{ __html: article.content_html ?? "" }} />

        <div className="mt-12 rounded-lg border border-border bg-primary/5 p-6">
          <h2 className="text-lg font-semibold">Questions about your NDIS plan?</h2>
          <p className="mt-1 text-sm text-muted-foreground">There's no cost to talk to us, and no obligation. Protector &amp; Care is a registered NDIS provider.</p>
          <Button asChild className="mt-4"><Link to="/contact">Contact us</Link></Button>
        </div>
      </article>
    </PublicLayout>
  );
}
