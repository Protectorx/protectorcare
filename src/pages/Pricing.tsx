import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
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
import { DemoRequestModal } from "@/components/landing/DemoRequestModal";
import { QueryError } from "@/components/QueryError";
import { readSignupPrefill } from "@/lib/subcontractor-eligibility";

const PLAN_TAGLINES: Record<PlanCode, string> = {
  starter: "For small care teams delivering, documenting and claiming",
  professional: "For growing providers hiring, reporting and scaling their roster",
  business: "For established providers running the full commercial operation",
  multi_segment: "Retired tier — kept for legacy subscriptions",
  enterprise: "For multi-site groups with governance, SSO and unlimited scale",
};

// Pricing v4 (2026-09-23): per worker, minimum 5, unlimited clients. The worker definition here
// must match tenant_billable_seats() in the database — that function is what checkout bills.
const WORKER_TOOLTIP =
  "A billable worker is an active employee record in your workspace — anyone you roster, pay or track. Terminated or archived staff don't count. Office admins without an employee record aren't billed. Minimum 5 per plan.";

const FAQS: Array<{ q: string; a: string }> = [
  {
    q: "What counts as a billable worker?",
    a: "Any active employee record in your workspace — the people you roster, pay or track. Terminated or archived staff drop off automatically. Office admins who aren't set up as employees aren't billed. Every self-serve plan has a five-worker minimum.",
  },
  {
    q: "How is my worker count billed?",
    a: "Before each invoice we count your active workers and bill that many — never fewer than five. Add workers any time: nothing is charged mid-cycle, and the next invoice reflects the new count. Annual plans are trued up at renewal. You can see the live count and sync it to Stripe from Settings → Subscription.",
  },
  {
    q: "Are PRODA submissions really included with no per-claim fee?",
    a: "Yes. We do not charge per claim, per transaction, or per submission. Some competitors hide claiming behind a separate subscription tier — we don't.",
  },
  {
    q: "Can I switch capabilities on or off later?",
    a: "Yes. Go to Settings → Care Services and toggle any capability. Disabling preserves your data — you can re-enable any time and pick up where you left off.",
  },
  {
    q: "How does this compare with ShiftCare?",
    a: "ShiftCare charges per user, office staff included: its Basic plan is $8 to $9 per user per month, and PRODA claiming, the family portal and incident management sit on Premium at $20 to $25, with Support at Home a further $5 per client. ProtectorCare Starter is A$9 per worker with in-platform claiming, the family portal, compliance docs and AI onboarding included. Office admins who aren't rostered don't count, and every tier has unlimited participants, so a growing caseload never changes your bill.",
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
    q: "How does the 30-day trial work?",
    a: "Every workspace starts with 30 days free — no card needed. Pick any tier and switch between them as often as you like during the trial. Add payment details whenever you're ready: you won't be charged until the trial ends. If the trial ends before payment details are added, your data stays safe but access pauses until an admin adds them. Your fair-use AI onboarding allowance applies during the trial.",
  },
];

export default function Pricing() {
  const [cycle, setCycle] = useState<BillingCycle>("monthly");
  const navigate = useNavigate();
  // BR-1: a registered provider sent here from /join (not a subcontractor) — their details are kept for sign-up.
  const [search] = useSearchParams();
  const fromJoin = search.get("registered") === "1";
  const prefill = useMemo(() => (fromJoin ? readSignupPrefill() : null), [fromJoin]);
  const { data: plans = [], isLoading, error: plansError, refetch: refetchPlans, isFetching: plansFetching } = useSubscriptionPlans();
  const [demoOpen, setDemoOpen] = useState(false);
  // Enterprise "Contact sales" opens the same Turnstile-protected form in sales mode (a lead for PRTCAS).
  const [salesOpen, setSalesOpen] = useState(false);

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
      setSalesOpen(true);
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
          content="Simple per-worker pricing for ProtectorCare. From A$9 per worker per month (ex GST), minimum 5 workers, unlimited participants. 30-day free trial, no card to start."
        />
        <meta property="og:title" content="Pricing — ProtectorCare" />
        <meta
          property="og:description"
          content="NDIS and aged care operations software. From A$9 per worker per month. Unlimited participants, no per-claim fees."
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
            Simple per-worker pricing.
          </h1>
          <p className="mt-5 text-lg text-muted-foreground">
            From A$9 per worker per month, minimum 5 workers. Unlimited participants. No per-claim fees.
            All prices are in AUD and exclude GST.
            Built for Australian NDIS and aged care providers.
          </p>
          {fromJoin && (
            <div className="mt-6 rounded-md border border-primary/30 bg-primary/5 p-3 text-left text-sm" role="status" data-testid="registered-provider-route">
              <p className="font-semibold text-foreground">You're a registered provider — choose a plan for your own tenancy</p>
              <p className="mt-1 text-muted-foreground">
                Registered NDIS and aged care providers don't join as PRTCAS subcontractors; they work under their own registration.
                {prefill ? ` We've kept ${prefill.legal_name}'s details for sign-up.` : ""}
              </p>
            </div>
          )}
          <div className="mt-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5"><Check className="h-4 w-4 text-primary" /> 30-day free trial, no card to start</span>
            <span className="inline-flex items-center gap-1.5"><Check className="h-4 w-4 text-primary" /> Switch plans freely during the trial</span>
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
              {/* Annual is exactly 10 x monthly per worker, i.e. two months free. Keep this badge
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
          ) : plansError ? (
            <QueryError what="our plans and prices" error={plansError} onRetry={() => refetchPlans()} retrying={plansFetching} />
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
                                <span
                                  className="text-4xl font-bold text-foreground"
                                  data-testid={`plan-price-${plan.code}`}
                                >
                                  Custom
                                </span>
                              </div>
                              <p className="mt-1 text-xs text-muted-foreground">Volume per-worker pricing · custom contract</p>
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
                                <span className="text-sm text-muted-foreground">/worker/month</span>
                              </div>
                              {cycle === "annual" && plan.annual_price_cents != null && (
                                <p className="mt-1 text-xs text-muted-foreground">
                                  Billed annually as {formatAud(plan.annual_price_cents)} per worker · minimum {plan.min_seats} workers
                                </p>
                              )}
                              {cycle === "monthly" && (
                                <p className="mt-1 text-xs text-muted-foreground">AUD per worker, billed monthly · minimum {plan.min_seats} workers</p>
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
                                {/minimum \d+ workers/i.test(feat) && (
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <button
                                        type="button"
                                        className="ml-1 inline-flex align-middle text-muted-foreground hover:text-foreground"
                                        aria-label="What counts as a worker?"
                                      >
                                        <HelpCircle className="h-3.5 w-3.5" />
                                      </button>
                                    </TooltipTrigger>
                                    <TooltipContent className="max-w-xs">
                                      <p className="text-xs">{WORKER_TOOLTIP}</p>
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
                          {isEnterprise ? "Contact sales" : "Start free trial"}
                          <ArrowRight className="ml-1 h-4 w-4" />
                        </Button>
                      </CardContent>
                    </Card>
                  );
                })}
              </TooltipProvider>
            </div>
          )}

          {/* WORKER-COUNT NOTE — below the cards, above the matrix */}
          <p className="mt-6 text-center text-xs text-muted-foreground max-w-2xl mx-auto">
            Add workers any time. Before each invoice we count your active workers and bill that many — never fewer than five, and nothing mid-cycle. Terminated staff drop off automatically.
          </p>
        </div>
      </section>

      {/* ADD-ON + PROVIDER PATHS — Pricing design */}
      <section className="px-4 sm:px-6 pb-12">
        <div className="mx-auto max-w-6xl space-y-8">
          <Card className="border-l-4 border-l-primary">
            <CardContent className="flex flex-wrap items-start gap-6 p-6">
              <div className="min-w-[280px] flex-1">
                <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-primary">Add-on · every paid plan</div>
                <h2 className="mt-1 text-lg font-bold text-foreground">Connect your own AI — free</h2>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  Bring your own AI: connect Claude or ChatGPT through an MCP endpoint or your own API key. AI-assisted onboarding and assistants then run through your connection, beyond the fair-use allowance included in every paid plan. Without one, onboarding falls back to the full manual flow once the allowance is used.
                </p>
              </div>
              <Button asChild variant="secondary"><Link to="/signup">Start free trial</Link></Button>
            </CardContent>
          </Card>

          <div className="grid overflow-hidden rounded-lg border sm:grid-cols-2" data-testid="provider-paths">
            <div className="p-6 sm:border-r">
              <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">NDIS registered provider</div>
              <h2 className="mt-1 text-lg font-bold text-foreground">Claim your own tenancy</h2>
              <p className="mt-2 mb-4 text-sm leading-relaxed text-muted-foreground">
                Sign up on any plan above — your own branded workspace, with your workers, clients and portals under your registration.
              </p>
              <Button asChild><Link to="/signup">Registered provider</Link></Button>
            </div>
            <div className="border-t p-6 sm:border-t-0">
              <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Unregistered provider</div>
              <h2 className="mt-1 text-lg font-bold text-foreground">Operate under the PRTCAS umbrella</h2>
              <p className="mt-2 mb-4 text-sm leading-relaxed text-muted-foreground">
                Unregistered providers join as PRTCAS subcontractors. PRTCAS onboards you (ABN, insurance, agreement, screening) and you claim through PRTCAS.
              </p>
              <Button asChild variant="secondary"><Link to="/join?as=provider">Unregistered provider</Link></Button>
            </div>
          </div>

          <p className="max-w-4xl text-xs leading-relaxed text-muted-foreground">
            <b className="text-foreground">Fine print.</b> Every plan includes the platform: dashboard, settings, reporting and module management. One AI extraction is one AI-assisted onboarding (care plan and medical summary read). AI-suggested fields are always confirmed by a person before they are used.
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
          <h2 className="text-3xl sm:text-4xl font-bold text-foreground">30 days free. No card to start.</h2>
          <p className="mt-3 text-muted-foreground">
            Start on any tier, switch freely while you trial, and add payment details when you're ready — you're not charged until the 30 days are up. Migration assistance included on annual and Enterprise.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Button asChild size="lg" className="rounded-full">
              <Link to="/signup">Start free trial</Link>
            </Button>
            <Button size="lg" variant="outline" className="rounded-full" onClick={() => setDemoOpen(true)}>
              Book a demo
            </Button>
          </div>
        </div>
      </section>

      <LandingFooter />
      <DemoRequestModal open={demoOpen} onOpenChange={setDemoOpen} />
      <DemoRequestModal open={salesOpen} onOpenChange={setSalesOpen} mode="contact_sales" plan="enterprise" />
    </div>
  );
}