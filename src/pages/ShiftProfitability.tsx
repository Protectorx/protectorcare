import { Helmet } from "react-helmet-async";
import { ShiftProfitabilityPanel } from "@/components/finance/ShiftProfitabilityPanel";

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
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Shift profitability</h1>
        <p className="text-sm text-muted-foreground">
          Revenue against award staff cost, per shift — and where margin is leaking.
        </p>
      </div>
      <ShiftProfitabilityPanel />
    </div>
  );
}
