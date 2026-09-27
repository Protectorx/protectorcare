import { useState } from "react";
import { Link } from "react-router-dom";
import {
  Calendar, CheckCircle2, Shield, Clock, FileText,
  Users, AlertTriangle, Zap, ArrowRight,
  Lock, Activity, Bot, Settings,
  BarChart3, ClipboardCheck, TrendingUp, Minus, Menu,
} from "lucide-react";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { HeroSection } from "@/components/landing/HeroSection";
// TestimonialCard import removed — see TODO in segmentCards block.
import { DemoRequestModal } from "@/components/landing/DemoRequestModal";
import { LandingFooter } from "@/components/landing/LandingFooter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Helmet } from "react-helmet-async";
import { entryPriceLabel } from "@/lib/plan-display";
import { useSubscriptionPlans } from "@/hooks/use-subscription-plans";

// Segment positioning — honest scale ranges for the actual buyer.
const segmentCards = [
  {
    title: "NDIS",
    desc: "For disability service providers — 5 to 100 participants",
  },
  {
    title: "Aged Care",
    desc: "For HCP, CHSP, and Support at Home providers — 5 to 100 active clients",
  },
  {
    title: "Early Learning",
    desc: "For LDC and OSHC operators — 25 to 200 children",
  },
];

const ENTERPRISE_MAILTO =
  "mailto:hello@prtcas.com.au?subject=Enterprise%20enquiry";
// TODO: Add real customer logos / testimonials once 3 beta customers approve attribution.
// TODO: Add a Calendly URL to VITE_CALENDLY_URL when booking flow is ready.
// TODO: Add a founder bio paragraph here once approved.

export default function Landing() {
  // Prices come from the live plan table — the same source as /pricing — never a hard-coded figure.
  const { data: plans, isError: plansFailed } = useSubscriptionPlans();
  const fromPrice = entryPriceLabel(plans);
  const [demoOpen, setDemoOpen] = useState(false);

  const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
  };

  return (
    <div className="min-h-screen bg-background">
      <Helmet>
        <title>ProtectorCare — Care Operations Software Australia | NDIS, Aged Care & Early Learning</title>
        <meta name="description" content="ProtectorCare is an Australian care operations platform for NDIS, Aged Care and Early Learning providers. Automate billing, compliance, and admin. Save 10–20+ hours per week." />
        <meta property="og:title" content="ProtectorCare — Care Operations Software for Australian Providers" />
        <meta property="og:description" content="Automate billing, compliance, and admin operations across NDIS, Aged Care, and Early Learning. One system to run your entire care business." />
        <meta property="og:type" content="website" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="keywords" content="NDIS software Australia, NDIS provider software, NDIS billing automation, NDIS compliance software, NDIS CRM, NDIS admin automation" />
        <link rel="canonical" href="https://prtcas.com.au" />
        <script type="application/ld+json">{JSON.stringify({
          "@context": "https://schema.org",
          "@type": "SoftwareApplication",
          "name": "ProtectorCare",
          "description": "NDIS operations system that automates admin, compliance, and billing for Australian providers",
          "applicationCategory": "BusinessApplication",
          "operatingSystem": "Web",
          "areaServed": { "@type": "Country", "name": "Australia" },
        })}</script>
      </Helmet>

      {/* Nav */}
      <nav className="fixed top-0 inset-x-0 z-50 border-b bg-background/80 backdrop-blur-lg">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center">
              <Shield className="h-4 w-4 text-primary-foreground" />
            </div>
            <span className="font-bold text-lg text-foreground">ProtectorCare</span>
          </div>
          <div className="hidden md:flex items-center gap-8 text-sm text-muted-foreground">
            <a href="#problem" className="hover:text-foreground transition-colors">Why ProtectorCare</a>
            <a href="#how-it-works" className="hover:text-foreground transition-colors">How It Works</a>
            <Link to="/software/pricing" className="hover:text-foreground transition-colors">Pricing</Link>
            <Link to="/family" className="hover:text-foreground transition-colors">Family Portal</Link>
          </div>
          <div className="flex items-center gap-3">
            <Link to="/login" className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors hidden sm:inline">Sign In</Link>
            <Button className="rounded-full hidden sm:inline-flex" size="sm" onClick={() => setDemoOpen(true)}>
              Book a Demo
            </Button>
            {/* Mobile hamburger */}
            <Sheet>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open menu">
                  <Menu className="h-5 w-5" />
                </Button>
              </SheetTrigger>
              <SheetContent side="right" className="w-72">
                <nav className="mt-8 flex flex-col gap-4 text-base">
                  <a href="#problem" className="text-left text-foreground hover:text-primary">Why ProtectorCare</a>
                  <a href="#how-it-works" className="text-left text-foreground hover:text-primary">How It Works</a>
                  <Link to="/software/pricing" className="text-foreground hover:text-primary">Pricing</Link>
                  <Link to="/family" className="text-foreground hover:text-primary">Family Portal</Link>
                  <div className="border-t pt-4 flex flex-col gap-3">
                    <Link to="/login" className="text-foreground hover:text-primary">Sign In</Link>
                    <Button asChild className="rounded-full w-full"><Link to="/signup">Start free trial</Link></Button>
                    <Button variant="outline" className="rounded-full w-full" onClick={() => setDemoOpen(true)}>Book a Demo</Button>
                  </div>
                </nav>
              </SheetContent>
            </Sheet>
          </div>
        </div>
      </nav>

      {/* 1. HERO */}
      <HeroSection onBookCall={() => setDemoOpen(true)} />

      {/* 2. STATS / POSITIONING STRIP — honest, no fabricated numbers */}
      <section className="py-8 border-b bg-muted/30">
        <div className="mx-auto max-w-5xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm font-medium text-muted-foreground">
            {[
              "Australian-built",
              "Beta · Q2 2027 GA",
              "PRODA + CCS + SCHADS native",
              "Free during beta",
            ].map((s, i, arr) => (
              <span key={s} className="flex items-center gap-x-6">
                <span>{s}</span>
                {i < arr.length - 1 && <span className="text-border hidden sm:inline">|</span>}
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* SEGMENT CARDS */}
      <section className="py-16">
        <div className="mx-auto max-w-5xl px-4 sm:px-6">
          <div className="text-center mb-10">
            <Badge variant="outline" className="mb-4">Built for your segment</Badge>
            <h2 className="text-3xl sm:text-4xl font-bold text-foreground">
              One platform. Three care segments.
            </h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {segmentCards.map((s) => (
              <div key={s.title} className="rounded-xl border bg-card p-6">
                <p className="font-semibold text-foreground text-lg">{s.title}</p>
                <p className="text-sm text-muted-foreground mt-2 leading-relaxed">{s.desc}</p>
              </div>
            ))}
          </div>

          {/* For larger providers callout */}
          <div className="mt-8 rounded-xl border border-primary/20 bg-primary/5 p-6 sm:p-8">
            <p className="text-sm font-semibold uppercase tracking-wide text-primary">
              For larger providers
            </p>
            <p className="mt-3 text-foreground leading-relaxed">
              Running 5+ sites, 100+ active clients per segment, or need custom integrations?
              ProtectorCare's Enterprise tier is custom-scoped and we'll be honest about
              timeline fit.{" "}
              <span className="italic text-muted-foreground">
                Get in touch and we'll tell you whether we can serve you well now,
                or whether you'd be better off coming back in 6 months when our
                enterprise features are battle-tested.
              </span>
            </p>
            <Button asChild variant="outline" className="mt-5 rounded-full">
              <a href={ENTERPRISE_MAILTO}>Talk to founders →</a>
            </Button>
          </div>
        </div>
      </section>

      {/* 3. PROBLEM */}
      <section id="problem" className="py-20">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 text-center">
          <Badge variant="outline" className="mb-4">The Problem</Badge>
          <h2 className="text-3xl sm:text-4xl font-bold text-foreground">
            Care Providers Are Drowning in Admin
          </h2>
          <p className="mt-6 text-lg text-muted-foreground">If this sounds familiar, you're not alone:</p>
          <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4 text-left max-w-xl mx-auto">
            {[
              "Too much time on paperwork, not enough on the people you support",
              "Billing errors and delayed claims (NDIS, CCS, HCP)",
              "Compliance risks from missed documentation",
              "Juggling multiple disconnected tools and spreadsheets",
            ].map((item) => (
              <div key={item} className="flex items-start gap-3 p-3 rounded-lg bg-destructive/5 border border-destructive/10">
                <AlertTriangle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
                <span className="text-sm text-foreground">{item}</span>
              </div>
            ))}
          </div>
          <p className="mt-8 text-muted-foreground">
            Most providers lose 10–20 hours a week to admin overhead that could be automated.
          </p>
          <p className="mt-2 text-lg font-semibold text-foreground">There's a better way.</p>
        </div>
      </section>

      {/* 4. SOLUTION */}
      <section className="py-20 bg-muted/30">
        <div className="mx-auto max-w-5xl px-4 sm:px-6">
          <div className="text-center mb-12">
            <Badge variant="outline" className="mb-4">The Solution</Badge>
            <h2 className="text-3xl sm:text-4xl font-bold text-foreground">
              One System to Run Your Entire Care Business
            </h2>
            <p className="mt-4 text-lg text-muted-foreground">
              ProtectorCare automates the work your team shouldn't be doing manually.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {[
              { icon: Settings, title: "Automated Workflows", desc: "Shift completion, notes, and follow-ups happen automatically — no chasing required." },
              { icon: Bot, title: "AI Agents", desc: "Intelligent agents handle rostering suggestions, note quality checks, and daily task management." },
              { icon: Zap, title: "Billing Automation", desc: "NDIS, CCS, and HCP claims generated automatically from completed shifts. No manual data entry." },
              { icon: ClipboardCheck, title: "Compliance Tracking", desc: "Real-time compliance monitoring with alerts before issues become audit findings." },
            ].map((item) => (
              <div key={item.title} className="rounded-xl border bg-card p-6 text-center">
                <div className="h-12 w-12 rounded-xl bg-primary/10 flex items-center justify-center mx-auto mb-4">
                  <item.icon className="h-6 w-6 text-primary" />
                </div>
                <p className="font-semibold text-foreground">{item.title}</p>
                <p className="text-sm text-muted-foreground mt-2 leading-relaxed">{item.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 5. BENEFITS (OUTCOME-FOCUSED) */}
      <section className="py-20">
        <div className="mx-auto max-w-4xl px-4 sm:px-6">
          <div className="text-center mb-12">
            <Badge variant="outline" className="mb-4">Results</Badge>
            <h2 className="text-3xl sm:text-4xl font-bold text-foreground">
              What Changes When You Switch to ProtectorCare
            </h2>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 max-w-3xl mx-auto">
            {[
              { icon: Clock, title: "Save 10–20+ Hours Per Week", desc: "Automate shift notes, billing, rostering, and compliance checks." },
              { icon: Shield, title: "Reduce Compliance Risks", desc: "Every shift documented, every action logged, every deadline tracked." },
              { icon: TrendingUp, title: "Get Paid Faster", desc: "Automated billing means NDIS, CCS, and HCP claims go out the same day shifts are completed." },
              { icon: BarChart3, title: "Run Operations in One System", desc: "Replace spreadsheets, emails, and disconnected tools with a single platform." },
            ].map((item) => (
              <div key={item.title} className="flex items-start gap-4 rounded-xl border bg-card p-5">
                <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                  <item.icon className="h-5 w-5 text-primary" />
                </div>
                <div>
                  <p className="font-semibold text-foreground">{item.title}</p>
                  <p className="text-sm text-muted-foreground mt-1 leading-relaxed">{item.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 6. HOW IT WORKS */}
      <section id="how-it-works" className="py-20 bg-muted/30">
        <div className="mx-auto max-w-4xl px-4 sm:px-6">
          <div className="text-center mb-12">
            <Badge variant="outline" className="mb-4">How It Works</Badge>
            <h2 className="text-3xl sm:text-4xl font-bold text-foreground">
              Up and Running in Days, Not Months
            </h2>
            <p className="mt-4 text-lg text-muted-foreground">
              We handle the heavy lifting so you can focus on your participants.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {[
              { step: "1", icon: Settings, title: "We Set Up Your System", desc: "Workflows, billing rules, and compliance checks configured for your business." },
              { step: "2", icon: Users, title: "Import Your Clients", desc: "We migrate your participant data, care plans, and staff records." },
              { step: "3", icon: Zap, title: "Automate Workflows", desc: "Shift management, documentation, and billing run on autopilot." },
              { step: "4", icon: Bot, title: "AI Agents Run Daily Tasks", desc: "Intelligent agents handle rostering, alerts, and compliance monitoring." },
            ].map((item) => (
              <div key={item.step} className="rounded-xl border bg-card p-6 text-center relative">
                <div className="absolute -top-3 left-1/2 -translate-x-1/2 h-7 w-7 rounded-full bg-primary flex items-center justify-center text-primary-foreground font-bold text-sm">
                  {item.step}
                </div>
                <div className="h-12 w-12 rounded-xl bg-primary/10 flex items-center justify-center mx-auto mb-4 mt-2">
                  <item.icon className="h-6 w-6 text-primary" />
                </div>
                <p className="font-semibold text-foreground">{item.title}</p>
                <p className="text-sm text-muted-foreground mt-2 leading-relaxed">{item.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 7. DEMO / SCREENSHOT PLACEHOLDER */}
      <section className="py-20">
        <div className="mx-auto max-w-4xl px-4 sm:px-6">
          <div className="text-center mb-10">
            <Badge variant="outline" className="mb-4">See It In Action</Badge>
            <h2 className="text-3xl font-bold text-foreground">Built for Australian Care Providers, By People Who Understand the Sector</h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Card className="shadow-lg border-primary/20">
              <CardContent className="p-6 space-y-4">
                <div className="h-40 rounded-lg bg-muted flex items-center justify-center">
                  <BarChart3 className="h-16 w-16 text-muted-foreground/30" />
                </div>
                <h3 className="font-semibold text-foreground">Operations Dashboard</h3>
                <p className="text-sm text-muted-foreground">Real-time view of shifts, compliance status, billing, and team performance — all in one place.</p>
              </CardContent>
            </Card>
            <Card className="shadow-lg border-primary/20">
              <CardContent className="p-6 space-y-4">
                <div className="h-40 rounded-lg bg-muted flex items-center justify-center">
                  <FileText className="h-16 w-16 text-muted-foreground/30" />
                </div>
                <h3 className="font-semibold text-foreground">Automated Shift Notes</h3>
                <p className="text-sm text-muted-foreground">Workers complete notes before closing a shift. Families and coordinators are updated automatically within 2 hours.</p>
              </CardContent>
            </Card>
          </div>
        </div>
      </section>

      {/* TESTIMONIALS — intentionally omitted until 3 beta customers approve attribution. */}

      {/* MID-PAGE CTA */}
      <section className="py-16">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 text-center">
          <h2 className="text-3xl font-bold text-foreground">Ready to Eliminate the Admin Overload?</h2>
          <p className="mt-4 text-lg text-muted-foreground">
            See how ProtectorCare can save your team 10–20+ hours a week.
          </p>
          <div className="mt-8">
            <Button size="lg" className="rounded-full text-base px-8 h-13 shadow-lg shadow-primary/25" onClick={() => setDemoOpen(true)}>
              <Calendar className="mr-2 h-4 w-4" />
              Book Your Free Demo
            </Button>
          </div>
        </div>
      </section>

      {/* 9. PRICING — canonical source is /pricing */}
      <section id="pricing" className="py-20 bg-muted/30">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 text-center">
          <Badge variant="outline" className="mb-4">Transparent Pricing</Badge>
          <h2 className="text-3xl font-bold text-foreground">Simple, transparent pricing</h2>
          <p className="mt-4 text-lg text-muted-foreground">
            {fromPrice
              ? <>Per-worker plans {fromPrice.charAt(0).toLowerCase() + fromPrice.slice(1)}, scaling with the size of your team.</>
              : plansFailed
                ? <>Per-worker plans that scale with the size of your team — see full pricing for current prices.</>
                : <>Per-worker plans that scale with the size of your team.</>}{" "}
            No per-claim fees. No surprise bills.
          </p>
          <div className="mt-8">
            <Button asChild size="lg" className="rounded-full">
              <Link to="/software/pricing">See full pricing →</Link>
            </Button>
          </div>
        </div>
      </section>

      {/* 10. COMPARISON */}
      <section className="py-20">
        <div className="mx-auto max-w-4xl px-4 sm:px-6">
          <div className="text-center mb-12">
            <Badge variant="outline" className="mb-4">Compare</Badge>
            <h2 className="text-3xl font-bold text-foreground">ProtectorCare vs The Alternatives</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b">
                  <th className="text-left py-3 pr-4 text-muted-foreground font-medium w-1/3"></th>
                  <th className="text-center py-3 px-4 font-semibold text-primary">ProtectorCare</th>
                  <th className="text-center py-3 px-4 font-medium text-muted-foreground">Hiring Admin Staff</th>
                  <th className="text-center py-3 px-4 font-medium text-muted-foreground">Multiple Tools</th>
                </tr>
              </thead>
              <tbody>
                {[
                  { label: "Monthly cost", protectorcare: fromPrice ?? "See pricing", admin: "$4,000–$6,000+", tools: "$500–$1,500+" },
                  { label: "Setup time", protectorcare: "Days", admin: "Weeks–months", tools: "Weeks" },
                  { label: "NDIS billing automation", protectorcare: true, admin: false, tools: false },
                  { label: "Compliance tracking", protectorcare: true, admin: false, tools: false },
                  { label: "AI-powered automation", protectorcare: true, admin: false, tools: false },
                  { label: "Single system", protectorcare: true, admin: false, tools: false },
                  { label: "Scales without extra hires", protectorcare: true, admin: false, tools: true },
                ].map((row) => (
                  <tr key={row.label} className="border-b">
                    <td className="py-3 pr-4 text-foreground font-medium">{row.label}</td>
                    <td className="py-3 px-4 text-center">
                      {typeof row.protectorcare === "boolean" ? (
                        row.protectorcare ? <CheckCircle2 className="h-5 w-5 text-primary mx-auto" /> : <Minus className="h-5 w-5 text-muted-foreground/40 mx-auto" />
                      ) : (
                        <span className="font-semibold text-primary">{row.protectorcare}</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-center">
                      {typeof row.admin === "boolean" ? (
                        row.admin ? <CheckCircle2 className="h-5 w-5 text-primary mx-auto" /> : <Minus className="h-5 w-5 text-muted-foreground/40 mx-auto" />
                      ) : (
                        <span className="text-muted-foreground">{row.admin}</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-center">
                      {typeof row.tools === "boolean" ? (
                        row.tools ? <CheckCircle2 className="h-5 w-5 text-primary mx-auto" /> : <Minus className="h-5 w-5 text-muted-foreground/40 mx-auto" />
                      ) : (
                        <span className="text-muted-foreground">{row.tools}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* 11. TRUST / SECURITY — honest, no SLA or certification claims */}
      <section className="py-20 bg-muted/30">
        <div className="mx-auto max-w-4xl px-4 sm:px-6">
          <div className="text-center mb-12">
            <Badge variant="outline" className="mb-4">Security & architecture</Badge>
            <h2 className="text-3xl font-bold text-foreground">
              Security-first architecture for Australian care data
            </h2>
            <p className="mt-4 text-lg text-muted-foreground">
              Your participant, child, and resident data is hosted in Australia with
              encryption, row-level isolation, and a full audit log on every action.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
            {[
              { icon: Lock, title: "Encryption + row-level isolation", desc: "Encrypted at rest and in transit. Tenant data isolated at the database row level." },
              { icon: ClipboardCheck, title: "Full audit log", desc: "Every action by every actor traced end-to-end for incident review and audits." },
              { icon: Activity, title: "AU-hosted infrastructure", desc: "Hosted on Supabase in Australian regions. No data leaves the country." },
            ].map((item) => (
              <div key={item.title} className="rounded-xl border bg-card p-5 text-center">
                <div className="h-11 w-11 rounded-xl bg-primary/10 flex items-center justify-center mx-auto mb-3">
                  <item.icon className="h-5 w-5 text-primary" />
                </div>
                <p className="font-semibold text-foreground text-sm">{item.title}</p>
                <p className="text-xs text-muted-foreground mt-1.5 leading-relaxed">{item.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 12. FINAL CTA */}
      <section className="py-20 bg-primary/5">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 text-center">
          <h2 className="text-3xl sm:text-4xl font-bold text-foreground">
            Ready to see ProtectorCare in your workflow?
          </h2>
          <p className="mt-4 text-lg text-muted-foreground">
            Try ProtectorCare free during our beta, or book a 20-minute demo call. We're onboarding
            founding customers across NDIS, Aged Care, and Early Learning.
          </p>
          <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-4">
            <Button
              asChild
              size="lg"
              className="text-base px-8 h-13 rounded-full shadow-lg shadow-primary/25"
            >
              <Link to="/signup">Start free trial</Link>
            </Button>
            <Button
              variant="outline"
              size="lg"
              className="text-base px-8 h-13 rounded-full"
              onClick={() => setDemoOpen(true)}
            >
              <Calendar className="mr-2 h-5 w-5" />
              Book a demo call
            </Button>
          </div>
          <p className="mt-6 text-sm text-muted-foreground">
            Questions?{" "}
            <a href="mailto:hello@prtcas.com.au" className="text-primary hover:underline">
              hello@prtcas.com.au
            </a>{" "}
            ·{" "}
            <Link to="/software/pricing" className="text-primary hover:underline">
              See pricing
            </Link>
          </p>
        </div>
      </section>

      <LandingFooter />
      <DemoRequestModal open={demoOpen} onOpenChange={setDemoOpen} />
    </div>
  );
}
