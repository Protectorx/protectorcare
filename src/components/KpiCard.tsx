import { forwardRef } from "react";
import { LucideIcon, TrendingUp, TrendingDown } from "lucide-react";
import { cn } from "@/lib/utils";

export interface KpiCardProps {
  title: string;
  value: string;
  change?: string;
  trend?: "up" | "down";
  icon: LucideIcon;
}

export const KpiCard = forwardRef<HTMLDivElement, KpiCardProps>(
  ({ title, value, change, trend, icon: Icon }, ref) => {
    return (
      <div ref={ref} className="kpi-card">
        <div className="flex items-center justify-between mb-3">
          <span className="text-sm text-muted-foreground font-medium">{title}</span>
          <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center">
            <Icon className="h-4 w-4 text-primary" />
          </div>
        </div>
        <div className="flex items-end gap-2">
          <span className="text-2xl font-bold tracking-tight">{value}</span>
          {change && trend && (
            <span className={cn(
              "text-xs font-medium flex items-center gap-0.5 mb-1",
              trend === "up" ? "text-success" : "text-destructive"
            )}>
              {trend === "up" ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
              {change}
            </span>
          )}
        </div>
      </div>
    );
  }
);

KpiCard.displayName = "KpiCard";
