// Web client / family portal → the way into the care app (/m/p, /m/f), which is where visits with
// cancellation, care notes, the budget by funding route, invoices to approve, messages with the
// coordinator, plan & goals, updates and family sharing live. It works in any browser, phone or
// desktop. The participant's first-sign-in family-sharing choice is surfaced here too, so a
// participant who only ever uses the web portal is still asked.
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Smartphone, Users } from "lucide-react";
import { mcall } from "@/hooks/use-mobile-portal";
import { portalError, portalHomePath, type PortalContext } from "@/lib/mobile-portal";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

export function CareAppCard() {
  const { user } = useAuth();
  const q = useQuery({ queryKey: ["mp-context", user?.id], enabled: !!user, queryFn: () => mcall<PortalContext>("mportal_context") });
  if (!user || q.isLoading) return null;
  if (q.isError) {
    return (
      <Card><CardContent className="py-4 text-sm flex items-center justify-between gap-3">
        <span className="text-muted-foreground">Couldn’t check your care app access — {portalError(q.error)}</span>
        <Button size="sm" variant="outline" onClick={() => q.refetch()}>Try again</Button>
      </CardContent></Card>
    );
  }
  const ctx = q.data;
  if (!ctx?.role || ctx.role === "coordinator") return null;
  const home = portalHomePath(ctx)!;
  const pending = ctx.role === "participant" ? ctx.consent_pending ?? [] : [];
  const family = ctx.role === "family";
  const full = !family || ctx.scope === "full";
  const items = [
    "visits (and cancelling one)", "care notes", ...(full ? [ctx.funding === "aged_care" ? "statements" : "budget & invoices"] : []),
    "messages with the coordinator", "plan & goals", "updates", ...(family ? [] : ["family sharing"]),
  ];
  return (
    <Card className="border-primary/20">
      <CardContent className="py-4 space-y-3">
        {pending.length > 0 && (
          <div className="rounded-md border border-primary/40 bg-primary/5 p-3 text-sm">
            <div className="font-medium flex items-center gap-2"><Users className="h-4 w-4" /> Choose what your family can see</div>
            <p className="text-xs text-muted-foreground mt-1">
              {pending.map((p) => p.name).join(", ")} {pending.length === 1 ? "is" : "are"} listed as your nominated contact. Until you choose, they see visit times only.
            </p>
            <Button asChild size="sm" className="mt-2"><Link to="/m/consent">Choose now</Link></Button>
          </div>
        )}
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <div className="text-sm font-medium flex items-center gap-2"><Smartphone className="h-4 w-4" /> {family ? `${ctx.client?.first_name ?? "Their"}’s care app` : "Your care app"}</div>
            <p className="text-xs text-muted-foreground mt-1">Works on your phone or this browser: {items.join(", ")}.</p>
          </div>
          <Button asChild size="sm"><Link to={home}>Open</Link></Button>
        </div>
      </CardContent>
    </Card>
  );
}
