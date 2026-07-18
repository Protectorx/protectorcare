import { Link, useParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { CalendarDays, MapPin, ArrowLeft } from "lucide-react";
import { getEvent, formatEventDate } from "@/content/events";

export default function EventDetail() {
  const { slug } = useParams<{ slug: string }>();
  const event = slug ? getEvent(slug) : undefined;

  if (!event) {
    return (
      <PublicLayout>
        <Helmet><title>Event not found — Protector &amp; Care</title></Helmet>
        <div className="mx-auto max-w-3xl px-4 py-24 text-center">
          <h1 className="text-2xl font-bold">Event not found</h1>
          <p className="mt-2 text-muted-foreground">This event may have already happened or the link is incorrect.</p>
          <Button asChild className="mt-6"><Link to="/events">See all events</Link></Button>
        </div>
      </PublicLayout>
    );
  }

  return (
    <PublicLayout>
      <Helmet>
        <title>{event.title} — Protector &amp; Care</title>
        <meta name="description" content={event.summary} />
      </Helmet>

      <article className="mx-auto max-w-3xl px-4 py-14">
        <Link to="/events" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All events
        </Link>
        <p className="mt-6 text-sm font-semibold uppercase tracking-wide text-primary">Event</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{event.title}</h1>

        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <span className="inline-flex items-center gap-1.5"><CalendarDays className="h-4 w-4 text-primary" aria-hidden="true" />{formatEventDate(event.date)}{event.time ? `, ${event.time}` : ""}</span>
          <span className="inline-flex items-center gap-1.5"><MapPin className="h-4 w-4 text-primary" aria-hidden="true" />{event.location}</span>
        </div>

        <div className="mt-8 space-y-4">
          {event.body.map((p, i) => (
            <p key={i} className="text-muted-foreground leading-relaxed">{p}</p>
          ))}
        </div>

        {event.register && (
          <div className="mt-10">
            <Button asChild size="lg"><Link to={event.register}>Register your interest</Link></Button>
          </div>
        )}
      </article>
    </PublicLayout>
  );
}
