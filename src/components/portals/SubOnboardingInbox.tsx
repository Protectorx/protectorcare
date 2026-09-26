// PRTCAS side of subcontractor client onboarding: a subcontractor sends a client's details and care
// plan / service agreement; a PRTCAS manager verifies the funding and activates (creating or linking
// the participant and allocating them to that subcontractor), or declines with a reason.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tag } from "@/components/workspace/primitives";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import {
  FUNDING_LABEL, openOnboardingDocument, useDecideSubOnboarding, useSubOnboardingRequests, type SubOnboardingRequest,
} from "@/hooks/use-subcontractor-workspace";

const day = (iso: string | null) => (iso ? format(new Date(`${iso.slice(0, 10)}T00:00:00`), "d MMM yyyy") : null);
const NEW = "__new__";

export function SubOnboardingInbox() {
  const { data = [] } = useSubOnboardingRequests("prtcas");
  const { data: entities = [] } = useQuery({
    queryKey: ["sub-onboarding-entities", data.map((r) => r.entity_id).join(",")],
    enabled: data.length > 0,
    queryFn: async () => {
      const { data: rows } = await dbUntyped.from("business_entities").select("id, legal_name, trading_name").in("id", [...new Set(data.map((r) => r.entity_id))]);
      return (rows ?? []) as Array<{ id: string; legal_name: string; trading_name: string | null }>;
    },
  });
  const [activating, setActivating] = useState<SubOnboardingRequest | null>(null);
  const [declining, setDeclining] = useState<SubOnboardingRequest | null>(null);
  if (data.length === 0) return null;
  const who = (id: string) => { const e = entities.find((x) => x.id === id); return e ? (e.trading_name || e.legal_name) : "Subcontractor"; };

  return (
    <div className="space-y-2">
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
    </div>
  );
}

function ActivateDialog({ request, onClose }: { request: SubOnboardingRequest; onClose: () => void }) {
  const { tenant } = useAuth();
  const decide = useDecideSubOnboarding();
  const [target, setTarget] = useState(NEW);
  // Offer existing participants with a matching name so the person isn't created twice.
  const { data: matches = [] } = useQuery({
    queryKey: ["sub-onboarding-matches", tenant?.id, request.client_name],
    enabled: !!tenant,
    queryFn: async () => {
      const first = request.client_name.trim().split(/\s+/)[0].replace(/[%_]/g, "");
      const { data } = await dbUntyped.from("clients").select("id, name, date_of_birth").eq("tenant_id", tenant!.id)
        .is("deleted_at", null).is("source_participant_id", null).ilike("name", `%${first}%`).limit(10);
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
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={decide.isPending} onClick={() => decide.mutate({ id: request.id, activate: true, clientId: target === NEW ? null : target }, { onSuccess: onClose })}>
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
