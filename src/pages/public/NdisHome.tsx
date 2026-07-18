import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import {
  ArrowRight, Wallet, Compass, HandHeart, ShieldCheck, ScrollText, Scale, Phone,
} from "lucide-react";

const SERVICES = [
  {
    to: "/services/plan-management",
    icon: Wallet,
    title: "Plan Management",
    body: "We pay your providers, claim from the NDIA, and send you a clear monthly statement — so your funding stays on track and you keep full choice of provider.",
  },
  {
    to: "/services/support-coordination",
    icon: Compass,
    title: "Support Coordination",
    body: "Practical help to understand your plan, connect with the right providers, and build a support network that works for you — with your choices always recorded.",
  },
  {
    to: "/services/self-managed-support",
    icon: HandHeart,
    title: "Self-Managed Support",
    body: "Prefer to manage your own funding? We give you the tools, guidance and a plan budget calculator to stay in control and in budget.",
  },
];

const TRUST = [
  { icon: Scale, title: "Fair and square", body: "Our payment engine is blind to who provides your supports. We publish our numbers and monitor for drift — neutrality you can verify, not just a promise." },
  { icon: ShieldCheck, title: "Registered & audited", body: "A registered NDIS provider under the NDIS Practice Standards, with worker screening, incident and complaints processes built in." },
  { icon: ScrollText, title: "Clear records", body: "Every statement, service agreement and decision is logged and available to you — signed digitally, retained securely." },
];

export default function NdisHome() {
  return (
    <PublicLayout>
      <Helmet>
        <title>Protector &amp; Care — NDIS Plan Management &amp; Support Coordination</title>
        <meta name="description" content="Registered NDIS provider offering plan management, support coordination and self-managed support across Australia. Fair, transparent, and participant-first." />
      </Helmet>

      {/* Hero */}
      <section className="relative overflow-hidden border-b border-border bg-gradient-to-b from-primary/5 to-background">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24">
          <div className="max-w-2xl">
            <p className="inline-flex items-center gap-2 rounded-full border border-primary/20 bg-primary/10 px-3 py-1 text-xs font-medium text-primary">
              The online NDIS platform for participants
            </p>
            <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">
              Your NDIS plan, in your hands — online, anytime
            </h1>
            <p className="mt-3 text-xl font-semibold text-primary">
              Your plan. Your choice. Your platform.
            </p>
            <p className="mt-4 text-lg text-muted-foreground">
              Protector &amp; Care is the online platform for your NDIS participants — view your budget, statements and providers, request reimbursements, and sign your agreements, all in one place. We manage your funding and help you find the right supports, so you can focus on your goals, not paperwork.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Button asChild size="lg">
                <Link to="/refer">Join now <ArrowRight className="ml-1 h-4 w-4" aria-hidden="true" /></Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <Link to="/participants-hub">Sign in to your hub</Link>
              </Button>
            </div>
            <p className="mt-6 text-sm text-muted-foreground">
              New to the NDIS? <Link to="/ndis/getting-started" className="font-medium text-primary underline">Read our getting-started guide</Link> or <Link to="/ndis/plan-budget-calculator" className="font-medium text-primary underline">try the budget calculator</Link>.
            </p>
          </div>
        </div>
      </section>

      {/* Services */}
      <section aria-labelledby="services-heading" className="mx-auto max-w-6xl px-4 py-16">
        <h2 id="services-heading" className="text-2xl font-bold tracking-tight sm:text-3xl">How we help</h2>
        <p className="mt-2 max-w-2xl text-muted-foreground">Three ways to make your plan work harder for you. Choose one, or combine them.</p>
        <div className="mt-8 grid gap-6 md:grid-cols-3">
          {SERVICES.map((s) => (
            <Link
              key={s.to}
              to={s.to}
              className="group rounded-lg border border-border bg-card p-6 transition hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-md bg-primary/10 text-primary">
                <s.icon className="h-6 w-6" aria-hidden="true" />
              </span>
              <h3 className="mt-4 text-lg font-semibold">{s.title}</h3>
              <p className="mt-2 text-sm text-muted-foreground">{s.body}</p>
              <span className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-primary">
                Learn more <ArrowRight className="h-4 w-4 transition group-hover:translate-x-0.5" aria-hidden="true" />
              </span>
            </Link>
          ))}
        </div>
      </section>

      {/* Trust / COI */}
      <section aria-labelledby="trust-heading" className="border-y border-border bg-secondary/30">
        <div className="mx-auto max-w-6xl px-4 py-16">
          <h2 id="trust-heading" className="text-2xl font-bold tracking-tight sm:text-3xl">Why participants choose us</h2>
          <div className="mt-8 grid gap-6 md:grid-cols-3">
            {TRUST.map((t) => (
              <div key={t.title} className="rounded-lg border border-border bg-card p-6">
                <span className="flex h-11 w-11 items-center justify-center rounded-md bg-primary/10 text-primary">
                  <t.icon className="h-6 w-6" aria-hidden="true" />
                </span>
                <h3 className="mt-4 text-lg font-semibold">{t.title}</h3>
                <p className="mt-2 text-sm text-muted-foreground">{t.body}</p>
              </div>
            ))}
          </div>
          <p className="mt-6 text-sm text-muted-foreground">
            Read our <Link to="/conflict-of-interest" className="font-medium text-primary underline">conflict-of-interest policy</Link> — your right to choose any provider is absolute.
          </p>
        </div>
      </section>

      {/* CTA */}
      <section className="mx-auto max-w-6xl px-4 py-16">
        <div className="rounded-2xl border border-border bg-primary/5 p-8 sm:p-12 text-center">
          <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Ready to get more from your plan?</h2>
          <p className="mx-auto mt-3 max-w-xl text-muted-foreground">
            Refer yourself or someone you support. There's no cost to talk to us, and no obligation.
          </p>
          <div className="mt-6 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Button asChild size="lg"><Link to="/refer">Refer a participant</Link></Button>
            <a href="tel:1800000000" className="inline-flex items-center gap-2 text-sm font-medium text-primary underline">
              <Phone className="h-4 w-4" aria-hidden="true" /> Call us
            </a>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
