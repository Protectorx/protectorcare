import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Scale, Eye, ListChecks, DoorOpen, LineChart, FileText } from "lucide-react";

const CONTROLS = [
  { icon: Eye, title: "Blind provider search", body: "When we help you find a provider, our system cannot see whether a provider is connected to us. Options are presented unranked, on their merits." },
  { icon: ListChecks, title: "Real alternatives, every time", body: "Before a choice is recorded, we show you options — including providers outside our platform — and record what you were shown and what you chose." },
  { icon: DoorOpen, title: "Free exit, always", body: "You can appoint any coordinator or provider, on or off our platform, at any time. We neither gain nor lose. There is never an umbrella requirement." },
  { icon: LineChart, title: "Monitored for drift", body: "Each month we measure whether participants we coordinate use our own delivery more than others would. A material difference triggers a documented board review." },
  { icon: FileText, title: "Full disclosure", body: "Your service agreement names every way we earn from your plan — plan management fee, coordination fee, platform fee, and any delivery margin — in plain language." },
];

export default function ConflictOfInterest() {
  return (
    <PublicLayout>
      <Helmet>
        <title>Conflict of Interest — Protector &amp; Care</title>
        <meta name="description" content="How Protector & Care manages conflicts of interest: blind provider search, mandatory alternatives, absolute free exit, drift monitoring and full disclosure." />
      </Helmet>

      <div className="border-b border-border bg-primary/5">
        <div className="mx-auto max-w-3xl px-4 py-14">
          <span className="flex h-11 w-11 items-center justify-center rounded-md bg-primary/10 text-primary">
            <Scale className="h-6 w-6" aria-hidden="true" />
          </span>
          <h1 className="mt-4 text-3xl font-bold tracking-tight sm:text-4xl">Our conflict-of-interest policy</h1>
          <p className="mt-4 text-lg text-muted-foreground">
            We manage NDIS funding, help you find supports, and — in some cases — deliver supports too. That combination could create a conflict of interest. Here is exactly how we prevent it, in ways you can verify.
          </p>
        </div>
      </div>

      <article className="mx-auto max-w-3xl px-4 py-14">
        <section aria-labelledby="controls">
          <h2 id="controls" className="text-xl font-semibold tracking-tight">Five controls, built into the system</h2>
          <p className="mt-2 text-muted-foreground">These aren't promises in a document — they're enforced in our software and monitored every month.</p>
          <div className="mt-8 space-y-6">
            {CONTROLS.map((c) => (
              <div key={c.title} className="flex gap-4 rounded-lg border border-border bg-card p-5">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                  <c.icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <h3 className="font-semibold">{c.title}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">{c.body}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section aria-labelledby="your-rights" className="mt-12">
          <h2 id="your-rights" className="text-xl font-semibold tracking-tight">Your rights</h2>
          <ul className="mt-4 space-y-2">
            {[
              "You choose your providers — registered or unregistered, ours or not.",
              "You can change your coordinator or provider at any time, with no penalty.",
              "You can ask us, in writing, how we earn from your plan — and we'll tell you.",
              "You can raise a concern with us, or with the NDIS Commission on 1800 035 544.",
            ].map((r) => (
              <li key={r} className="flex gap-2 text-muted-foreground">
                <span aria-hidden="true" className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                <span>{r}</span>
              </li>
            ))}
          </ul>
        </section>

        <p className="mt-12 text-sm text-muted-foreground">
          Questions about this policy? <Link to="/contact" className="font-medium text-primary underline">Contact us</Link>.
        </p>
      </article>
    </PublicLayout>
  );
}
