// Web client / family portal → "Requests". Replaces the old free-text form that wrote straight into
// portal_requests: a 'service' request with no date or plan check could never be turned into a visit
// by the coordinator (the approval needs a date and times), and care-updates-only family contacts
// could file changes they aren't allowed to make. Now the same server paths as the phone portal:
//   · extra visit  → mportal_request_service (only services the plan funds, dated, coordinator approves,
//                    then a worker is matched automatically)
//   · detail update / more hours → mportal_request_change (the care team reviews it)
// and both lists show where each request is up to.
import { orgToday } from "@/lib/org-date";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Send } from "lucide-react";
import { mcall } from "@/hooks/use-mobile-portal";
import { portalError, requestCopy, type PortalContext, type PortalHome } from "@/lib/mobile-portal";
import { changeRequestTag, changeRequestTitle, validateChange, type ChangeRequest } from "@/lib/portal-plan";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Kind = "service" | "update_details" | "additional_hours";

const addDay = (d: string, n: number) => { const [y, m, dd] = d.split("-").map(Number); return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10); };

export function PortalRequestPanel() {
  const { user } = useAuth();
  const uid = user?.id ?? null;
  const qc = useQueryClient();
  const ctxQ = useQuery({ queryKey: ["mp-context", uid], enabled: !!uid, queryFn: () => mcall<PortalContext>("mportal_context") });
  const ctx = ctxQ.data;
  const allowed = !!ctx?.role && (ctx.role === "participant" || (ctx.role === "family" && ctx.scope === "full"));
  const homeQ = useQuery({ queryKey: ["mp-home", uid], enabled: allowed, queryFn: () => mcall<PortalHome>("mportal_home") });
  const changesQ = useQuery({ queryKey: ["mp-changes", uid], enabled: allowed, queryFn: () => mcall<ChangeRequest[]>("mportal_change_requests") });

  const [kind, setKind] = useState<Kind>("service");
  const [service, setService] = useState("");
  const [date, setDate] = useState("");
  const [start, setStart] = useState("10:00");
  const [end, setEnd] = useState("12:00");
  const [details, setDetails] = useState("");
  const [hours, setHours] = useState("");

  const send = useMutation({
    mutationFn: async () => {
      if (kind === "service") {
        if (!service) throw new Error("Pick a service first.");
        if (!date) throw new Error("Pick a day.");
        return mcall("mportal_request_service", { _service: service, _date: date, _start: start, _end: end, _note: details.trim() || null });
      }
      const err = validateChange(kind, details, hours);
      if (err) throw new Error(err);
      return mcall("mportal_request_change", { _kind: kind, _details: details.trim() || null, _hours: kind === "additional_hours" ? Number(hours) : null });
    },
    onSuccess: () => {
      toast.success(kind === "service" ? "Request sent to the coordinator for approval." : "Sent — the care team will review it.");
      setService(""); setDetails(""); setHours("");
      ["mp-home", "mp-changes"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    },
    onError: (e) => toast.error(portalError(e)),
  });

  if (ctxQ.isLoading) return <p className="text-sm text-muted-foreground py-4">Loading…</p>;
  if (ctxQ.isError) {
    return (
      <Card><CardContent className="py-6 space-y-2">
        <p className="text-sm font-medium">Couldn’t load your requests</p>
        <p className="text-xs text-muted-foreground">{portalError(ctxQ.error)}</p>
        <Button size="sm" variant="outline" onClick={() => ctxQ.refetch()}>Try again</Button>
      </CardContent></Card>
    );
  }
  if (!allowed) {
    return (
      <Card><CardContent className="py-6 text-sm text-muted-foreground">
        {ctx?.role === "family"
          ? `${ctx.client?.first_name ?? "The participant"} has shared care updates with you. Requesting services or changes needs full access, which they can give you in their Settings.`
          : "Requests are available once your login is linked to your care record — contact your provider."}
      </CardContent></Card>
    );
  }

  const h = homeQ.data;
  const today = h?.today ?? orgToday();
  const tomorrow = addDay(today, 1);
  const services = h?.services ?? [];
  const who = ctx!.role === "family" ? `${ctx!.client?.first_name ?? "their"}’s` : "your";

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-sm flex items-center gap-2"><Send className="h-4 w-4" /> Make a request</CardTitle>
          <CardDescription>
            Extra visits go to {ctx!.coordinator?.split(",")[0] || "the coordinator"} for approval, then a suitable worker is matched automatically. Only services funded in {who} plan can be requested.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <Label className="text-xs">What do you need?</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as Kind)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="service">An extra visit</SelectItem>
                <SelectItem value="additional_hours">More hours each week</SelectItem>
                <SelectItem value="update_details">Update details</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {kind === "service" && (
            <>
              {homeQ.isLoading && <p className="text-xs text-muted-foreground">Loading the plan’s services…</p>}
              {homeQ.isError && <p className="text-xs text-destructive">Couldn’t load the plan’s services — {portalError(homeQ.error)}</p>}
              {h && services.length === 0 && <p className="text-xs text-muted-foreground">No funded services have money left right now — message the coordinator to talk about options.</p>}
              {services.length > 0 && (
                <div>
                  <Label className="text-xs">Service (funded in the plan)</Label>
                  <Select value={service} onValueChange={setService}>
                    <SelectTrigger><SelectValue placeholder="Pick a service" /></SelectTrigger>
                    <SelectContent>{services.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              )}
              <div className="grid grid-cols-3 gap-2">
                <div><Label className="text-xs" htmlFor="rq-date">Day</Label><Input id="rq-date" type="date" min={tomorrow} value={date} onChange={(e) => setDate(e.target.value)} /></div>
                <div><Label className="text-xs" htmlFor="rq-from">From</Label><Input id="rq-from" type="time" value={start} onChange={(e) => setStart(e.target.value)} /></div>
                <div><Label className="text-xs" htmlFor="rq-to">To</Label><Input id="rq-to" type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></div>
              </div>
            </>
          )}
          {kind === "additional_hours" && (
            <div><Label className="text-xs" htmlFor="rq-hours">Extra hours per week</Label><Input id="rq-hours" type="number" min={1} max={80} value={hours} onChange={(e) => setHours(e.target.value)} placeholder="e.g. 4" /></div>
          )}
          <div>
            <Label className="text-xs" htmlFor="rq-details">{kind === "update_details" ? "What should change?" : "Anything we should know? (optional)"}</Label>
            <Textarea id="rq-details" rows={3} maxLength={1000} value={details} onChange={(e) => setDetails(e.target.value)}
              placeholder={kind === "update_details" ? "e.g. new phone number, address, emergency contact" : "e.g. prefer a quiet activity"} />
          </div>
          <Button className="w-full" disabled={send.isPending || (kind === "service" && services.length === 0)} onClick={() => send.mutate()}>
            {send.isPending ? "Sending…" : "Send request"}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Where your requests are up to</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {(homeQ.isError || changesQ.isError) && (
            <div className="text-xs text-destructive flex items-center gap-2">
              Couldn’t load every request.
              <Button size="sm" variant="outline" onClick={() => { homeQ.refetch(); changesQ.refetch(); }}>Try again</Button>
            </div>
          )}
          {h && changesQ.data && h.requests.length === 0 && changesQ.data.length === 0 && <p className="text-sm text-muted-foreground">No requests in the last 60 days.</p>}
          {(h?.requests ?? []).map((r) => {
            const c = requestCopy(r, ctx!.coordinator, today, ctx!.role === "participant");
            return (
              <div key={r.id} className="border-b border-border/50 pb-2 last:border-0">
                <div className="flex items-center justify-between gap-2 text-sm"><span className="font-medium">{c.title}</span><Badge variant={c.cls === "tag-accent" ? "default" : "outline"}>{c.tag}</Badge></div>
                <p className="text-xs text-muted-foreground mt-0.5">{c.body}</p>
              </div>
            );
          })}
          {(changesQ.data ?? []).map((r) => {
            const t = changeRequestTag(r);
            return (
              <div key={r.id} className="border-b border-border/50 pb-2 last:border-0">
                <div className="flex items-center justify-between gap-2 text-sm"><span className="font-medium">{changeRequestTitle(r)}</span><Badge variant={t.cls === "tag-accent" ? "default" : "outline"}>{t.tag}</Badge></div>
                {r.message && <p className="text-xs text-muted-foreground mt-0.5">{r.message}</p>}
                {r.decision_note && <p className="text-xs text-muted-foreground mt-0.5">Reply: {r.decision_note}</p>}
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
