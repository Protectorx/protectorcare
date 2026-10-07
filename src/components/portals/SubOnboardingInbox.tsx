// PRTCAS side of subcontractor client onboarding: a subcontractor sends a client's details and care
// plan / service agreement; a PRTCAS manager verifies the funding and activates (creating or linking
// the participant and allocating them to that subcontractor), or declines with a reason.
import { useState } from "react";
import { QueryError } from "@/components/QueryError";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tag } from "@/components/workspace/primitives";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import {
  FUNDING_LABEL, openOnboardingDocument, parseLatLng, useDecideSubOnboarding, useMissingServiceLocations, useSetServiceLocation,
  useSubOnboardingRequests, type MissingLocation, type SubOnboardingRequest,
} from "@/hooks/use-subcontractor-workspace";

const day = (iso: string | null) => (iso ? format(new Date(`${iso.slice(0, 10)}T00:00:00`), "d MMM yyyy") : null);
const NEW = "__new__";

export function SubOnboardingInbox() {
  const { data = [], error: requestsError, refetch } = useSubOnboardingRequests("prtcas");
  const { data: entities = [] } = useQuery({
    queryKey: ["sub-onboarding-entities", data.map((r) => r.entity_id).join(",")],
    enabled: data.length > 0,
    queryFn: async () => {
      const { data: rows, error } = await dbUntyped.from("business_entities").select("id, legal_name, trading_name").in("id", [...new Set(data.map((r) => r.entity_id))]);
      if (error) throw error;
      return (rows ?? []) as Array<{ id: string; legal_name: string; trading_name: string | null }>;
    },
  });
  const [activating, setActivating] = useState<SubOnboardingRequest | null>(null);
  const [declining, setDeclining] = useState<SubOnboardingRequest | null>(null);
  const who = (id: string) => { const e = entities.find((x) => x.id === id); return e ? (e.trading_name || e.legal_name) : "Subcontractor"; };

  return (
    <>
    {requestsError && <QueryError compact what="subcontractor client activations" error={requestsError} onRetry={() => refetch()} />}
    {data.length > 0 && <div className="space-y-2">
      <h3 className="text-[10px] font-bold uppercase tracking-[0.12em] text-primary">Clients to activate for subcontractors · {data.length}</h3>
      <div className="divide-y border-2 border-border">
        {data.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-sm">
            <div>
              <div className="font-bold">{r.client_name} <span className="font-normal text-foreground/60">· from {who(r.entity_id)}</span></div>
              <div className="text-[11px] text-foreground/50">
                {[`${r.service} (${r.funding_detail || FUNDING_LABEL[r.funding]})`, r.schedule, r.date_of_birth ? `born ${day(r.date_of_birth)}` : null, r.address, `sent ${day(r.created_at)}`].filter(Boolean).join(" · ")}
              </div>
              {r.notes && <div className="mt-1 text-[12px] text-foreground/70">{r.notes}</div>}
            </div>
            <div className="flex items-center gap-2">
              {r.document_path ? <Button size="sm" variant="ghost" onClick={() => openOnboardingDocument(r.document_path!)}>View document</Button> : <Tag tone="outline">No document attached</Tag>}
              <Button size="sm" onClick={() => setActivating(r)}>Verify & activate</Button>
              <Button size="sm" variant="outline" onClick={() => setDeclining(r)}>Decline</Button>
            </div>
          </div>
        ))}
      </div>
      {activating && <ActivateDialog request={activating} onClose={() => setActivating(null)} />}
      {declining && <DeclineDialog request={declining} onClose={() => setDeclining(null)} />}
    </div>}
    <MissingLocations />
    </>
  );
}

/** Coordinates + geofence radius, as pasted from a map ("-33.7901, 150.9901"). */
function LocationFields({ value, radius, onChange, onRadius }: { value: string; radius: string; onChange: (v: string) => void; onRadius: (v: string) => void }) {
  const bad = value.trim() !== "" && !parseLatLng(value);
  return (
    <div className="grid gap-3 sm:grid-cols-[1fr_140px]">
      <div className="grid gap-1.5">
        <Label htmlFor="loc-ll">Service location (latitude, longitude)</Label>
        <Input id="loc-ll" placeholder="-33.7901, 150.9901" value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={bad} />
        <p className="text-[11px] text-foreground/50">{bad ? "Enter latitude and longitude separated by a comma." : "Copy it from a map of the client’s address. Check-ins are verified against it."}</p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="loc-r">Radius (m)</Label>
        <Input id="loc-r" type="number" min={25} max={2000} value={radius} onChange={(e) => onRadius(e.target.value)} />
      </div>
    </div>
  );
}

const radiusOf = (r: string) => { const n = Number(r); return Number.isFinite(n) && n >= 25 && n <= 2000 ? Math.round(n) : null; };

// Subcontracted participants with no service location: their visits can't be geofence-verified,
// so none of them can be billed until PRTCAS pins where the service is delivered.
function MissingLocations() {
  const { data = [], error } = useMissingServiceLocations();
  const [editing, setEditing] = useState<MissingLocation | null>(null);
  if (error) return <QueryError compact what="subcontracted clients without a service location" error={error} />;
  if (data.length === 0) return null;
  return (
    <div className="space-y-2">
      <h3 className="text-[10px] font-bold uppercase tracking-[0.12em] text-primary">Subcontracted clients without a service location · {data.length}</h3>
      <p className="text-xs text-foreground/60">Their visits can’t be geofence-verified, so the subcontractor can’t bill them until a location is set.</p>
      <div className="divide-y border-2 border-border">
        {data.map((c) => (
          <div key={c.client_id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-sm">
            <div>
              <div className="font-bold">{c.client_name} <span className="font-normal text-foreground/60">· {c.subcontractors}</span></div>
              <div className="text-[11px] text-foreground/50">{c.address || "No address on record"}</div>
            </div>
            <Button size="sm" variant="outline" onClick={() => setEditing(c)}>Set location</Button>
          </div>
        ))}
      </div>
      {editing && <SetLocationDialog client={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function SetLocationDialog({ client, onClose }: { client: MissingLocation; onClose: () => void }) {
  const set = useSetServiceLocation();
  const [ll, setLl] = useState("");
  const [radius, setRadius] = useState("100");
  const p = parseLatLng(ll);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Service location — {client.client_name}</DialogTitle></DialogHeader>
        {client.address && <p className="text-sm text-foreground/70">{client.address}</p>}
        <LocationFields value={ll} radius={radius} onChange={setLl} onRadius={setRadius} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!p || radiusOf(radius) == null || set.isPending}
            onClick={() => p && set.mutate({ clientId: client.client_id, lat: p.lat, lng: p.lng, radius: radiusOf(radius) }, { onSuccess: onClose })}>
            Save location
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ActivateDialog({ request, onClose }: { request: SubOnboardingRequest; onClose: () => void }) {
  const { tenant } = useAuth();
  const decide = useDecideSubOnboarding();
  const [target, setTarget] = useState(NEW);
  const [ll, setLl] = useState("");
  const [radius, setRadius] = useState("100");
  const loc = parseLatLng(ll);
  const locBad = ll.trim() !== "" && (!loc || radiusOf(radius) == null);
  // Offer existing participants with a matching name so the person isn't created twice.
  const { data: matches = [] } = useQuery({
    queryKey: ["sub-onboarding-matches", tenant?.id, request.client_name],
    enabled: !!tenant,
    queryFn: async () => {
      const first = request.client_name.trim().split(/\s+/)[0].replace(/[%_]/g, "");
      const { data, error } = await dbUntyped.from("clients").select("id, name, date_of_birth").eq("tenant_id", tenant!.id)
        .is("deleted_at", null).is("source_participant_id", null).ilike("name", `%${first}%`).limit(10);
      if (error) throw error;
      return (data ?? []) as Array<{ id: string; name: string; date_of_birth: string | null }>;
    },
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Activate {request.client_name}</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          <p className="text-foreground/70">Confirm the funding covers this service first. Activating creates the client (or links an existing one) and allocates them to the subcontractor — only that subcontractor sees them.</p>
          <Select value={target} onValueChange={setTarget}>
            <SelectTrigger aria-label="Client record"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NEW}>Create a new client record</SelectItem>
              {matches.map((m) => <SelectItem key={m.id} value={m.id}>Link existing: {m.name}{m.date_of_birth ? ` (born ${day(m.date_of_birth)})` : ""}</SelectItem>)}
            </SelectContent>
          </Select>
          <LocationFields value={ll} radius={radius} onChange={setLl} onRadius={setRadius} />
          {!ll.trim() && <p className="text-[11px] text-foreground/50">Without a location (here or already on the client record) the subcontractor’s visits can’t be geofence-verified or billed.</p>}
          {request.email && <p className="text-[11px] text-foreground/50">A client portal invite goes to {request.email} on activation.</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={decide.isPending || locBad} onClick={() => decide.mutate({
            id: request.id, activate: true, clientId: target === NEW ? null : target,
            location: loc ? { lat: loc.lat, lng: loc.lng, radius: radiusOf(radius) } : null, invite: !!request.email,
          }, { onSuccess: onClose })}>
            Activate
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeclineDialog({ request, onClose }: { request: SubOnboardingRequest; onClose: () => void }) {
  const decide = useDecideSubOnboarding();
  const [reason, setReason] = useState("");
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Decline {request.client_name}</DialogTitle></DialogHeader>
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason — sent to the subcontractor" aria-label="Reason" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!reason.trim() || decide.isPending} onClick={() => decide.mutate({ id: request.id, activate: false, notes: reason }, { onSuccess: onClose })}>Decline</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
