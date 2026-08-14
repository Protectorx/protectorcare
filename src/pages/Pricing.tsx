import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { Shield, Check, HelpCircle, ArrowRight, Sparkles, Menu } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { Card, CardContent } from "@/components/ui/card";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { LandingFooter } from "@/components/landing/LandingFooter";
import { useSubscriptionPlans } from "@/hooks/use-subscription-plans";
import { formatAud, type BillingCycle, type PlanCode } from "@/lib/plan-schemas";
import { PricingComparisonMatrix } from "@/components/pricing/PricingComparisonMatrix";

const PLAN_TAGLINES: Record<PlanCode, string> = {
  starter: "For small care teams delivering, documenting and claiming",
  professional: "For growing providers hiring, reporting and scaling their roster",
  business: "For established providers running the full commercial operation",
  multi_segment: "Retired tier — kept for legacy subscriptions",
  enterprise: "For multi-site groups with governance, SSO and unlimited scale",
};

const ACTIVE_TOOLTIP =
  "Active = a client/participant/child with status 'active' AND at least one shift, session, or service event in the last 90 days. Archived clients, leads, or long-suspended don't count.";

const FAQS: Array<{ q: string; a: string }> = [
  {
    q: 'What counts as an "active client"?',
    a: "An active client/participant/child has status 'active' AND at least one shift, session, or service event in the last 90 days. Archived, deceased, or long-suspended clients don't count toward your limit.",
  },
  {
    q: "What if I exceed the active client limit?",
    a: "We don't lock you out. You'll get an in-app prompt to upgrade when you cross your limit. We also offer flex overage at $3.50 per additional active client per month, billed in arrears, so you can keep operating while you decide whether to upgrade tiers.",
  },
  {
    q: "Are PRODA and CCS submissions really included with no per-claim fee?",
    a: "Yes. We do not charge per claim, per transaction, or per submission. Some competitors hide claiming behind a separate subscription tier — we don't.",
  },
  {
    q: "Can I switch capabilities on or off later?",
    a: "Yes. Go to Settings → Care Services and toggle any capability. Disabling preserves your data — you can re-enable any time and pick up where you left off.",
  },
  {
    q: "Why is ProtectorCare priced higher than per-user tools like ShiftCare?",
    a: "Per-user tools punish you for hiring. We charge per active participant or child instead, so staff growth is free. For a provider with 15 carers and 50 participants, ShiftCare's $9/user/mo seat model costs $135/mo for staff alone — before claiming, family portal, or compliance modules sold separately. ProtectorCare Growth at $549/mo covers up to 90 active participants across two care segments. Most providers find the per-active model cheaper at scale and far simpler to forecast.",
  },
  {
    q: "Is there a setup fee or contract minimum?",
    a: "No setup fee. No contract minimum on monthly billing — cancel any time. Annual billing gives you two months free versus paying monthly, but commits to a 12-month term. Migration assistance is included on annual plans and on Enterprise; it's a $499 add-on on monthly Starter, Growth, and Business.",
  },
  {
    q: "Do you offer discounts for charities or NFPs?",
    a: "Yes — 15% discount for NDIS-registered NFPs and registered charities. Contact us with your ABN.",
  },
  {
    q: "How does the free month work?",
    a: "Every paid tier starts with one month free. A card is required to begin, and you are charged on day 30 unless you cancel before then. Your fair-use AI onboarding allowance applies during the trial.",
  },
];

export default function Pricing() {
  const [cycle, setCycle] = useState<BillingCycle>("monthly");
  const navigate = useNavigate();
  const { data: plans = [], isLoading } = useSubscriptionPlans();

  // Stable rendering order Starter -> Growth -> Business -> Enterprise. multi_segment is retired
  // (is_public=false) and is excluded both by omission here and by the is_public guard, so a
  // de-listed tier can never reappear on the public page.
  const ordered = useMemo(() => {
    const order: PlanCode[] = ["starter", "professional", "business", "enterprise"];
    return order
      .map((code) => plans.find((p) => p.code === code && p.is_public))
      .filter((p): p is NonNullable<typeof p> => !!p);
  }, [plans]);

  const startTrial = (code: PlanCode) => {
    if (code === "enterprise") {
      window.location.href =
        "mailto:hello@prtcas.com.au?subject=Enterprise%20enquiry";
      return;
    }
    // Stash the plan so the OnboardingWizard can record it after atomic-onboard succeeds.
    try {
      sessionStorage.setItem("protectorcare:pending_plan", code);
    } catch {
      /* ignore */
    }
    navigate(`/signup?plan=${code}`);
  };

  return (
    <div className="min-h-screen bg-background">
      <Helmet>
        <title>Pricing — ProtectorCare</title>
        <meta
          name="description"
          content="Simple, transparent pricing for ProtectorCare. Pay for active participants, not staff seats. One month free on any paid tier — no charge until day 30."
        />
        <meta property="og:title" content="Pricing — ProtectorCare" />
        <meta
          property="og:description"
          content="NDIS and aged care operations software. Pricing from $299/month. Pay per active participant, not per staff seat."
        />
        <link rel="canonical" href="https://prtcas.com.au/pricing" />
      </Helmet>

      {/* NAV — mirrors landing page */}
      <nav className="fixed top-0 inset-x-0 z-50 border-b bg-background/80 backdrop-blur-lg">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2">
            <div className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center">
              <Shield className="h-4 w-4 text-primary-foreground" />
            </div>
            <span className="font-bold text-lg text-foreground">ProtectorCare</span>
          </Link>
          <div className="hidden md:flex items-center gap-8 text-sm text-muted-foreground">
            <Link to="/" className="hover:text-foreground transition-colors">Home</Link>
            <Link to="/software/pricing" className="text-foreground font-medium">Pricing</Link>
            <Link to="/family" className="hover:text-foreground transition-colors">Family Portal</Link>
          </div>
          <div className="flex items-center gap-3">
            <Link to="/login" className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors hidden sm:inline">Sign In</Link>
            <Button asChild className="rounded-full hidden sm:inline-flex" size="sm">
              <Link to="/signup">Get started</Link>
            </Button>
            <Sheet>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open menu">
                  <Menu className="h-5 w-5" />
                </Button>
              </SheetTrigger>
              <SheetContent side="right" className="w-72">
                <nav className="mt-8 flex flex-col gap-4 text-base">
                  <Link to="/" className="text-foreground hover:text-primary">Home</Link>
                  <Link to="/software/pricing" className="text-foreground hover:text-primary">Pricing</Link>
                  <Link to="/family" className="text-foreground hover:text-primary">Family Portal</Link>
                  <div className="border-t pt-4 flex flex-col gap-3">
                    <Link to="/login" className="text-foreground hover:text-primary">Sign In</Link>
                    <Button asChild className="rounded-full w-full"><Link to="/signup">Get started</Link></Button>
                  </div>
                </nav>
              </SheetContent>
            </Sheet>
          </div>
        </div>
      </nav>

      {/* HERO */}
      <section className="pt-32 pb-12 px-4 sm:px-6">
        <div className="mx-auto max-w-3xl text-center">
          <Badge variant="outline" className="mb-4">Pricing</Badge>
          <h1 className="text-4xl sm:text-5xl font-bold text-foreground tracking-tight">
            Pay for participants, not seats.
          </h1>
          <p className="mt-5 text-lg text-muted-foreground">
            Unlimited staff. No per-claim fees. Switch on care segments as you grow.
            Built for Australian NDIS, Aged Care and Childcare providers.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5"><Check className="h-4 w-4 text-primary" /> 1 month free on any paid tier</span>
            <span className="inline-flex items-center gap-1.5"><Check className="h-4 w-4 text-primary" /> Cancel before day 30</span>
            <span className="inline-flex items-center gap-1.5"><Check className="h-4 w-4 text-primary" /> Cancel any time</span>
          </div>
        </div>
      </section>

      {/* BILLING TOGGLE */}
      <section className="px-4 sm:px-6">
        <div className="mx-auto max-w-md">
          <div className="inline-flex w-full rounded-full border bg-muted/40 p-1">
            <button
              type="button"
              onClick={() => setCycle("monthly")}
              className={cn(
                "flex-1 rounded-full px-4 py-2 text-sm font-medium transition-colors",
                cycle === "monthly" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
              aria-pressed={cycle === "monthly"}
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setCycle("annual")}
              className={cn(
                "flex-1 rounded-full px-4 py-2 text-sm font-medium transition-colors inline-flex items-center justify-center gap-2",
                cycle === "annual" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
              aria-pressed={cycle === "annual"}
            >
              Annual
              {/* Pricing v3: annual is exactly 10 x monthly, i.e. two months free. Keep this badge
                  and the stored annual_price_cents in lockstep — they disagreed before v3. */}
              <Badge variant="secondary" className="text-[10px] px-1.5">2 months free</Badge>
            </button>
          </div>
        </div>
      </section>

      {/* TIER CARDS */}
      <section className="px-4 sm:px-6 py-10">
        <div className="mx-auto max-w-6xl">
          {isLoading ? (
            <div className="text-center text-muted-foreground py-20">Loading plans…</div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6" data-testid="tier-grid">
              <TooltipProvider>
                {ordered.map((plan) => {
                  const isPopular = plan.code === "professional";
                  const isEnterprise = plan.code === "enterprise";
                  const monthlyDisplayCents =
                    cycle === "annual" && plan.annual_price_cents != null
                      ? Math.round(plan.annual_price_cents / 12)
                      : plan.monthly_price_cents;

                  return (
                    <Card
                      key={plan.code}
                      data-testid={`plan-card-${plan.code}`}
                      className={cn(
                        "relative flex flex-col",
                        isPopular && "border-primary shadow-lg ring-1 ring-primary/20",
                      )}
                    >
                      {isPopular && (
                        <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                          <Badge className="rounded-full px-3 py-1 gap-1">
                            <Sparkles className="h-3 w-3" />
                            Most popular
                          </Badge>
                        </div>
                      )}
                      <CardContent className="p-6 flex flex-col flex-1">
                        <h2 className="text-lg font-semibold text-foreground">{plan.display_name}</h2>
                        <p className="mt-1 text-sm text-muted-foreground min-h-[2.5rem]">
                          {PLAN_TAGLINES[plan.code]}
                        </p>

                        <div className="mt-6 min-h-[5rem]">
                          {isEnterprise ? (
                            <>
                              <div className="flex items-baseline gap-1">
                                <span className="text-sm text-muted-foreground">From</span>
                                <span
                                  className="text-4xl font-bold text-foreground"
                                  data-testid={`plan-price-${plan.code}`}
                                >
                                  {formatAud(monthlyDisplayCents ?? 199900)}
                                </span>
                                <span className="text-sm text-muted-foreground">/month</span>
                              </div>
                              <p className="mt-1 text-xs text-muted-foreground">Custom annual contract</p>
                            </>
                          ) : (
                            <>
                              <div className="flex items-baseline gap-1">
                                <span
                                  className="text-4xl font-bold text-foreground"
                                  data-testid={`plan-price-${plan.code}`}
                                >
                                  {formatAud(monthlyDisplayCents)}
                                </span>
                                <span className="text-sm text-muted-foreground">/month</span>
                              </div>
                              {cycle === "annual" && plan.annual_price_cents != null && (
                                <p className="mt-1 text-xs text-muted-foreground">
                                  Billed annually as {formatAud(plan.annual_price_cents)}
                                </p>
                              )}
                              {cycle === "monthly" && (
                                <p className="mt-1 text-xs text-muted-foreground">AUD, billed monthly</p>
                              )}
                            </>
                          )}
                        </div>

                        <ul className="mt-6 space-y-2 text-sm flex-1">
                          {plan.features.map((feat, i) => (
                            <li key={i} className="flex items-start gap-2">
                              <Check className="h-4 w-4 text-primary mt-0.5 shrink-0" />
                              <span className="text-foreground/90">
                                {feat}
                                {/active clients/i.test(feat) && (
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <button
                                        type="button"
                                        className="ml-1 inline-flex align-middle text-muted-foreground hover:text-foreground"
                                        aria-label="What is an active client?"
                                      >
                                        <HelpCircle className="h-3.5 w-3.5" />
                                      </button>
                                    </TooltipTrigger>
                                    <TooltipContent className="max-w-xs">
                                      <p className="text-xs">{ACTIVE_TOOLTIP}</p>
                                    </TooltipContent>
                                  </Tooltip>
                                )}
                              </span>
                            </li>
                          ))}
                        </ul>

                        <Button
                          className="mt-6 w-full rounded-full"
                          variant={isPopular ? "default" : isEnterprise ? "outline" : "secondary"}
                          onClick={() => startTrial(plan.code)}
                          data-testid={`plan-cta-${plan.code}`}
                        >
                          {isEnterprise ? "Book a call" : "Start free trial"}
                          <ArrowRight className="ml-1 h-4 w-4" />
                        </Button>
                      </CardContent>
                    </Card>
                  );
                })}
              </TooltipProvider>
            </div>
          )}

          {/* OVERAGE NOTE — below the cards, above the matrix */}
          <p className="mt-6 text-center text-xs text-muted-foreground max-w-2xl mx-auto">
            Need more active clients than your plan allows? Flex overage is $3.50 per additional active per month, billed in arrears. No hard cap, no surprises — upgrade when it makes sense.
          </p>
        </div>
      </section>

      {/* COMPARISON MATRIX */}
      <section className="px-4 sm:px-6 py-12 bg-muted/20">
        <div className="mx-auto max-w-6xl">
          <div className="text-center mb-10">
            <h2 className="text-2xl sm:text-3xl font-bold text-foreground">Compare every feature</h2>
            <p className="mt-3 text-muted-foreground">Everything you get on each plan, side by side.</p>
          </div>
          <PricingComparisonMatrix />
        </div>
      </section>

      {/* FAQ */}
      <section className="px-4 sm:px-6 py-16">
        <div className="mx-auto max-w-3xl">
          <h2 className="text-2xl sm:text-3xl font-bold text-foreground text-center">Frequently asked questions</h2>
          <Accordion type="single" collapsible className="mt-8">
            {FAQS.map((f, i) => (
              <AccordionItem key={i} value={`q${i}`}>
                <AccordionTrigger className="text-left">{f.q}</AccordionTrigger>
                <AccordionContent className="text-muted-foreground leading-relaxed">{f.a}</AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </div>
      </section>

      {/* FINAL CTA */}
      <section className="px-4 sm:px-6 py-16 bg-primary/5 border-y">
        <div className="mx-auto max-w-3xl text-center">
          <h2 className="text-3xl sm:text-4xl font-bold text-foreground">One month free. No charge until day 30.</h2>
          <p className="mt-3 text-muted-foreground">
            Start on any paid tier and pay nothing for 30 days. Cancel before day 30 and you are not charged. Migration assistance included on annual and Enterprise.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Button asChild size="lg" className="rounded-full">
              <Link to="/signup">Start free trial</Link>
            </Button>
            <Button asChild size="lg" variant="outline" className="rounded-full">
              <a href="mailto:hello@prtcas.com.au?subject=Demo%20request">Book a 20-min demo</a>
            </Button>
          </div>
        </div>
      </section>

      <LandingFooter />
    </div>
  );
}