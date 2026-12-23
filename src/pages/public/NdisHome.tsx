import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { CONTACT_EMAIL, CONTACT_RESPONSE } from "@/content/siteContact";
import {
  ArrowRight, Wallet, Compass, HandHeart, ShieldCheck, ScrollText, Scale, Phone,
  Mail, CheckCircle2, MessageCircle,
} from "lucide-react";

const REFER_STEPS = [
  "We contact you within one business day",
  "We explain plan management, coordination, or self-managed options",
  "You decide if and how to proceed — no obligation",
];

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
        <link rel="canonical" href="https://prtcas.com.au" />
        <meta property="og:type" content="website" />
        <meta property="og:url" content="https://prtcas.com.au" />
        <meta property="og:title" content="Protector &amp; Care — NDIS Plan Management &amp; Support Coordination" />
        <meta property="og:description" content="Registered NDIS provider offering plan management, support coordination and self-managed support across Australia. Fair, transparent, and participant-first." />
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
            <p className="mt-4 text-lg leading-relaxed text-foreground/80">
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
              New to the NDIS? <Link to="/ndis/getting-started" className="font-medium text-primary underline">Read our getting-started guide</Link>, <Link to="/ndis/plan-budget-calculator" className="font-medium text-primary underline">try the budget calculator</Link>, or <Link to="/ndis/price-search" className="font-medium text-primary underline">look up NDIS prices</Link>.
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
      <section aria-labelledby="cta-heading" className="border-t border-border bg-gradient-to-b from-background to-primary/10">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-20">
          <div className="relative overflow-hidden rounded-2xl border border-primary/20 bg-card shadow-lg">
            <div
              className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-primary/10 blur-3xl"
              aria-hidden="true"
            />
            <div className="relative grid gap-10 p-8 sm:p-12 lg:grid-cols-[1.15fr_1fr] lg:items-center lg:gap-12">
              <div className="text-left">
                <p className="text-sm font-semibold uppercase tracking-wide text-primary">Get started</p>
                <h2 id="cta-heading" className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl">
                  Ready to get more from your plan?
                </h2>
                <p className="mt-3 max-w-xl text-muted-foreground">
                  Refer yourself or someone you support. There&apos;s no cost to talk to us, and no obligation to proceed.
                </p>
                <ul className="mt-6 space-y-2.5">
                  {REFER_STEPS.map((step) => (
                    <li key={step} className="flex items-start gap-2.5 text-sm text-muted-foreground">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                      <span>{step}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="flex flex-col gap-3">
                <Button asChild size="lg" className="h-12 w-full justify-center text-base shadow-md shadow-primary/20">
                  <Link to="/refer">
                    Refer a participant
                    <ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" />
                  </Link>
                </Button>
                <Button asChild size="lg" variant="outline" className="h-12 w-full justify-center text-base">
                  <Link to="/participants-hub">Sign in to your hub</Link>
                </Button>
                <Button asChild size="lg" variant="secondary" className="h-12 w-full justify-center text-base">
                  <Link to="/contact">
                    <MessageCircle className="mr-2 h-4 w-4" aria-hidden="true" />
                    Ask a question
                  </Link>
                </Button>

                <div className="mt-2 rounded-lg border border-border bg-secondary/30 p-4">
                  <p className="text-xs font-medium text-foreground">Prefer to reach out directly?</p>
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-4">
                    <a
                      href={`mailto:${CONTACT_EMAIL}?subject=NDIS%20enquiry`}
                      className="inline-flex items-center gap-2 text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                    >
                      <Mail className="h-4 w-4" aria-hidden="true" />
                      {CONTACT_EMAIL}
                    </a>
                    <Link
                      to="/contact"
                      className="inline-flex items-center gap-2 text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                    >
                      <Phone className="h-4 w-4" aria-hidden="true" />
                      Contact form
                    </Link>
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">{CONTACT_RESPONSE}</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
