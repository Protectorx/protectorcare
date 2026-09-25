// Worker design → Work hub: Roster (next two weeks) and Offers (accept / decline).
import { useState } from "react";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AccentCard, Kicker, Tabs, Tag } from "@/components/mobile/kit";
import { useMobileOffers, useRespondOffer, useUpcomingShifts } from "@/hooks/use-worker-mobile";
import { groupByDay } from "@/lib/worker-mobile";
import { WorkBoard } from "@/components/mobile/WorkBoard";
import { LeaveSection } from "@/components/mobile/LeaveSection";

const day = (iso: string) => format(new Date(`${iso}T00:00:00`), "EEE d MMM");
const hhmm = (t: string | null) => t?.slice(0, 5) ?? "—";
const todayIso = () => format(new Date(), "yyyy-MM-dd");

type WorkTab = "roster" | "offers" | "board" | "leave";

export default function Work() {
  const [tab, setTab] = useState<WorkTab>("roster");
  const offers = useMobileOffers();
  const n = offers.data?.length ?? 0;
  return (
    <div className="mx-auto w-full max-w-md px-4 pb-4 pt-5">
      <header className="mb-3"><h1 className="text-3xl font-extrabold tracking-tight">Work</h1></header>
      <Tabs<WorkTab>
        tabs={[["roster", "Roster"], ["offers", `Offers${n ? ` (${n})` : ""}`], ["board", "Board"], ["leave", "Leave"]] as const}
        value={tab}
        onChange={setTab}
      />
      {tab === "roster" ? <Roster /> : tab === "offers" ? <Offers /> : tab === "board" ? <WorkBoard /> : <LeaveSection />}
    </div>
  );
}

function Roster() {
  const { data = [], isLoading } = useUpcomingShifts(14);
  if (isLoading) return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (data.length === 0) return <p className="py-8 text-center text-sm text-muted-foreground">No shifts in the next two weeks.</p>;
  return (
    <div>
      {groupByDay(data).map(([date, rows]) => (
        <div key={date} className="border-b border-border py-3">
          <Kicker className="mb-1.5">{day(date)}{date === todayIso() ? " · Today" : ""}</Kicker>
          <div className="space-y-2">
            {rows.map((s) => (
              <div key={s.id} className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-bold">{s.client_name ?? s.title ?? "Shift"}</div>
                  <div className="text-xs text-muted-foreground">{[s.title && s.client_name ? s.title : null, s.suburb].filter(Boolean).join(" · ") || "\u00a0"}</div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-sm tabular-nums">{hhmm(s.start_time)} – {hhmm(s.end_time)}</div>
                  {s.checked_in && <div className="mt-1"><Tag tone="accent">On shift</Tag></div>}
                </div>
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
        <AccentCard key={o.id}>
          <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-primary">Shift offer{o.expires_at ? ` · respond by ${format(new Date(o.expires_at), "EEE d MMM, h:mm a")}` : ""}</div>
          <div className="mt-2 text-lg font-extrabold">{day(o.shift_date)} · {hhmm(o.start_time)} – {hhmm(o.end_time)}</div>
          <div className="text-sm text-muted-foreground">{[o.title, o.suburb].filter(Boolean).join(" · ") || "Details on acceptance"}</div>
          {o.note && <p className="mt-1 text-sm">{o.note}</p>}
          <div className="mt-3 flex gap-2">
            <Button className="flex-1" disabled={respond.isPending} onClick={() => respond.mutate({ id: o.id, accept: true })}>Accept</Button>
            <Button className="flex-1" variant="outline" disabled={respond.isPending} onClick={() => respond.mutate({ id: o.id, accept: false })}>Decline</Button>
          </div>
        </AccentCard>
      ))}
    </div>
  );
}
