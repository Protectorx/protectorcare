import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { IntakeForm } from "@/components/public/IntakeForm";
import { PUBLIC_PAGES } from "@/content/publicPages";

/** Renders a content page from the PUBLIC_PAGES config. One <h1>, sections as <h2>. */
export default function ContentPage({ slug }: { slug: string }) {
  const page = PUBLIC_PAGES[slug];
  if (!page) {
    return (
      <PublicLayout>
        <div className="mx-auto max-w-3xl px-4 py-24 text-center">
          <h1 className="text-2xl font-bold">Page not found</h1>
          <p className="mt-2 text-muted-foreground">The page you're looking for doesn't exist.</p>
          <Button asChild className="mt-6"><Link to="/">Back to home</Link></Button>
        </div>
      </PublicLayout>
    );
  }

  return (
    <PublicLayout>
      <Helmet>
        <title>{page.title} — Protector &amp; Care</title>
        <meta name="description" content={page.description} />
      </Helmet>

      <article className="mx-auto max-w-3xl px-4 py-14">
        <header>
          {page.eyebrow && <p className="text-sm font-semibold uppercase tracking-wide text-primary">{page.eyebrow}</p>}
          <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{page.title}</h1>
          <p className="mt-4 text-lg leading-relaxed text-foreground/80">{page.intro}</p>
        </header>

        <div className="mt-10 space-y-10">
          {page.sections.map((s, i) => (
            <section key={i} aria-labelledby={s.heading ? `sec-${i}` : undefined}>
              {s.heading && <h2 id={`sec-${i}`} className="text-xl font-semibold tracking-tight">{s.heading}</h2>}
              {s.body?.map((p, j) => (
                <p key={j} className="mt-3 text-foreground/90 leading-relaxed">{p}</p>
              ))}
              {s.bullets && (
                <ul className="mt-3 space-y-2">
                  {s.bullets.map((b, j) => (
                    <li key={j} className="flex gap-2 text-foreground/90">
                      <span aria-hidden="true" className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                      <span>{b}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>

        {page.coiNote && (
          <p className="mt-10 rounded-md border border-border bg-secondary/40 p-4 text-sm text-muted-foreground">
            <strong className="text-foreground">Your choice is protected.</strong> We never require you to use providers we're connected with.
            Read our <Link to="/conflict-of-interest" className="font-medium text-primary underline">conflict-of-interest policy</Link>.
          </p>
        )}

        {page.form ? (
          <div className="mt-10">
            <IntakeForm config={page.form} />
          </div>
        ) : page.cta ? (
          <div className="mt-10">
            <Button asChild size="lg"><Link to={page.cta.to}>{page.cta.label}</Link></Button>
          </div>
        ) : null}
      </article>
    </PublicLayout>
  );
}
