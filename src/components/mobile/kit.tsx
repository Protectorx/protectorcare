// Worker app building blocks from the Worker design: uppercase kickers, square tags, the
// accent-edged card for the thing that matters now, ruled sections and chevron list rows.
import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

export function Kicker({ children, accent, className }: { children: React.ReactNode; accent?: boolean; className?: string }) {
  return (
    <div className={cn("text-[11px] font-semibold uppercase tracking-[0.12em]", accent ? "text-primary" : "text-muted-foreground", className)}>
      {children}
    </div>
  );
}

export function Tag({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "neutral" | "accent" | "warn" | "ok" }) {
  return (
    <span className={cn(
      "inline-flex items-center whitespace-nowrap px-2 py-1 text-[11px] font-medium leading-none",
      tone === "neutral" && "bg-background text-foreground",
      tone === "accent" && "border border-primary text-primary",
      tone === "warn" && "bg-primary/15 text-primary",
      tone === "ok" && "bg-success/15 text-success",
    )}>
      {children}
    </span>
  );
}

/** The card for what needs attention now: surface fill with an accent bar down the left edge. */
export function AccentCard({ children, className, tone = "accent" }: { children: React.ReactNode; className?: string; tone?: "accent" | "danger" }) {
  return (
    <div className={cn("border-l-4 bg-card p-4", tone === "danger" ? "border-destructive" : "border-primary", className)}>
      {children}
    </div>
  );
}

/** A section opened by a heavy rule and a kicker, as the design separates groups. */
export function Section({ title, children, className, action }: { title: string; children: React.ReactNode; className?: string; action?: React.ReactNode }) {
  return (
    <section className={cn("mt-5 border-t-2 border-border pt-4", className)}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <Kicker>{title}</Kicker>
        {action}
      </div>
      {children}
    </section>
  );
}

export function ListRow({ to, onClick, label, detail, badge }: {
  to?: string; onClick?: () => void; label: string; detail?: React.ReactNode; badge?: React.ReactNode;
}) {
  const body = (
    <>
      <div className="min-w-0">
        <div className="font-bold">{label}</div>
        {detail && <div className="text-xs text-muted-foreground">{detail}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {badge}
        <ChevronRight className="h-4 w-4 text-foreground" />
      </div>
    </>
  );
  const cls = "flex min-h-12 w-full items-center justify-between gap-3 border-b border-border py-3 text-left";
  return to ? <Link to={to} className={cls}>{body}</Link> : <button type="button" onClick={onClick} className={cls}>{body}</button>;
}

/** Underlined tab strip that scrolls sideways on narrow phones. */
export function Tabs<K extends string>({ tabs, value, onChange }: { tabs: ReadonlyArray<readonly [K, string]>; value: K; onChange: (k: K) => void }) {
  return (
    <div role="tablist" className="-mx-4 mb-4 flex overflow-x-auto border-b-2 border-border px-4">
      {tabs.map(([k, l]) => (
        <button key={k} role="tab" type="button" aria-selected={value === k} onClick={() => onChange(k)}
          className={cn(
            "-mb-[2px] min-h-11 shrink-0 border-b-[3px] px-3 text-sm font-bold",
            value === k ? "border-primary text-primary" : "border-transparent text-muted-foreground",
          )}>
          {l}
        </button>
      ))}
    </div>
  );
}

export function greeting(d = new Date()): string {
  const h = d.getHours();
  return h < 12 ? "Morning" : h < 17 ? "Afternoon" : "Evening";
}
