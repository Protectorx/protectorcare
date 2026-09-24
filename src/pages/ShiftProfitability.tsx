import { Helmet } from "react-helmet-async";
import { TrendingUp } from "lucide-react";
import { ShiftProfitabilityPanel } from "@/components/finance/ShiftProfitabilityPanel";
import { ModuleHeader } from "@/components/ModuleHeader";

/**
 * Shift profitability — revenue vs SCHADS staff cost per shift, and margin leakage.
 *
 * Entitled via the `reporting` module (Growth and above) rather than a new module: it is a reporting
 * surface over data the platform already captures, so it belongs with advanced reporting instead of
 * widening the tier ladder again.
 */
export default function ShiftProfitability() {
  return (
    <div className="space-y-4">
      <Helmet><title>Shift profitability — ProtectorCare</title></Helmet>
      <ModuleHeader
        icon={TrendingUp}
        title="Shift profitability"
        description="Revenue against award staff cost, per shift — and where margin is leaking."
      />
      <ShiftProfitabilityPanel />
    </div>
  );
}
