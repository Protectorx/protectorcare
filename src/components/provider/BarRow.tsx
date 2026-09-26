// The design's utilisation bar row: label and figure on one line, a 10px track (accent past 78%),
// an optional marker, and an alert line under it.
import { cn } from "@/lib/utils";

export function BarRow({ label, right, pct, alert, markPct }: { label: string; right: string; pct: number; alert?: string | null; markPct?: number | null }) {
  const p = Math.max(0, Math.min(100, pct));
  return (
    <div className="border-b border-border py-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-semibold">{label}</span>
        <span className="text-xs tabular-nums text-foreground/60">{right}</span>
      </div>
      <div className="relative mt-2 h-2.5 bg-border" role="meter" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <div className={cn("absolute inset-y-0 left-0", p > 78 ? "bg-primary" : "bg-foreground")} style={{ width: `${p}%` }} />
        {markPct != null && <div className="absolute -bottom-[3px] -top-[3px] w-0.5 bg-foreground/60" style={{ left: `${markPct}%` }} />}
      </div>
      {alert && <div className="mt-1.5 text-xs font-semibold text-sidebar-primary">{alert}</div>}
    </div>
  );
}
