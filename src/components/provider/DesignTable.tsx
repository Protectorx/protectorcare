// The design's flat workspace table (`.table`): uppercase column heads, 13px rows, tag and button
// cells. Shared by the provider workspace sections.
import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";

export function DesignTable({ cols, children }: { cols: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b-2 border-border text-left text-[11px] uppercase tracking-[0.08em] text-foreground/60">
            {cols.map((c, i) => <th key={`${c}-${i}`} className="px-3 py-2 font-semibold">{c}</th>)}
          </tr>
        </thead>
        <tbody className="[&>tr]:border-b [&>tr]:border-border [&>tr:last-child]:border-0 [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-middle">
          {children}
        </tbody>
      </table>
    </div>
  );
}

export function SectionState({ loading, error, empty, children }: { loading: boolean; error: unknown; empty: string | null; children: ReactNode }) {
  if (loading) return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (error) return <p className="py-10 text-center text-sm text-destructive">Couldn’t load this section: {(error as Error).message ?? "please try again"}</p>;
  if (empty) return <p className="border-2 border-dashed border-border p-6 text-center text-sm text-muted-foreground">{empty}</p>;
  return <>{children}</>;
}

export function StatCards({ cards }: { cards: Array<{ k: string; v: ReactNode; sub: ReactNode }> }) {
  return (
    <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
      {cards.map((c) => (
        <div key={c.k} className="border-2 border-border bg-card p-3.5">
          <div className="text-[10px] uppercase tracking-[0.1em] text-primary">{c.k}</div>
          <div className="mt-1 text-[26px] font-bold leading-tight tabular-nums">{c.v}</div>
          <div className="mt-0.5 text-[11px] text-foreground/60">{c.sub}</div>
        </div>
      ))}
    </div>
  );
}
