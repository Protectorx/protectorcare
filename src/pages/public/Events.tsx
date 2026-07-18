import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { CalendarDays, MapPin, ArrowRight } from "lucide-react";
import { sortedEvents, formatEventDate } from "@/content/events";

export default function Events() {
  const events = sortedEvents();
  return (
    <PublicLayout>
      <Helmet>
        <title>Events — Protector &amp; Care</title>
        <meta name="description" content="Free NDIS webinars and information sessions from Protector & Care — plan management, plan reviews and more." />
      </Helmet>

      <div className="mx-auto max-w-4xl px-4 py-14">
        <p className="text-sm font-semibold uppercase tracking-wide text-primary">Events</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Events &amp; webinars</h1>
        <p className="mt-4 max-w-2xl text-lg text-muted-foreground">
          Free, plain-language sessions to help you understand and make the most of your NDIS plan. No cost, no obligation.
        </p>

        {events.length === 0 ? (
          <div className="mt-10 rounded-lg border border-border bg-secondary/40 p-8 text-center">
            <p className="text-muted-foreground">No upcoming events right now — check back soon, or get in touch and we'll let you know when the next one's on.</p>
            <Button asChild className="mt-6"><Link to="/contact">Contact us</Link></Button>
          </div>
        ) : (
          <ul className="mt-10 space-y-5">
            {events.map((e) => (
              <li key={e.slug}>
                <Link
                  to={`/events/${e.slug}`}
                  className="group block rounded-lg border border-border bg-card p-6 transition hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5"><CalendarDays className="h-4 w-4 text-primary" aria-hidden="true" />{formatEventDate(e.date)}{e.time ? `, ${e.time}` : ""}</span>
                    <span className="inline-flex items-center gap-1.5"><MapPin className="h-4 w-4 text-primary" aria-hidden="true" />{e.location}</span>
                  </div>
                  <h2 className="mt-2 text-lg font-semibold group-hover:text-primary">{e.title}</h2>
                  <p className="mt-1 text-sm text-muted-foreground">{e.summary}</p>
                  <span className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-primary">
                    Details <ArrowRight className="h-4 w-4 transition group-hover:translate-x-0.5" aria-hidden="true" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </PublicLayout>
  );
}
