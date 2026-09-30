// Provider side of PM onboarding: plan managers send a plan-managed client's details and NDIS plan;
// a manager here confirms (creating or linking the client and recording the PM engagement) or
// declines with a reason. Budgets are then loaded from the plan on the client record.
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tag } from "@/components/workspace/primitives";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { sendPortalInvites, type PortalCandidate } from "@/lib/intake-chain";
import { useAuth } from "@/contexts/AuthContext";
import { openPlanFile, useDecidePmOnboarding, usePmOnboardingRequests } from "@/hooks/use-pm-workspace";
import type { PmOnboardingRequest } from "@/lib/pm-workspace";

const day = (iso: string | null) => (iso ? format(new Date(`${iso.slice(0, 10)}T00:00:00`), "d MMM yyyy") : null);
const NEW = "__new__";

export function PmOnboardingInbox() {
  const { tenant } = useAuth();
  const { data = [] } = usePmOnboardingRequests({ tenantId: tenant?.id ?? null });
  const [confirming, setConfirming] = useState<PmOnboardingRequest | null>(null);
  const [declining, setDeclining] = useState<PmOnboardingRequest | null>(null);
  const pending = data.filter((r) => r.status === "submitted");
  if (pending.length === 0) return null;

  return (
    <div className="space-y-2">
      <h3 className="text-[10px] font-bold uppercase tracking-[0.12em] text-primary">Clients to onboard for plan managers · {pending.length}</h3>
      <div className="divide-y border-2 border-border">
        {pending.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-sm">
            <div>
              <div className="font-bold">{r.participant_name}</div>
              <div className="text-[11px] text-foreground/50">
                {[r.email, r.date_of_birth ? `born ${day(r.date_of_birth)}` : null, r.plan_start ? `plan ${day(r.plan_start)}${r.plan_end ? ` – ${day(r.plan_end)}` : ""}` : null, `sent ${day(r.created_at)}`].filter(Boolean).join(" · ")}
              </div>
              {r.notes && <div className="mt-1 text-[12px] text-foreground/70">{r.notes}</div>}
            </div>
            <div className="flex items-center gap-2">
              {r.plan_file_path ? <Button size="sm" variant="ghost" onClick={() => openPlanFile(r.plan_file_path!)}>View plan</Button> : <Tag tone="outline">No plan attached</Tag>}
              <Button size="sm" onClick={() => setConfirming(r)}>Confirm</Button>
              <Button size="sm" variant="outline" onClick={() => setDeclining(r)}>Decline</Button>
            </div>
          </div>
        ))}
      </div>
      {confirming && <ConfirmDialog request={confirming} onClose={() => setConfirming(null)} />}
      {declining && <DeclineDialog request={declining} onClose={() => setDeclining(null)} />}
    </div>
  );
}

function ConfirmDialog({ request, onClose }: { request: PmOnboardingRequest; onClose: () => void }) {
  const { tenant } = useAuth();
  const decide = useDecidePmOnboarding();
  const [target, setTarget] = useState(NEW);
  const [done, setDone] = useState(false);
  // What happened to the client / family portal invites after confirming (design: "portal invites
  // sent to the client and any consented family member"). Reported as it happened, never assumed.
  const [invites, setInvites] = useState<{ sent: string[]; failed: string[]; none: boolean; error: string | null } | null>(null);
  const sendInvites = async (clientId: string | null) => {
    if (!clientId) { setInvites({ sent: [], failed: [], none: false, error: "The client record wasn't returned, so no portal invites were sent." }); return; }
    const { data, error } = await dbRpc<PortalCandidate[]>("client_portal_invite_candidates", { _client_id: clientId });
    if (error) { setInvites({ sent: [], failed: [], none: false, error: `Couldn't check who needs a portal invite: ${error.message}` }); return; }
    const list = data ?? [];
    if (list.length === 0) { setInvites({ sent: [], failed: [], none: true, error: null }); return; }
    const out = await sendPortalInvites(list, tenant?.name);
    const name = (id: string) => list.find((c) => c.record_id === id)?.name ?? "someone";
    setInvites({ sent: out.filter((o) => o.ok).map((o) => name(o.record_id)), failed: out.filter((o) => !o.ok).map((o) => name(o.record_id)), none: false, error: null });
  };
  // Offer existing clients with a matching name so the person isn't created twice.
  const { data: matches = [] } = useQuery({
    queryKey: ["pmo_matches", tenant?.id, request.participant_name],
    enabled: !!tenant,
    queryFn: async () => {
      const first = request.participant_name.trim().split(/\s+/)[0].replace(/[%_]/g, "");
      const { data, error } = await dbUntyped.from("clients").select("id, name, date_of_birth").eq("tenant_id", tenant!.id)
        .is("deleted_at", null).ilike("name", `%${first}%`).limit(10);
      if (error) throw error;
      return (data ?? []) as Array<{ id: string; name: string; date_of_birth: string | null }>;
    },
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Onboard {request.participant_name}</DialogTitle></DialogHeader>
        {done ? (
          <div className="space-y-3 text-sm">
            <p>The client is on your books and linked to the plan manager. Next, load the plan budgets: open the client and upload the plan{request.plan_file_path ? " (use View plan to download it)" : ""}.</p>
            {invites === null ? <p className="text-foreground/60">Sending portal invites…</p>
              : invites.error ? <p className="text-destructive">{invites.error} Invite them from Portals → Client portal.</p>
              : invites.none ? <p className="text-foreground/70">No portal invites were sent: the client and their consented family either already have a login or have no email on file.</p>
              : (
                <p className="text-foreground/70">
                  {invites.sent.length > 0 && <>Portal invites sent to {invites.sent.join(", ")}. </>}
                  {invites.failed.length > 0 && <span className="text-destructive">Couldn’t send to {invites.failed.join(", ")} — try again from Portals.</span>}
                </p>
              )}
            <Link to="/client-management" className="underline" onClick={onClose}>Go to Client Management</Link>
          </div>
        ) : (
          <div className="space-y-3 text-sm">
            <p className="text-foreground/70">Creates the client (or links an existing one) as plan-managed and records the plan manager’s engagement.</p>
            <Select value={target} onValueChange={setTarget}>
              <SelectTrigger aria-label="Client record"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NEW}>Create a new client record</SelectItem>
                {matches.map((m) => <SelectItem key={m.id} value={m.id}>Link existing: {m.name}{m.date_of_birth ? ` (born ${day(m.date_of_birth)})` : ""}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        )}
        <DialogFooter>
          {done ? <Button onClick={onClose}>Close</Button> : (
            <>
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button disabled={decide.isPending}
                onClick={() => decide.mutate({ id: request.id, confirm: true, clientId: target === NEW ? null : target }, {
                  onSuccess: (clientId) => { setDone(true); void sendInvites(clientId ?? null); },
                })}>
                Confirm & onboard
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeclineDialog({ request, onClose }: { request: PmOnboardingRequest; onClose: () => void }) {
  const decide = useDecidePmOnboarding();
  const [reason, setReason] = useState("");
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Decline {request.participant_name}</DialogTitle></DialogHeader>
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason — sent to the plan manager" aria-label="Reason" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!reason.trim() || decide.isPending} onClick={() => decide.mutate({ id: request.id, confirm: false, notes: reason }, { onSuccess: onClose })}>Decline</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
