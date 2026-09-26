// Desktop design building blocks for the Tenant Admin / PRTCAS pages: the 4-up stat row, the
// flat table, the progress bar row, the tab strip and the accent-ruled policy card. Radius 0,
// 2px structural rules, semantic tokens only — the same shapes as the design's template.
import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">{children}</div>;
}

export function StatCard({ k, v, sub }: { k: ReactNode; v: ReactNode; sub?: ReactNode }) {
  return (
    <div className="border-2 border-border bg-card p-3.5">
      <div className="text-[10px] uppercase tracking-[0.1em] text-primary">{k}</div>
      <div className="mt-1 text-[26px] font-bold leading-tight tabular-nums">{v}</div>
      {sub != null && <div className="mt-0.5 text-[11px] text-foreground/60">{sub}</div>}
    </div>
  );
}

export function DesignTable({ cols, children, empty }: { cols: ReactNode[]; children: ReactNode; empty?: ReactNode }) {
  return (
    <div className="overflow-x-auto border-2 border-border">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b-2 border-border text-left text-[11px] uppercase tracking-[0.08em] text-foreground/50">
            {cols.map((c, i) => <th key={i} className="px-3 py-2 font-semibold">{c}</th>)}
          </tr>
        </thead>
        <tbody className="[&>tr]:border-b [&>tr]:border-border [&>tr:last-child]:border-0 [&_td]:px-3 [&_td]:py-2 [&_td]:align-middle">
          {children}
        </tbody>
      </table>
      {empty}
    </div>
  );
}

export function TableEmpty({ children }: { children: ReactNode }) {
  return <div className="px-3 py-8 text-center text-sm text-muted-foreground">{children}</div>;
}

/** One bar of the design's bar list. `pct` 0–100; `markPct` draws the threshold rule. */
export function BarRow({ label, right, pct, alert, markPct }: { label: ReactNode; right: ReactNode; pct: number; alert?: ReactNode; markPct?: number }) {
  const p = Math.max(0, Math.min(100, pct));
  return (
    <div className="border-b border-border py-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-semibold">{label}</span>
        <span className="text-xs tabular-nums text-foreground/60">{right}</span>
      </div>
      <div className="relative mt-2 h-2.5 bg-muted" role="progressbar" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100}>
        <div className={cn("absolute inset-y-0 left-0", p > 78 ? "bg-primary" : "bg-foreground")} style={{ width: `${p}%` }} />
        {markPct != null && <div className="absolute -inset-y-[3px] w-0.5 bg-foreground/60" style={{ left: `${Math.min(100, markPct)}%` }} />}
      </div>
      {alert != null && <div className="mt-1.5 text-xs font-semibold text-primary">{alert}</div>}
    </div>
  );
}

export function TabStrip<K extends string>({ tabs, value, onChange }: { tabs: Array<{ key: K; label: ReactNode }>; value: K; onChange: (k: K) => void }) {
  return (
    <div role="tablist" className="flex flex-wrap gap-0 border-b-2 border-border">
      {tabs.map((t) => {
        const active = t.key === value;
        return (
          <button
            key={t.key}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(t.key)}
            className={cn(
              "-mb-[2px] min-h-[42px] border-2 border-border px-4 text-[13px] font-bold",
              active ? "border-b-background bg-background text-primary" : "bg-sidebar-active text-foreground/60 hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

/** Accent-ruled explanatory card (the design's "Human-in-the-loop policy" treatment). */
export function PolicyCard({ kicker, children, className }: { kicker: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("border-2 border-l-4 border-border border-l-primary bg-card p-4", className)}>
      <div className="text-[10px] uppercase tracking-[0.1em] text-primary">{kicker}</div>
      <div className="mt-1.5 text-[13px] leading-relaxed">{children}</div>
    </div>
  );
}

export function SectionLabel({ children }: { children: ReactNode }) {
  return <div className="mb-2 text-[11px] uppercase tracking-[0.12em] text-foreground/60">{children}</div>;
}

export function Loading() {
  return <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
}

/** Option chip used by the design's pickers (incident type, participant). */
export function Chip({ active, children, onClick }: { active: boolean; children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "min-h-10 border-2 px-3.5 py-2 text-left text-[13px] font-semibold",
        active ? "border-foreground bg-foreground text-background" : "border-border bg-background text-foreground hover:bg-muted",
      )}
    >
      {children}
    </button>
  );
}
