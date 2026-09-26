// Worker design → Work › Board ("Worker boards"): My shifts from offer to pay, five columns that
// scroll sideways; cards move on their own as shifts and pay progress.
import { format, parseISO } from "date-fns";
import { Loader2 } from "lucide-react";
import { useWorkBoardData } from "@/hooks/use-worker-work";
import { useQueue } from "@/lib/worker-queue";
import { hoursLabel } from "@/lib/worker-shift";
import { money, offerWhen } from "@/lib/worker-work";
import { smallCaps, LoadError } from "@/components/mobile/ds";

interface Card { key: string; title: string; sub: string; tag: string; cls: string }

export function Board() {
  const { data, isLoading, isError, refetch, isFetching } = useWorkBoardData();
  const waiting = useQueue("offer");
  if (isError) return <LoadError what="the board" onRetry={() => refetch()} busy={isFetching} />;
  if (isLoading || !data) return <div style={{ display: "flex", justifyContent: "center", padding: 32 }}><Loader2 className="h-6 w-6 animate-spin" /></div>;

  const when = (c: { shift_date?: string; start_time?: string | null; end_time?: string | null }) => (c.shift_date ? offerWhen(c.shift_date, c.start_time ?? null, c.end_time ?? null) : "");
  const cols: Array<{ name: string; cards: Card[] }> = [
    { name: "Offered", cards: data.offered.map((c) => ({ key: c.id, title: c.client ?? "Shift offer", sub: when(c), tag: "New", cls: "tag-accent" })) },
    { name: "Accepted", cards: [
      ...waiting.filter((q) => q.args._accept).map((q) => ({ key: q.id, title: q.display.title, sub: q.display.sub, tag: "Will sync", cls: "tag-outline" })),
      ...data.accepted.map((c) => ({ key: c.id, title: c.client ?? "Shift", sub: when(c), tag: "Rostered", cls: "tag-outline" })),
    ] },
    { name: "In progress", cards: data.in_progress.map((c) => ({ key: c.id, title: c.client ?? "Shift", sub: "Checked in — on shift now", tag: "Live", cls: "tag-accent" })) },
    { name: "Submitted", cards: data.submitted.map((c) => ({ key: c.id, title: c.client ?? "Shift", sub: `${c.ref} · ${hoursLabel(c.hours ?? 0)} · awaiting payroll`, tag: "Submitted", cls: "tag-neutral" })) },
    { name: "Paid", cards: data.paid.map((c) => ({ key: c.id, title: `Pay run ${format(parseISO(c.paid_on!), "d MMM")}`, sub: `${c.shifts ?? 0} shift${c.shifts === 1 ? "" : "s"} · ${money(c.net)} net`, tag: "Paid", cls: "tag-neutral" })) },
  ];

  return (
    <div data-screen-label="Worker boards">
      <div style={{ marginBottom: 22 }}>
        <div style={{ ...smallCaps, marginBottom: 8 }}>My shifts</div>
        <div style={{ display: "flex", gap: 10, overflowX: "auto", paddingBottom: 8 }}>
          {cols.map((col) => (
            <section key={col.name} aria-label={col.name} style={{ flex: "0 0 150px", minWidth: 150 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", borderBottom: "2px solid var(--color-divider)", paddingBottom: 6 }}>
                <span style={{ fontSize: 10, letterSpacing: ".1em", textTransform: "uppercase", fontWeight: 700 }}>{col.name}</span>
                <span style={{ fontSize: 10, color: "var(--color-neutral-600)" }}>{col.cards.length}</span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 8 }}>
                {col.cards.length === 0 && <div style={{ fontSize: 11, color: "var(--color-neutral-500)", padding: "6px 0" }}>Nothing here</div>}
                {col.cards.map((k) => (
                  <div key={k.key} className="card" style={{ padding: "9px 10px" }}>
                    <div style={{ fontSize: 12, fontWeight: 700, lineHeight: 1.3 }}>{k.title}</div>
                    <div style={{ fontSize: 10, color: "var(--color-neutral-600)", marginTop: 3, lineHeight: 1.45 }}>{k.sub}</div>
                    <div style={{ marginTop: 6 }}><span className={`tag ${k.cls}`}>{k.tag}</span></div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
      <div style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>Swipe columns sideways. Cards move automatically as your shifts and documents progress.</div>
    </div>
  );
}
