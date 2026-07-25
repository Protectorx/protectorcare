import { Link } from "react-router-dom";
import { ShieldAlert, MessageSquareHeart, Scale, EyeOff } from "lucide-react";

// Compact entry points to the public safety/feedback/disclosure forms. The public pages accept
// anonymous submissions, so they work the same whether opened from a portal or the marketing site.
const LINKS = [
  { to: "/incidents", label: "Report an incident", icon: ShieldAlert },
  { to: "/feedback", label: "Give feedback", icon: MessageSquareHeart },
  { to: "/complaints", label: "Make a complaint", icon: Scale },
  { to: "/whistleblower", label: "Whistleblower", icon: EyeOff },
];

export function SpeakUpLinks({ title = "Report or give feedback", className = "" }: { title?: string; className?: string }) {
  return (
    <div className={`rounded-lg border border-border bg-card p-4 ${className}`}>
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="mt-0.5 text-xs text-muted-foreground">Raise a concern, share feedback, or make a confidential disclosure. Complaints and disclosures never affect your supports, and you can stay anonymous.</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {LINKS.map((l) => (
          <Link key={l.to} to={l.to} className="flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm font-medium transition hover:border-primary/40 hover:bg-secondary/40">
            <l.icon className="h-4 w-4 text-primary" /> {l.label}
          </Link>
        ))}
      </div>
    </div>
  );
}
