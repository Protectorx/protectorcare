// Worker design → Work › Offers ("Shift offers"): each offer with the client, service, funding,
// the worker's award rate for that day and how far away it is; accept or decline. Offers answered
// with no signal wait on the phone ("Will send when back online").
import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useOffersDetail, useSubmitOrQueue, type OfferDetail } from "@/hooks/use-worker-work";
import { usePassivePosition } from "@/hooks/use-passive-position";
import { distanceLabel, metresBetween } from "@/lib/worker-shift";
import { offerWhen } from "@/lib/worker-work";
import { emptyText, LoadError } from "@/components/mobile/ds";

type Acted = "accepted" | "declined" | "queued";

export function Offers() {
  const { data = [], isLoading, isError, refetch, isFetching } = useOffersDetail();
  const here = usePassivePosition();
  const submit = useSubmitOrQueue();
  const [acted, setActed] = useState<Record<string, Acted>>({});
  // Keep answered offers on screen (with their outcome) after they drop out of the open list.
  const seen = useRef(new Map<string, OfferDetail>());
  data.forEach((o) => seen.current.set(o.id, o));
  const shown = [...seen.current.values()].filter((o) => data.some((d) => d.id === o.id) || acted[o.id])
    .sort((a, b) => (a.shift_date + (a.start_time ?? "")).localeCompare(b.shift_date + (b.start_time ?? "")));

  const act = (o: OfferDetail, accept: boolean) =>
    submit.mutate({
      kind: "offer", fn: "worker_mobile_respond_offer", args: { _offer_id: o.id, _accept: accept },
      display: { title: o.client_name ?? "Shift offer", sub: offerWhen(o.shift_date, o.start_time, o.end_time) },
    }, {
      onSuccess: (r) => {
        setActed((m) => ({ ...m, [o.id]: r === "queued" ? "queued" : accept ? "accepted" : "declined" }));
        if (r === "queued") toast("Saved — will sync when online");
        else if (accept) toast("Shift added to your Today list");
      },
    });

  if (isError) return <LoadError what="shift offers" onRetry={() => refetch()} busy={isFetching} />;
  if (isLoading) return <div style={{ display: "flex", justifyContent: "center", padding: 32 }}><Loader2 className="h-6 w-6 animate-spin" /></div>;
  if (shown.length === 0) return <div style={emptyText}>No shift offers right now. New offers from your coordinator appear here.</div>;

  return (
    <div data-screen-label="Shift offers" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {shown.map((o) => {
        const st = acted[o.id];
        const dist = here && o.client_lat != null && o.client_lng != null ? distanceLabel(metresBetween(here, { lat: o.client_lat, lng: o.client_lng })) : o.suburb;
        const meta = [o.rate != null ? `$${Number(o.rate).toFixed(2)}/h` : null, dist].filter(Boolean).join(" · ");
        return (
          <div key={o.id} className="card" style={{ padding: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
              <span className="card-kicker">{offerWhen(o.shift_date, o.start_time, o.end_time)}</span>
              {o.funding_tag && <span className="tag tag-neutral">{o.funding_tag}</span>}
            </div>
            <div className="card-title" style={{ marginTop: 6, fontSize: 18 }}>{o.client_name ?? "Client"}</div>
            {o.service && <div className="card-body" style={{ marginTop: 2 }}>{o.service}</div>}
            {meta && <div className="card-meta" style={{ marginTop: 4 }}>{meta}</div>}
            {o.note && <div className="card-meta" style={{ marginTop: 4 }}>{o.note}</div>}
            {!st && (
              <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
                <button className="btn btn-primary" disabled={submit.isPending} onClick={() => act(o, true)} style={{ flex: 1, minHeight: 44 }}>Accept</button>
                <button className="btn btn-ghost" disabled={submit.isPending} onClick={() => act(o, false)} style={{ minHeight: 44 }}>Decline</button>
              </div>
            )}
            {st === "accepted" && <div style={{ marginTop: 12 }}><span className="tag tag-accent">Accepted — added to Today</span></div>}
            {st === "queued" && <div style={{ marginTop: 12 }}><span className="tag tag-outline">Will send when back online</span></div>}
            {st === "declined" && <div style={{ marginTop: 12 }}><span className="tag tag-neutral">Declined</span></div>}
          </div>
        );
      })}
    </div>
  );
}
