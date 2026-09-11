import { Construction, ArrowLeft } from "lucide-react";
import { useLocation, Link } from "react-router-dom";
import { MODULE_REGISTRY, CATEGORY_LABELS } from "@/lib/modules";
import { getModuleDetails } from "@/lib/module-details";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Check, Crown } from "lucide-react";
import { StubBanner } from "@/components/StubBanner";

export default function ModulePlaceholder() {
  const location = useLocation();
  const path = location.pathname.slice(1);
  const mod = MODULE_REGISTRY.find((m) => m.route === `/${path}`);

  if (!mod) {
    const name = path.charAt(0).toUpperCase() + path.slice(1).replace(/-/g, " ");
    return (
      <div className="max-w-3xl mx-auto space-y-6">
        <StubBanner message={`"${name}" is not yet implemented. This is a placeholder route.`} />
        <div className="flex flex-col items-center justify-center min-h-[40vh] text-center">
          <div className="h-16 w-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-4">
            <Construction className="h-8 w-8 text-primary" />
          </div>
          <h1 className="text-2xl font-bold mb-2">{name}</h1>
          <p className="text-muted-foreground max-w-md">
            This module is under development. It will be available in a future release.
          </p>
        </div>
      </div>
    );
  }

  const details = getModuleDetails(mod);
  const Icon = mod.icon;

  return (
    <div className="space-y-8 max-w-3xl mx-auto">
      <StubBanner
        message={`The "${mod.name}" module is a placeholder. UI is mocked and no production data is being read or written.`}
      />
      <div className="flex items-start gap-4">
        <div className="h-14 w-14 rounded-2xl bg-primary/10 flex items-center justify-center shrink-0">
          <Icon className="h-7 w-7 text-primary" />
        </div>
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold">{mod.name}</h1>
            <Badge variant="outline">{CATEGORY_LABELS[mod.category]}</Badge>
            {mod.isPaid && (
              <Badge variant="secondary" className="bg-warning/10 text-warning-emphasis border-warning/30">
                <Crown className="h-3 w-3 mr-1" /> Premium
              </Badge>
            )}
            {mod.status === "coming_soon" && (
              <Badge variant="secondary">Coming Soon</Badge>
            )}
          </div>
          <p className="text-muted-foreground mt-1">{details.longDescription}</p>
        </div>
      </div>

      <Card>
        <CardContent className="pt-6">
          <h3 className="font-semibold mb-4">Key Features</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {details.features.map((f, i) => (
              <div key={i} className="flex items-start gap-2 text-sm text-muted-foreground">
                <Check className="h-4 w-4 text-success shrink-0 mt-0.5" />
                {f}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card className="border-dashed">
        <CardContent className="pt-6 flex flex-col items-center text-center py-12">
          <Construction className="h-10 w-10 text-muted-foreground mb-4" />
          <h3 className="font-semibold text-lg mb-1">Module Under Development</h3>
          <p className="text-sm text-muted-foreground max-w-md mb-4">
            {mod.status === "coming_soon"
              ? "This module is being built and will be available in a future release."
              : "This module is available for installation. Full functionality is coming soon."}
          </p>
          <div className="flex gap-3">
            <Button variant="outline" asChild>
              <Link to="/app-store">
                <ArrowLeft className="h-4 w-4 mr-1" /> Back to App Store
              </Link>
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="text-center text-xs text-muted-foreground">
        <p>v{mod.version} · {details.pricing}</p>
      </div>
    </div>
  );
}
