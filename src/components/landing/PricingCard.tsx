import { Check } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

interface PricingCardProps {
  plan: string;
  price: string;
  period: string;
  description: string;
  features: string[];
  highlighted?: boolean;
  ctaLabel?: string;
  ctaLink?: string;
  onRequestDemo?: () => void;
}

export function PricingCard({ plan, price, period, description, features, highlighted, ctaLabel = "Get Started", ctaLink = "/signup", onRequestDemo }: PricingCardProps) {
  return (
    <div className={`relative rounded-2xl border p-8 flex flex-col ${highlighted ? "border-primary bg-card shadow-xl shadow-primary/10 scale-105" : "bg-card"}`}>
      {highlighted && (
        <Badge className="absolute -top-3 left-1/2 -translate-x-1/2 bg-primary text-primary-foreground">
          Most Popular
        </Badge>
      )}
      <h3 className="text-lg font-semibold text-foreground">{plan}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      <div className="mt-6">
        <span className="text-4xl font-bold text-foreground">{price}</span>
        <span className="text-muted-foreground text-sm">/{period}</span>
      </div>
      <ul className="mt-8 flex-1 space-y-3">
        {features.map((f) => (
          <li key={f} className="flex items-start gap-2 text-sm text-muted-foreground">
            <Check className="h-4 w-4 text-success shrink-0 mt-0.5" />
            {f}
          </li>
        ))}
      </ul>
      {onRequestDemo ? (
        <Button className="mt-8 w-full rounded-full" variant="outline" onClick={onRequestDemo}>
          {ctaLabel}
        </Button>
      ) : (
        <Button asChild className={`mt-8 w-full rounded-full`} variant={highlighted ? "default" : "outline"}>
          <Link to={ctaLink}>{ctaLabel}</Link>
        </Button>
      )}
    </div>
  );
}
