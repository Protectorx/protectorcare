import { cn } from "@/lib/utils";
import { KpiCard, type KpiCardProps } from "@/components/KpiCard";
import {
  NOT_COMPUTABLE,
  NOT_COMPUTABLE_CLASS,
  NOT_COMPUTABLE_TITLE,
  formatMetric,
  toFiniteNumber,
  type MetricInput,
} from "@/lib/metric-format";

// Honest metric rendering for dashboard/report tiles. A value that is null / undefined / NaN /
// Infinity renders as a muted "—" with a tooltip saying why — never a fake 0, 100% or ∞.

export interface MetricValueProps {
  value: MetricInput;
  /** Formatter for a computable value (default: formatMetric). */
  format?: (n: number) => string;
  /** Tooltip explaining WHY it is not computable (default: "Not computable — no data yet"). */
  reason?: string;
  className?: string;
  as?: "span" | "p" | "div";
}

export function MetricValue({ value, format = (n) => formatMetric(n), reason = NOT_COMPUTABLE_TITLE, className, as: Tag = "span" }: MetricValueProps) {
  const n = toFiniteNumber(value);
  if (n === null) {
    // Muted classes go LAST so they win over any colour/weight in className (cn = twMerge).
    return <Tag className={cn(className, NOT_COMPUTABLE_CLASS)} title={reason}>{NOT_COMPUTABLE}</Tag>;
  }
  return <Tag className={className}>{format(n)}</Tag>;
}

export interface MetricKpiCardProps extends Omit<KpiCardProps, "value"> {
  value: MetricInput;
  format?: (n: number) => string;
  reason?: string;
}

/** KpiCard that takes a raw number (or nothing) instead of a pre-formatted string. When the value
 *  is not computable the whole card is muted, shows "—", carries the reason as a tooltip and drops
 *  any trend arrow — a trend on no data is also a fake. */
export function MetricKpiCard({ value, format = (n) => formatMetric(n), reason = NOT_COMPUTABLE_TITLE, trend, ...rest }: MetricKpiCardProps) {
  const n = toFiniteNumber(value);
  if (n === null) {
    return (
      <div title={reason} className="text-muted-foreground">
        <KpiCard {...rest} value={NOT_COMPUTABLE} />
      </div>
    );
  }
  return <KpiCard {...rest} value={format(n)} trend={trend} />;
}
