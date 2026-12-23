// One of our own Knowledge Hub guides (src/content/knowledgeGuides.ts) at /knowledge/:slug: the guide, the official
// pages it is based on (with each page's own last-updated date and the day we checked it), related guides, and a
// reminder that it is general information.
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { AUDIENCE_LABELS, PROGRAM_LABELS, TOPIC_LABELS, type Guide } from "@/content/knowledgeGuides";
import { longDate, relatedGuides } from "@/lib/knowledge-guides";

const SITE = "https://prtcas.com.au";

export function GuidePage({ guide }: { guide: Guide }) {
  const canonical = `${SITE}/knowledge/${guide.slug}`;
  const related = relatedGuides(guide);
  const schema = {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: guide.title,
    description: guide.summary,
    dateModified: guide.reviewed,
    mainEntityOfPage: canonical,
    publisher: { "@type": "Organization", name: "Protector & Care Advocacy Services" },
    citation: guide.sources.map((s) => s.url),
  };

  return (
    <PublicLayout>
      <Helmet>
        <title>{`${guide.title} — Protector & Care`}</title>
        <meta name="description" content={guide.summary} />
        <link rel="canonical" href={canonical} />
        <meta property="og:title" content={guide.title} />
        <meta property="og:description" content={guide.summary} />
        <meta property="og:type" content="article" />
        <meta property="og:url" content={canonical} />
        <script type="application/ld+json">{JSON.stringify(schema)}</script>
      </Helmet>

      <article className="mx-auto max-w-3xl px-4 py-14">
        <Link to="/knowledge" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Knowledge Hub
        </Link>
        <p className="mt-6 text-xs font-semibold uppercase tracking-wide text-primary">
          {PROGRAM_LABELS[guide.program]} · {guide.topics.map((t) => TOPIC_LABELS[t]).join(", ")}
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{guide.title}</h1>
        <p className="mt-4 text-lg leading-relaxed text-foreground/80">{guide.summary}</p>
        <p className="mt-3 text-sm text-muted-foreground">
          For {guide.audiences.map((a) => AUDIENCE_LABELS[a].toLowerCase()).join(", ")}. Checked against the official sources on {longDate(guide.reviewed)}.
        </p>

        <div className="mt-10 space-y-8">
          {guide.sections.map((s) => (
            <section key={s.heading}>
              <h2 className="text-xl font-semibold">{s.heading}</h2>
              {s.body?.map((p, i) => <p key={i} className="mt-3 leading-relaxed text-foreground/90">{p}</p>)}
              {s.bullets && (
                <ul className="mt-3 list-disc space-y-1.5 pl-6 text-foreground/90">
                  {s.bullets.map((b, i) => <li key={i} className="leading-relaxed">{b}</li>)}
                </ul>
              )}
            </section>
          ))}
        </div>

        <section aria-labelledby="sources" className="mt-12 rounded-lg border border-border bg-muted/40 p-5">
          <h2 id="sources" className="text-base font-semibold">Sources</h2>
          <p className="mt-1 text-sm text-muted-foreground">This guide is our summary. The official pages are the final word.</p>
          <ul className="mt-3 space-y-3">
            {guide.sources.map((s) => (
              <li key={s.url} className="text-sm">
                <a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-primary underline">
                  {s.title} <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span>
                </a>
                <span className="block text-muted-foreground">{s.publisher}. Page last updated {longDate(s.updated)}; checked {longDate(s.checked)}.</span>
              </li>
            ))}
          </ul>
        </section>

        {related.length > 0 && (
          <section aria-labelledby="related" className="mt-10">
            <h2 id="related" className="text-base font-semibold">Related guides</h2>
            <ul className="mt-3 space-y-2">
              {related.map((g) => (
                <li key={g.slug}><Link to={`/knowledge/${g.slug}`} className="text-sm font-medium text-primary underline">{g.title}</Link></li>
              ))}
            </ul>
          </section>
        )}

        <p className="mt-10 text-xs leading-relaxed text-muted-foreground">
          General information, not advice about your situation. If something here differs from the official page, follow the official page, and please tell us.
        </p>

        <div className="mt-8 rounded-lg border border-border bg-primary/5 p-6">
          <h2 className="text-lg font-semibold">Questions?</h2>
          <p className="mt-1 text-sm text-muted-foreground">There's no cost to talk to us, and no obligation. Protector &amp; Care is a registered NDIS provider.</p>
          <Button asChild className="mt-4"><Link to="/contact">Contact us</Link></Button>
        </div>
      </article>
    </PublicLayout>
  );
}
