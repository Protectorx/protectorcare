// Worker design → Work › Board: every shift from offer to pay, in five columns (scrolls sideways).
import { useMemo } from "react";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import { useWorkBoard, type BoardItem } from "@/hooks/use-worker-mobile";
import { BOARD_STAGES } from "@/lib/worker-mobile";

export function WorkBoard() {
  const { data = [], isLoading } = useWorkBoard();
  const cols = useMemo(() => BOARD_STAGES.map((s) => ({ ...s, items: data.filter((i: BoardItem) => i.stage === s.key) })), [data]);
  if (isLoading) return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  return (
    <div className="-mx-4 overflow-x-auto px-4 pb-2">
      <div className="grid auto-cols-[62%] grid-flow-col gap-2">
        {cols.map((c) => (
          <section key={c.key} aria-label={c.label} className="border-2 border-border">
            <div className="flex items-baseline justify-between border-b-2 border-border px-2.5 py-1.5">
              <span className="text-[11px] font-bold uppercase tracking-[0.08em]">{c.label}</span>
              <span className="text-[11px] tabular-nums text-muted-foreground">{c.items.length}</span>
            </div>
            <div className="min-h-[120px] space-y-1.5 p-1.5">
              {c.items.length === 0 ? <p className="p-2 text-xs text-muted-foreground">—</p> : c.items.map((i) => (
                <div key={`${i.stage}-${i.ref_id}`} className="border border-border bg-card p-2 text-xs">
                  <div className="font-bold">{i.label}</div>
                  <div className="text-muted-foreground">{format(new Date(`${i.shift_date}T00:00:00`), "EEE d MMM")} · {i.start_time?.slice(0, 5)}–{i.end_time?.slice(0, 5)}</div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-muted-foreground">Submitted shifts show as paid once the pay run for that period is paid.</p>
    </div>
  );
}
