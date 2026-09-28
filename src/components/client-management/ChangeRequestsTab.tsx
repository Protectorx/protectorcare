import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Plus, Loader2, ShieldAlert, CheckCircle2, Info } from "lucide-react";
import {
  REQUEST_TYPES, REQUESTER_RELATIONSHIPS, URGENCIES, COST_FREE_TYPES,
  typeLabel, relationshipLabel, money, summariseGates, isOpen,
  type ChangeRequest, type GateResult,
} from "@/lib/change-requests";
import { humanise } from "@/lib/display-format";

/**
 * Change and upgrade requests.
 *
 * Anyone can raise one — the consent check binds on the DECISION, not on submission, because
 * refusing to let someone ask for help until a form exists is the wrong failure. The two gates are
 * evaluated server-side and shown here verbatim; this screen never decides anything itself.
 */
export default function ChangeRequestsTab() {
  const { tenantId, hasRole } = useAuth();
  const qc = useQueryClient();
  const canDecide = hasRole("manager") || hasRole("company_admin") || hasRole("platform_admin");
  const isAdmin = hasRole("company_admin") || hasRole("platform_admin");

  const [open, setOpen] = useState(false);
  const [deciding, setDeciding] = useState<ChangeRequest | null>(null);
  const [gates, setGates] = useState<GateResult | null>(null);
  const [notes, setNotes] = useState("");
  const [override, setOverride] = useState("");

  const [clientId, setClientId] = useState("");
  const [type, setType] = useState("increase_hours");
  const [relationship, setRelationship] = useState("staff");
  const [current, setCurrent] = useState("");
  const [requested, setRequested] = useState("");
  const [cost, setCost] = useState("");
  const [categoryCode, setCategoryCode] = useState("");
  const [rationale, setRationale] = useState("");
  const [urgency, setUrgency] = useState("routine");

  const reset = () => {
    setClientId(""); setType("increase_hours"); setRelationship("staff");
    setCurrent(""); setRequested(""); setCost(""); setCategoryCode("");
    setRationale(""); setUrgency("routine");
  };

  const { data: clients = [] } = useQuery({
    queryKey: ["clients-for-cr", tenantId],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await supabase.from("clients")
        .select("id, name").eq("tenant_id", tenantId!).is("deleted_at", null).order("name");
      if (error) throw error;
      return (data ?? []) as { id: string; name: string }[];
    },
  });

  const { data: requests = [], isLoading } = useQuery({
    queryKey: ["service_change_requests", tenantId],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("service_change_requests")
        .select("*").eq("tenant_id", tenantId!).order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as ChangeRequest[];
    },
  });

  const clientName = (id: string) => clients.find((c) => c.id === id)?.name ?? "—";

  const raise = useMutation({
    mutationFn: async () => {
      if (!clientId) throw new Error("Choose who this is for.");
      if (!requested.trim()) throw new Error("Say what is being asked for.");
      const { error } = await dbRpc("request_service_change", {
        _client_id: clientId,
        _request_type: type,
        _requested_value: requested.trim(),
        _rationale: rationale.trim() || null,
        _estimated_cost: cost ? Number(cost) : null,
        _category_code: categoryCode.trim() || null,
        _support_category: null,
        _current_value: current.trim() || null,
        _urgency: urgency,
        _requester_relationship: relationship,
        _care_plan_id: null,
        _estimated_period: null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Request raised");
      qc.invalidateQueries({ queryKey: ["service_change_requests"] });
      setOpen(false); reset();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const openDecision = async (r: ChangeRequest) => {
    setDeciding(r); setNotes(""); setOverride(""); setGates(null);
    const { data, error } = await dbRpc<GateResult>("evaluate_change_request_gates", { _request_id: r.id });
    if (error) { toast.error(error.message); return; }
    setGates(data as GateResult);
  };

  const decide = useMutation({
    mutationFn: async (approve: boolean) => {
      if (!deciding) return;
      const { error } = await dbRpc("decide_service_change_request", {
        _request_id: deciding.id,
        _approve: approve,
        _notes: notes.trim() || null,
        _override_reason: override.trim() || null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Decision recorded");
      qc.invalidateQueries({ queryKey: ["service_change_requests"] });
      setDeciding(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const summary = summariseGates(gates);
  const costFree = COST_FREE_TYPES.has(type);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">Change &amp; upgrade requests</h2>
          <p className="text-sm text-muted-foreground">
            Requests to change someone's supports, and the consent and funding behind each decision.
          </p>
        </div>
        <Button size="sm" onClick={() => setOpen(true)}>
          <Plus className="h-4 w-4 mr-2" /> Raise a request
        </Button>
      </div>

      <div className="flex gap-2 rounded-md border bg-muted/40 p-3 text-sm">
        <Info className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
        <p className="text-muted-foreground">
          Anyone can raise a request. Approving one needs consent on record when it was raised on
          someone's behalf, and enough remaining funding to pay for it — both checked when the
          decision is made, and stored with it.
        </p>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">
            Requests <Badge variant="secondary">{requests.length}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading…
            </div>
          ) : requests.length === 0 ? (
            <p className="py-6 text-sm text-muted-foreground">No requests yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Person</TableHead><TableHead>Asking for</TableHead>
                    <TableHead>Raised by</TableHead><TableHead className="text-right">Est.</TableHead>
                    <TableHead>Status</TableHead><TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {requests.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="font-medium">{clientName(r.client_id)}</TableCell>
                      <TableCell className="text-sm">
                        {typeLabel(r.request_type)}
                        <div className="text-xs text-muted-foreground">{r.requested_value}</div>
                      </TableCell>
                      <TableCell className="text-xs">{relationshipLabel(r.requester_relationship)}</TableCell>
                      <TableCell className="text-right font-mono tabular-nums text-sm">
                        {money(r.estimated_cost)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={
                          r.status === "approved" ? "secondary"
                          : r.status === "declined" ? "outline" : "default"
                        }>{humanise(r.status)}</Badge>
                        {r.override_reason && (
                          <div className="mt-0.5 flex items-center gap-1 text-xs text-warning-emphasis">
                            <ShieldAlert className="h-3 w-3" /> approved past a failed check
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {canDecide && isOpen(r.status) && (
                          <Button size="sm" variant="outline" onClick={() => openDecision(r)}>Decide</Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Raise ------------------------------------------------------------- */}
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) reset(); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Raise a change request</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-xs">Person</Label>
                <Select value={clientId} onValueChange={setClientId}>
                  <SelectTrigger className="h-9"><SelectValue placeholder="Choose…" /></SelectTrigger>
                  <SelectContent>
                    {clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Who is asking</Label>
                <Select value={relationship} onValueChange={setRelationship}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {REQUESTER_RELATIONSHIPS.map((x) =>
                      <SelectItem key={x.value} value={x.value}>{x.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-xs">What kind of change</Label>
                <Select value={type} onValueChange={setType}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {REQUEST_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Urgency</Label>
                <Select value={urgency} onValueChange={setUrgency}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {URGENCIES.map((u) => <SelectItem key={u.value} value={u.value}>{u.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-xs">Currently</Label>
                <Input className="h-9" value={current} onChange={(e) => setCurrent(e.target.value)}
                  placeholder="e.g. 4 hours/week" />
              </div>
              <div>
                <Label className="text-xs">Asking for</Label>
                <Input className="h-9" value={requested} onChange={(e) => setRequested(e.target.value)}
                  placeholder="e.g. 6 hours/week" />
              </div>
            </div>

            {!costFree && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-xs">Estimated extra cost (AUD)</Label>
                  <Input className="h-9" type="number" min="0" step="0.01" value={cost}
                    onChange={(e) => setCost(e.target.value)} placeholder="0.00" />
                </div>
                <div>
                  <Label className="text-xs">Support item / category code</Label>
                  <Input className="h-9" value={categoryCode} onChange={(e) => setCategoryCode(e.target.value)}
                    placeholder="e.g. 01_011_0107_1_1" />
                </div>
              </div>
            )}
            {costFree && (
              <p className="text-xs text-muted-foreground">
                {typeLabel(type)} does not buy anything extra, so no funding check applies.
              </p>
            )}

            <div>
              <Label className="text-xs">Why</Label>
              <Textarea rows={3} value={rationale} onChange={(e) => setRationale(e.target.value)}
                placeholder="What has changed, and what difference this would make" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={raise.isPending} onClick={() => raise.mutate()}>
              {raise.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null} Raise
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Decide ------------------------------------------------------------ */}
      <Dialog open={!!deciding} onOpenChange={(o) => { if (!o) setDeciding(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Decide this request</DialogTitle></DialogHeader>
          {!gates ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Checking consent and funding…
            </div>
          ) : (
            <div className="space-y-3">
              <div className={`flex gap-2 rounded-md border p-3 ${
                summary.tone === "ok" ? "bg-muted/40" : "border-destructive/40 bg-destructive/5"}`}>
                {summary.tone === "ok"
                  ? <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
                  : <ShieldAlert className="h-4 w-4 text-destructive mt-0.5 shrink-0" />}
                <div className="text-sm">
                  <p className="font-medium">{summary.headline}</p>
                  {summary.detail.map((d, i) => (
                    <p key={i} className="text-muted-foreground">{d}</p>
                  ))}
                </div>
              </div>

              {gates.estimated_cost != null && gates.remaining != null && (
                <div className="grid grid-cols-3 gap-2 text-sm">
                  <div><p className="text-xs text-muted-foreground">Requested</p>
                    <p className="font-mono tabular-nums">{money(gates.estimated_cost)}</p></div>
                  <div><p className="text-xs text-muted-foreground">Remaining</p>
                    <p className="font-mono tabular-nums">{money(gates.remaining)}</p></div>
                  <div><p className="text-xs text-muted-foreground">Shortfall</p>
                    <p className="font-mono tabular-nums">{money(gates.shortfall)}</p></div>
                </div>
              )}

              <div>
                <Label className="text-xs">Decision notes</Label>
                <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>

              {!gates.can_approve && (
                <div>
                  <Label className="text-xs">
                    Reason for approving anyway {isAdmin ? "(administrators only)" : ""}
                  </Label>
                  <Textarea rows={2} value={override} onChange={(e) => setOverride(e.target.value)}
                    placeholder="e.g. Escalating to NDIA for a plan review; risk accepted" />
                  <p className="mt-1 text-xs text-muted-foreground">
                    {isAdmin
                      ? "Recorded on the request. Declining never needs a reason."
                      : "Only a company administrator can approve past a failed check. You can still decline."}
                  </p>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeciding(null)}>Cancel</Button>
            <Button variant="destructive" disabled={decide.isPending} onClick={() => decide.mutate(false)}>
              Decline
            </Button>
            <Button
              disabled={decide.isPending || !gates || (!gates.can_approve && (!isAdmin || !override.trim()))}
              onClick={() => decide.mutate(true)}>
              {decide.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null} Approve
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
