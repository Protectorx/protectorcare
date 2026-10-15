// BR-1 (docs/business-rules.md) surfaces for care-provider subcontractors:
//   ReferSubcontractorCard      — any organisation's admin/manager adds a subcontractor; PRTCAS holds and onboards it
//   SubcontractorTransitionPanel — a subcontractor that became registered leaves PRTCAS (verify → plan → 30-day notice)
//   SubcontractorTransitionsQueue — PRTCAS staff verify / reject / stop those requests
//   CoordinationUnlockBanner    — in-house coordination progress ("3 of 5 clients onboarded")
// Every rule is enforced in the database; these only make the flow usable.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { edgeFunctionFailed, edgeFunctionMessage } from "@/lib/edge-function-error";
import { describeAbnProblem, normalizeAbn } from "@/lib/abn";
import {
  SUBCONTRACTOR_RULE_TEXT, SUBCONTRACTOR_RULE_TITLE, coordinationProgress, transitionStep, type TransitionStatus,
} from "@/lib/subcontractor-eligibility";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, UserPlus, LogOut, Clock, Check, X, Users } from "lucide-react";
import { SpaceCoordinatorPlans } from "./SpaceCoordinatorPlans";

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(name, args);
  if (error) throw new Error(error.message.replace(/^[a-z_]+:\s*/, ""));
  return data as T;
}

const PLAN_OPTIONS = [
  { code: "starter", label: "Starter" },
  { code: "professional", label: "Growth" },
  { code: "business", label: "Business" },
  { code: "enterprise", label: "Enterprise" },
];

/** Any organisation's admin or manager can add a care-provider subcontractor. It is held and onboarded by
 *  PRTCAS and can't provide care until PRTCAS approves its completed onboarding. */
export function ReferSubcontractorCard() {
  const [f, setF] = useState({ legal_name: "", trading_name: "", abn: "", contact_email: "" });
  const abnProblem = describeAbnProblem(f.abn, { required: false });
  const valid = f.legal_name.trim().length >= 2 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.contact_email) && !abnProblem;
  const refer = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("refer-subcontractor", {
        body: { ...f, abn: normalizeAbn(f.abn) || null },
      });
      if (edgeFunctionFailed(error, data)) throw new Error(await edgeFunctionMessage(error, data, "The subcontractor could not be added"));
    },
    onSuccess: () => {
      toast.success("Added. PRTCAS will onboard them — they've been sent an invite, and you'll hear when PRTCAS approves them.");
      setF({ legal_name: "", trading_name: "", abn: "", contact_email: "" });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2"><UserPlus className="h-4 w-4" /> Add a subcontractor</CardTitle>
        <p className="text-sm text-muted-foreground">
          Know a care provider that isn't NDIS or aged care registered? Add them here. They're onboarded and held by PRTCAS — not by
          your organisation — and can't provide care until PRTCAS approves their completed onboarding. You'll be told the outcome.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid sm:grid-cols-2 gap-3">
          <div className="space-y-1"><Label className="text-xs" htmlFor="ref-legal">Legal name *</Label><Input id="ref-legal" value={f.legal_name} onChange={(e) => setF((s) => ({ ...s, legal_name: e.target.value }))} /></div>
          <div className="space-y-1"><Label className="text-xs" htmlFor="ref-trading">Trading name</Label><Input id="ref-trading" value={f.trading_name} onChange={(e) => setF((s) => ({ ...s, trading_name: e.target.value }))} /></div>
          <div className="space-y-1">
            <Label className="text-xs" htmlFor="ref-abn">ABN</Label>
            <Input id="ref-abn" inputMode="numeric" value={f.abn} onChange={(e) => setF((s) => ({ ...s, abn: e.target.value }))} aria-invalid={abnProblem ? true : undefined} />
            {abnProblem && <p className="text-xs text-destructive">{abnProblem}</p>}
          </div>
          <div className="space-y-1"><Label className="text-xs" htmlFor="ref-email">Contact email *</Label><Input id="ref-email" type="email" value={f.contact_email} onChange={(e) => setF((s) => ({ ...s, contact_email: e.target.value }))} /></div>
        </div>
        <Button size="sm" onClick={() => refer.mutate()} disabled={!valid || refer.isPending}>
          {refer.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Add subcontractor
        </Button>
      </CardContent>
    </Card>
  );
}

type MyTransition = {
  entity_id: string; entity_status: string; exited_at: string | null;
  transition: null | { id: string; status: TransitionStatus; program: string; registration_number: string; notice_ends_at: string | null; plan_code: string | null };
};

/** For a subcontractor's own workspace: the only way to start operating on your own registration. */
export function SubcontractorTransitionPanel() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["my_subcontractor_transition"],
    queryFn: () => rpc<MyTransition | null>("get_my_subcontractor_transition"),
  });
  const [program, setProgram] = useState("ndis");
  const [number, setNumber] = useState("");
  const [plan, setPlan] = useState("professional");
  const [reason, setReason] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["my_subcontractor_transition"] });
  const declare = useMutation({
    mutationFn: () => rpc("subcontractor_declare_registration", { _entity_id: data!.entity_id, _program: program, _registration_number: number.trim() }),
    onSuccess: () => { toast.success("Registration declared."); setNumber(""); refresh(); }, onError: (e: Error) => toast.error(e.message),
  });
  const choose = useMutation({
    mutationFn: () => rpc("subcontractor_choose_plan", { _transition_id: data!.transition!.id, _plan_code: plan }),
    onSuccess: () => { toast.success("Plan chosen — your 30-day notice has started."); refresh(); }, onError: (e: Error) => toast.error(e.message),
  });
  const cancel = useMutation({
    mutationFn: () => rpc("cancel_subcontractor_transition", { _transition_id: data!.transition!.id, _reason: reason.trim() }),
    onSuccess: () => { toast.success("Cancelled — you stay with PRTCAS."); setReason(""); refresh(); }, onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading || !data) return null;   // not a subcontractor workspace
  const t = data.transition;
  const open = t && ["declared", "verified", "notice"].includes(t.status);
  return (
    <Card className="border-warning/40" data-testid="subcontractor-transition">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2"><LogOut className="h-4 w-4" /> Registration — leave PRTCAS</CardTitle>
        <p className="text-sm text-muted-foreground"><strong>{SUBCONTRACTOR_RULE_TITLE}.</strong> {SUBCONTRACTOR_RULE_TEXT}</p>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm">{data.exited_at ? transitionStep("completed") : transitionStep(open ? t!.status : t?.status ?? null, t?.notice_ends_at)}</p>
        {!open && !data.exited_at && data.entity_status === "active" && (
          <div className="grid sm:grid-cols-[160px_1fr_auto] gap-2 items-end">
            <div className="space-y-1"><Label className="text-xs">Program</Label>
              <Select value={program} onValueChange={setProgram}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="ndis">NDIS</SelectItem><SelectItem value="aged_care">Aged care</SelectItem></SelectContent>
              </Select>
            </div>
            <div className="space-y-1"><Label className="text-xs" htmlFor="tr-num">Your registration number</Label><Input id="tr-num" value={number} onChange={(e) => setNumber(e.target.value)} /></div>
            <Button size="sm" onClick={() => declare.mutate()} disabled={!number.trim() || declare.isPending}>We're now registered</Button>
          </div>
        )}
        {t?.status === "verified" && (
          <div className="flex flex-wrap gap-2 items-end">
            <div className="space-y-1 min-w-[180px]"><Label className="text-xs">Plan for your own tenancy</Label>
              <Select value={plan} onValueChange={setPlan}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{PLAN_OPTIONS.map((p) => <SelectItem key={p.code} value={p.code}>{p.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <Button size="sm" onClick={() => choose.mutate()} disabled={choose.isPending}>Choose plan and start 30-day notice</Button>
          </div>
        )}
        {open && (
          <div className="flex flex-wrap gap-2 items-end">
            <div className="space-y-1 flex-1 min-w-[200px]"><Label className="text-xs" htmlFor="tr-reason">Reason (to cancel)</Label><Input id="tr-reason" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
            <Button size="sm" variant="outline" onClick={() => cancel.mutate()} disabled={reason.trim().length < 5 || cancel.isPending}>Stay with PRTCAS</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

type QueueRow = { id: string; business_name: string; program: string; registration_number: string; status: TransitionStatus;
  register_match: { register_loaded?: boolean; found?: boolean; status?: string } | null; plan_code: string | null; notice_ends_at: string | null };

/** PRTCAS staff: subcontractors asking to leave PRTCAS. Renders nothing for anyone else. */
export function SubcontractorTransitionsQueue() {
  const qc = useQueryClient();
  const { data = [] } = useQuery({
    queryKey: ["subcontractor_transitions"],
    queryFn: async () => { try { return (await rpc<QueueRow[]>("list_subcontractor_transitions")) ?? []; } catch { return []; } },
  });
  const [note, setNote] = useState<Record<string, string>>({});
  const decide = useMutation({
    mutationFn: (v: { id: string; approve: boolean }) => rpc("verify_subcontractor_transition", { _transition_id: v.id, _approve: v.approve, _note: note[v.id] || null }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["subcontractor_transitions"] }), onError: (e: Error) => toast.error(e.message),
  });
  if (data.length === 0) return null;
  return (
    <Card className="border-warning/40">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2"><Clock className="h-4 w-4" /> Subcontractors leaving PRTCAS <Badge variant="secondary">{data.length}</Badge></CardTitle>
        <p className="text-sm text-muted-foreground">Verify a declared registration against the regulator. Once verified they choose a plan and move to their own tenancy after 30 days' notice; until then they operate under PRTCAS.</p>
      </CardHeader>
      <CardContent className="space-y-2">
        {data.map((r) => (
          <div key={r.id} className="rounded-md border p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">{r.business_name}</p>
              <p className="text-xs text-muted-foreground">{r.program === "ndis" ? "NDIS" : "Aged care"} · <span className="font-mono">{r.registration_number}</span> · {transitionStep(r.status, r.notice_ends_at)}</p>
              {r.register_match && !r.register_match.register_loaded && <p className="text-xs text-muted-foreground">Official register not loaded — verify manually.</p>}
            </div>
            {r.status === "declared" && (
              <div className="flex gap-1.5 items-center">
                <Input className="h-8 w-48" placeholder="Note (required to reject)" value={note[r.id] ?? ""} onChange={(e) => setNote((s) => ({ ...s, [r.id]: e.target.value }))} />
                <Button size="sm" onClick={() => decide.mutate({ id: r.id, approve: true })} disabled={decide.isPending}><Check className="h-3.5 w-3.5 mr-1" /> Verify</Button>
                <Button size="sm" variant="outline" className="text-destructive" onClick={() => decide.mutate({ id: r.id, approve: false })} disabled={decide.isPending}><X className="h-3.5 w-3.5 mr-1" /> Reject</Button>
              </div>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

/** Subcontractor workspace: in-house coordination unlocks once 5 clients it onboarded are active under PRTCAS. */
export function CoordinationUnlockBanner({ entityId }: { entityId: string | null | undefined }) {
  const { data } = useQuery({
    queryKey: ["subcontractor_coordination_status", entityId],
    enabled: !!entityId,
    queryFn: () => rpc<{ onboarded_clients: number; required: number; unlocked: boolean }>("subcontractor_coordination_status", { _entity_id: entityId }),
  });
  if (!data) return null;
  const p = coordinationProgress(data.onboarded_clients, data.required);
  return (
    <div className="rounded-md border p-3 text-sm space-y-2" data-testid="coordination-unlock">
      <p className="flex items-center gap-2 font-medium"><Users className="h-4 w-4" /> {p.label}</p>
      <Progress value={Math.min(100, (data.onboarded_clients / data.required) * 100)} className="h-1.5" />
      <p className="text-xs text-muted-foreground">
        {p.unlocked
          ? "You can offer in-house coordination to your clients from Coordination. If the count falls below 5, existing coordination continues but no new coordinators or assignments can be added until you're back at 5."
          : "Counts clients you brought through Onboard client that PRTCAS has activated and that are still active."}
      </p>
    </div>
  );
}

type MySpace = { entity_id: string; name: string; status: string; space_activated_at: string | null; clients: number; workers: number; upcoming_shifts: number };
type SpaceClient = { client_id: string; name: string; segment: string | null; suburb: string | null; state: string | null; status: string | null; allocated_at: string; has_location: boolean };

/** BR-1 (owner decision 2): an approved subcontractor works in a PRTCAS-managed space — no tenant of its own.
 *  Shows the space's clients, worker and shift counts, the coordination unlock and the leave-PRTCAS flow.
 *  Renders nothing for anyone who isn't a space owner/admin. */
export function SubcontractorSpacePanel() {
  const { data: space } = useQuery({ queryKey: ["my_space"], queryFn: () => rpc<MySpace | null>("get_my_space") });
  const { data: clients = [] } = useQuery({
    queryKey: ["my_space_clients"], enabled: !!space,
    queryFn: async () => (await rpc<SpaceClient[]>("get_my_space_clients")) ?? [],
  });
  if (!space) return null;
  return (
    <div className="space-y-4" data-testid="subcontractor-space">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Your PRTCAS space</CardTitle>
          <p className="text-sm text-muted-foreground">
            {space.name} operates inside PRTCAS as a non-registered provider. You see only your own clients, workers and shifts; PRTCAS manages the space.
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-3 gap-2 text-center text-sm">
            <div className="rounded-md border p-2"><p className="text-lg font-semibold">{space.clients}</p><p className="text-xs text-muted-foreground">Clients</p></div>
            <div className="rounded-md border p-2"><p className="text-lg font-semibold">{space.workers}</p><p className="text-xs text-muted-foreground">Workers</p></div>
            <div className="rounded-md border p-2"><p className="text-lg font-semibold">{space.upcoming_shifts}</p><p className="text-xs text-muted-foreground">Upcoming shifts</p></div>
          </div>
          {clients.length > 0 && (
            <ul className="divide-y rounded-md border text-sm">
              {clients.map((c) => (
                <li key={c.client_id} className="flex items-center justify-between gap-2 p-2">
                  <span className="font-medium">{c.name}</span>
                  <span className="text-xs text-muted-foreground">{[c.suburb, c.state].filter(Boolean).join(", ") || "—"}{c.has_location ? "" : " · no service location yet"}</span>
                </li>
              ))}
            </ul>
          )}
          <CoordinationUnlockBanner entityId={space.entity_id} />
        </CardContent>
      </Card>
      <SubcontractorTransitionPanel />
    </div>
  );
}

type CaseloadRow = { assignment_id: string; client_id: string; client_name: string; suburb: string | null; start_date: string; end_date: string | null; next_visit: string | null };

/** A space worker who coordinates: their caseload (their own space's clients only), with the care-plan editor
 *  (owner: a space coordinator amends plans, goals and funded supports like a tenant coordinator). */
export function SpaceCaseloadCard() {
  const { data = [] } = useQuery({ queryKey: ["space-caseload"], queryFn: async () => (await rpc<CaseloadRow[]>("get_my_space_caseload")) ?? [] });
  const [planFor, setPlanFor] = useState<CaseloadRow | null>(null);
  if (data.length === 0) return null;
  return (
    <Card data-testid="space-caseload">
      <CardHeader className="pb-2"><CardTitle className="text-base">My coordination caseload</CardTitle></CardHeader>
      <CardContent>
        <ul className="divide-y rounded-md border text-sm">
          {data.map((r) => (
            <li key={r.assignment_id} className="flex items-center justify-between gap-2 p-2">
              <span className="font-medium">{r.client_name}</span>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                {r.suburb ?? "—"} · {r.next_visit ? `next visit ${new Date(r.next_visit).toLocaleDateString("en-AU")}` : "no visit booked"}
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setPlanFor(r)}>Care plan</Button>
              </span>
            </li>
          ))}
        </ul>
        {planFor && <SpaceCoordinatorPlans clientId={planFor.client_id} clientName={planFor.client_name} open onClose={() => setPlanFor(null)} />}
      </CardContent>
    </Card>
  );
}
