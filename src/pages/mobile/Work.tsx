// Worker design → Work hub: Roster (next two weeks) and Offers (accept / decline).
import { useState } from "react";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useMobileOffers, useRespondOffer, useUpcomingShifts } from "@/hooks/use-worker-mobile";
import { groupByDay } from "@/lib/worker-mobile";
import { WorkBoard } from "@/components/mobile/WorkBoard";
import { LeaveSection } from "@/components/mobile/LeaveSection";

const day = (iso: string) => format(new Date(`${iso}T00:00:00`), "EEE d MMM");
const hhmm = (t: string | null) => t?.slice(0, 5) ?? "—";

export default function Work() {
  const [tab, setTab] = useState<"roster" | "offers" | "board" | "leave">("roster");
  const offers = useMobileOffers();
  const n = offers.data?.length ?? 0;
  return (
    <div className="p-4 max-w-md mx-auto w-full">
      <header className="py-4 mb-2"><h1 className="text-2xl font-semibold">Work</h1></header>
      <div role="tablist" className="mb-4 grid grid-cols-4 border-2 border-border">
        {([["roster", "Roster"], ["offers", `Offers${n ? ` ${n}` : ""}`], ["board", "Board"], ["leave", "Leave"]] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} type="button" onClick={() => setTab(k)}
            className={cn("min-h-11 text-xs font-bold", tab === k ? "bg-foreground text-background" : "bg-background")}>{l}</button>
        ))}
      </div>
      {tab === "roster" ? <Roster /> : tab === "offers" ? <Offers /> : tab === "board" ? <WorkBoard /> : <LeaveSection />}
    </div>
  );
}

function Roster() {
  const { data = [], isLoading } = useUpcomingShifts(14);
  if (isLoading) return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (data.length === 0) return <p className="py-8 text-center text-sm text-muted-foreground">No shifts in the next two weeks.</p>;
  return (
    <div className="space-y-4">
      {groupByDay(data).map(([date, rows]) => (
        <div key={date}>
          <div className="mb-1 text-[11px] font-bold uppercase tracking-[0.1em] text-muted-foreground">{day(date)}</div>
          <div className="divide-y border-2 border-border">
            {rows.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div>
                  <div className="font-semibold">{s.client_name ?? s.title ?? "Shift"}</div>
                  <div className="text-xs text-muted-foreground">{hhmm(s.start_time)} – {hhmm(s.end_time)}{s.suburb ? ` · ${s.suburb}` : ""}</div>
                </div>
                <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">{s.checked_in ? "On shift" : (s.status ?? "").replace("_", " ")}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Offers() {
  const { data = [], isLoading } = useMobileOffers();
  const respond = useRespondOffer();
  if (isLoading) return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (data.length === 0) return <p className="py-8 text-center text-sm text-muted-foreground">No open offers right now.</p>;
  return (
    <div className="space-y-3">
      {data.map((o) => (
        <div key={o.id} className="border-2 border-border p-3">
          <div className="text-[10px] font-bold uppercase tracking-[0.1em] text-primary">Shift offer{o.expires_at ? ` · respond by ${format(new Date(o.expires_at), "EEE d MMM, h:mm a")}` : ""}</div>
          <div className="mt-1 font-bold">{day(o.shift_date)} · {hhmm(o.start_time)} – {hhmm(o.end_time)}</div>
          <div className="text-sm text-muted-foreground">{[o.title, o.suburb].filter(Boolean).join(" · ") || "Details on acceptance"}</div>
          {o.note && <p className="mt-1 text-sm">{o.note}</p>}
          <div className="mt-3 flex gap-2">
            <Button className="flex-1" disabled={respond.isPending} onClick={() => respond.mutate({ id: o.id, accept: true })}>Accept</Button>
            <Button className="flex-1" variant="outline" disabled={respond.isPending} onClick={() => respond.mutate({ id: o.id, accept: false })}>Decline</Button>
          </div>
        </div>
      ))}
    </div>
  );
}
