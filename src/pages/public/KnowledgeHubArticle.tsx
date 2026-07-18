import { Link, useParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { ArrowLeft } from "lucide-react";
import { getArticle, formatArticleDate } from "@/content/knowledgeHub";

export default function KnowledgeHubArticle() {
  const { slug } = useParams<{ slug: string }>();
  const article = slug ? getArticle(slug) : undefined;

  if (!article) {
    return (
      <PublicLayout>
        <Helmet><title>Article not found — Protector &amp; Care</title></Helmet>
        <div className="mx-auto max-w-3xl px-4 py-24 text-center">
          <h1 className="text-2xl font-bold">Article not found</h1>
          <p className="mt-2 text-muted-foreground">This article may have moved or the link is incorrect.</p>
          <Button asChild className="mt-6"><Link to="/knowledge-hub">Back to Knowledge Hub</Link></Button>
        </div>
      </PublicLayout>
    );
  }

  return (
    <PublicLayout>
      <Helmet>
        <title>{article.title} — Protector &amp; Care</title>
        <meta name="description" content={article.excerpt} />
      </Helmet>

      <article className="mx-auto max-w-3xl px-4 py-14">
        <Link to="/knowledge-hub" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Knowledge Hub
        </Link>
        <p className="mt-6 text-xs font-semibold uppercase tracking-wide text-primary">{article.category}</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{article.title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{formatArticleDate(article.date)}</p>
        <p className="mt-4 text-lg text-muted-foreground">{article.excerpt}</p>

        <div className="mt-10 space-y-10">
          {article.body.map((s, i) => (
            <section key={i} aria-labelledby={s.heading ? `sec-${i}` : undefined}>
              {s.heading && <h2 id={`sec-${i}`} className="text-xl font-semibold tracking-tight">{s.heading}</h2>}
              {s.paragraphs?.map((p, j) => (
                <p key={j} className="mt-3 text-muted-foreground leading-relaxed">{p}</p>
              ))}
              {s.bullets && (
                <ul className="mt-3 space-y-2">
                  {s.bullets.map((b, j) => (
                    <li key={j} className="flex gap-2 text-muted-foreground">
                      <span aria-hidden="true" className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                      <span>{b}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>

        <div className="mt-12 rounded-lg border border-border bg-primary/5 p-6">
          <h2 className="text-lg font-semibold">Questions about your plan?</h2>
          <p className="mt-1 text-sm text-muted-foreground">There's no cost to talk to us, and no obligation.</p>
          <Button asChild className="mt-4"><Link to="/contact">Contact us</Link></Button>
        </div>
      </article>
    </PublicLayout>
  );
}
