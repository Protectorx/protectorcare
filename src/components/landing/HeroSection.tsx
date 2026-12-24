import { Calendar, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";

interface HeroSectionProps {
  onBookCall: () => void;
}

// TODO: set VITE_CALENDLY_URL in env to enable Calendly booking; falls back to mailto.
// Read as import.meta.env.VITE_CALENDLY_URL so Vite replaces this one key: the cast and `?.` it replaced made Vite
// inline an env object instead (an empty one in Vite 7, so the link never switched on). Board task SEC3.
const CALENDLY_URL = import.meta.env.VITE_CALENDLY_URL as string | undefined;
const DEMO_MAILTO =
  "mailto:hello@prtcas.com.au?subject=ProtectorCare%20demo%20request&body=Hi%2C%20I%27d%20like%20to%20see%20a%20demo%20of%20ProtectorCare.%20My%20organisation%20is%20%5B...%5D%20with%20%5BX%5D%20active%20clients.";

const TRUST_BULLETS = [
  "Built in Australia for Australian providers",
  "Currently in beta · GA Q2 2027 · onboarding founding customers now",
  "Security-first architecture · encryption · audit log · row-level isolation",
  "Hosted on AU infrastructure (Supabase)",
  "Free during beta · no credit card · cancel anytime",
];

export function HeroSection({ onBookCall }: HeroSectionProps) {
  const handleDemo = () => {
    if (CALENDLY_URL) {
      window.open(CALENDLY_URL, "_blank", "noopener,noreferrer");
    } else {
      // Prefer in-app modal if no Calendly configured
      onBookCall();
    }
  };

  return (
    <section className="relative overflow-hidden bg-background pt-28 pb-16 lg:pt-36 lg:pb-20">
      <div className="absolute inset-0 bg-gradient-to-br from-primary/5 via-transparent to-primary/3 pointer-events-none" />
      <div className="absolute top-20 left-1/2 -translate-x-1/2 w-[700px] h-[700px] rounded-full bg-primary/5 blur-3xl pointer-events-none" />

      <div className="relative mx-auto max-w-4xl px-4 sm:px-6 text-center">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/10 border border-primary/20 text-xs font-semibold text-primary mb-5">
          <Sparkles className="h-3.5 w-3.5" />
          NDIS · Aged Care
        </div>
        <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-foreground leading-tight">
          The all-in-one care platform built for{" "}
          <span className="text-primary">Australian providers.</span>
        </h1>

        <p className="mt-6 max-w-2xl mx-auto text-lg text-muted-foreground leading-relaxed">
          Stop stitching together rostering, claims, compliance, and family
          communication across five tools. ProtectorCare gives small and mid-size
          providers a single platform that scales across one segment or
          both — with PRODA and SCHADS built in.
        </p>

        <div className="mt-10 flex flex-col sm:flex-row items-center justify-center gap-4">
          <Button
            asChild
            size="lg"
            className="text-base px-8 h-13 rounded-full shadow-lg shadow-primary/25"
          >
            <Link to="/signup">Start free trial</Link>
          </Button>
          {CALENDLY_URL ? (
            <Button
              variant="outline"
              size="lg"
              className="text-base px-8 h-13 rounded-full"
              onClick={handleDemo}
            >
              <Calendar className="mr-2 h-4 w-4" />
              Book a demo call
            </Button>
          ) : (
            <Button
              variant="outline"
              size="lg"
              className="text-base px-8 h-13 rounded-full"
              onClick={onBookCall}
            >
              <Calendar className="mr-2 h-4 w-4" />
              Book a demo call
            </Button>
          )}
        </div>

        <ul className="mt-10 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm text-muted-foreground">
          {TRUST_BULLETS.map((b) => (
            <li key={b} className="flex items-center gap-1.5">
              <span className="text-primary">✓</span>
              <span>{b}</span>
            </li>
          ))}
        </ul>

        <p className="mt-8 mx-auto max-w-2xl text-sm text-muted-foreground bg-primary/5 border border-primary/15 rounded-xl px-4 py-3">
          We're in beta — founding customers get permanent discounted pricing when we
          launch GA in Q2 2027.{" "}
          <a href="/software/pricing" className="text-primary font-medium hover:underline">See pricing details</a>.
        </p>
      </div>
    </section>
  );
}
