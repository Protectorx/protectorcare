import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Helmet } from "react-helmet-async";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Building2, Plus, UserPlus, Users, Loader2, X, ShieldCheck } from "lucide-react";
import { ModuleHeader } from "@/components/ModuleHeader";

type Allocation = { allocation_id: string; participant_id: string; name: string };
type Provider = {
  id: string; entity_name: string; abn: string | null; kind: string;
  supplier_type: string; status: string; users: string[]; allocations: Allocation[];
};
type ClientOpt = { id: string; name: string; ndis_number: string | null };
type OversightRow = {
  provider_id: string; entity_name: string; status: string;
  worker_count: number; active_participants: number;
  blocking_compliance_gaps: number; open_incidents: number;
  shifts_30d: number; shifts_missing_notes_30d: number; liability_shifts: number;
};

async function admin<T = any>(payload: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("ndis-admin", { body: payload });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data as T;
}

export default function NdisProviderAdmin() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({ entity_name: "", abn: "", kind: "subcontractor", supplier_type: "organisation" });

  const { data: providers = [], isLoading, error } = useQuery<Provider[]>({
    queryKey: ["ndis-admin-overview"],
    queryFn: async () => (await admin<{ providers: Provider[] }>({ action: "overview" })).providers,
    enabled: !!user?.id,
  });
  const { data: clients = [] } = useQuery<ClientOpt[]>({
    queryKey: ["ndis-allocatable-clients"],
    queryFn: async () => (await admin<{ clients: ClientOpt[] }>({ action: "allocatable_clients" })).clients,
    enabled: !!user?.id,
  });
  const { data: oversight = [] } = useQuery<OversightRow[]>({
    queryKey: ["ndis-contractor-oversight"],
    queryFn: async () => (await admin<{ oversight: OversightRow[] }>({ action: "oversight" })).oversight,
    enabled: !!user?.id,
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ["ndis-admin-overview"] });

  const createProvider = useMutation({
    mutationFn: () => admin({ action: "create_provider", ...form }),
    onSuccess: () => { toast.success("Provider created"); setCreateOpen(false);
      setForm({ entity_name: "", abn: "", kind: "subcontractor", supplier_type: "organisation" }); refresh(); },
    onError: (e: any) => toast.error(e.message || "Failed"),
  });
  const linkUser = useMutation({
    mutationFn: (v: { provider_id: string; email: string }) => admin({ action: "link_user", ...v }),
    onSuccess: (d: any) => {
      if (d?.ok) toast.success("User linked");
      else toast.error(d?.error || "No user with that email");
      refresh();
    },
    onError: (e: any) => toast.error(e.message || "Failed"),
  });
  const allocate = useMutation({
    mutationFn: (v: { provider_id: string; participant_id: string }) => admin({ action: "allocate", ...v }),
    onSuccess: () => { toast.success("Participant allocated"); refresh(); },
    onError: (e: any) => toast.error(e.message || "Failed"),
  });
  const endAlloc = useMutation({
    mutationFn: (allocation_id: string) => admin({ action: "end_allocation", allocation_id }),
    onSuccess: () => { toast.success("Allocation ended"); refresh(); },
    onError: (e: any) => toast.error(e.message || "Failed"),
  });

  return (
    <>
      <Helmet><title>NDIS Providers | ProtectorCare</title></Helmet>
      <div className="p-4 md:p-6 space-y-6 max-w-4xl mx-auto">
        <ModuleHeader
          icon={Building2}
          title={<>NDIS Providers &amp; Allocations</>}
          description="Subcontractor, marketplace and external providers, and the participants allocated to each."
          actions={<>
          <Dialog open={createOpen} onOpenChange={setCreateOpen}>
            <DialogTrigger asChild>
              <Button size="sm" className="gap-1.5"><Plus className="h-3.5 w-3.5" /> New Provider</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader><DialogTitle>New Provider</DialogTitle></DialogHeader>
              <div className="space-y-3 pt-2">
                <div className="space-y-1.5">
                  <Label htmlFor="prov-entity-name">Entity name</Label>
                  <Input id="prov-entity-name" value={form.entity_name} onChange={(e) => setForm({ ...form, entity_name: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="prov-abn">ABN (optional)</Label>
                  <Input id="prov-abn" value={form.abn} onChange={(e) => setForm({ ...form, abn: e.target.value })} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="prov-kind">Kind</Label>
                    <Select value={form.kind} onValueChange={(v) => setForm({ ...form, kind: v })}>
                      <SelectTrigger id="prov-kind" aria-label="Provider kind"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="subcontractor">Subcontractor (umbrella)</SelectItem>
                        <SelectItem value="marketplace">Marketplace</SelectItem>
                        <SelectItem value="external">External</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="prov-supplier">Supplier type</Label>
                    <Select value={form.supplier_type} onValueChange={(v) => setForm({ ...form, supplier_type: v })}>
                      <SelectTrigger id="prov-supplier" aria-label="Supplier type"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="organisation">Organisation</SelectItem>
                        <SelectItem value="sole_trader">Sole trader</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                {form.kind === "subcontractor" && (
                  <p className="rounded-md border border-border bg-secondary/40 p-2.5 text-xs text-muted-foreground">
                    Umbrella terms: PRTCAS retains a flat <strong className="text-foreground">18%</strong> platform fee and remits 82% to the subcontractor, paid within ~7 days of cleared NDIA payment (PRODA cycle). Subcontractor maintains current worker screening, insurance, a signed service agreement, and SCHADS-compliant pay. Two compliance faults in 90 days may hold remittances until remediated.
                  </p>
                )}
                <Button className="w-full" disabled={!form.entity_name || createProvider.isPending}
                  onClick={() => createProvider.mutate()}>
                  {createProvider.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Create
                </Button>
              </div>
            </DialogContent>
          </Dialog>
          </>}
        />

        {oversight.length > 0 && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-primary" /> Contractor oversight
              </CardTitle>
              <p className="text-xs text-muted-foreground">Genuine service-oversight posture per subcontractor — the evidence you show an auditor. Red needs attention.</p>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground border-b">
                    <th className="py-1.5 pr-3">Provider</th>
                    <th className="px-2 text-center">Workers</th>
                    <th className="px-2 text-center">Participants</th>
                    <th className="px-2 text-center">Screening/insurance gaps</th>
                    <th className="px-2 text-center">Open incidents</th>
                    <th className="px-2 text-center">Shifts 30d</th>
                    <th className="px-2 text-center">Missing notes</th>
                    <th className="px-2 text-center">Liability</th>
                  </tr>
                </thead>
                <tbody>
                  {oversight.map((o) => (
                    <tr key={o.provider_id} className="border-b last:border-0">
                      <td className="py-1.5 pr-3 font-medium">{o.entity_name}</td>
                      <td className="px-2 text-center">{o.worker_count}</td>
                      <td className="px-2 text-center">{o.active_participants}</td>
                      <td className={`px-2 text-center ${o.blocking_compliance_gaps > 0 ? "font-semibold text-destructive" : ""}`}>{o.blocking_compliance_gaps}</td>
                      <td className={`px-2 text-center ${o.open_incidents > 0 ? "font-semibold text-warning-emphasis" : ""}`}>{o.open_incidents}</td>
                      <td className="px-2 text-center">{o.shifts_30d}</td>
                      <td className={`px-2 text-center ${o.shifts_missing_notes_30d > 0 ? "font-semibold text-warning-emphasis" : ""}`}>{o.shifts_missing_notes_30d}</td>
                      <td className={`px-2 text-center ${o.liability_shifts > 0 ? "font-semibold text-destructive" : ""}`}>{o.liability_shifts}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        )}

        {isLoading ? (
          <div className="flex justify-center py-16"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
        ) : error ? (
          <Card><CardContent className="py-12 text-center text-sm text-destructive">Couldn't load providers. Please refresh and try again.</CardContent></Card>
        ) : providers.length === 0 ? (
          <Card><CardContent className="py-12 text-center text-sm text-muted-foreground">No providers yet. Create one to start allocating participants.</CardContent></Card>
        ) : (
          providers.map((p) => (
            <Card key={p.id}>
              <CardHeader className="pb-2">
                <CardTitle className="text-base font-semibold flex items-center gap-2">
                  {p.entity_name}
                  <Badge variant="outline" className="capitalize">{p.kind}</Badge>
                  <Badge variant={p.status === "active" ? "default" : "secondary"}>{p.status}</Badge>
                  {p.abn && <span className="text-xs font-normal text-muted-foreground">ABN {p.abn}</span>}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <LinkUserRow onLink={(email) => linkUser.mutate({ provider_id: p.id, email })} users={p.users} pending={linkUser.isPending} />
                <AllocateRow clients={clients} allocated={p.allocations}
                  onAllocate={(participant_id) => allocate.mutate({ provider_id: p.id, participant_id })}
                  onEnd={(allocation_id) => endAlloc.mutate(allocation_id)} pending={allocate.isPending} />
              </CardContent>
            </Card>
          ))
        )}
      </div>
    </>
  );
}

function LinkUserRow({ users, onLink, pending }: { users: string[]; onLink: (email: string) => void; pending: boolean }) {
  const [email, setEmail] = useState("");
  return (
    <div>
      <div className="flex items-center gap-2 mb-1.5 text-sm font-medium"><Users className="h-4 w-4" /> Logins</div>
      <div className="flex flex-wrap gap-1.5 mb-2">
        {users.length === 0 ? <span className="text-xs text-muted-foreground">No linked users</span>
          : users.map((u) => <Badge key={u} variant="secondary">{u}</Badge>)}
      </div>
      <div className="flex gap-2">
        <Input placeholder="user@email.com (existing account)" value={email} onChange={(e) => setEmail(e.target.value)} className="max-w-xs" />
        <Button size="sm" variant="outline" disabled={!email || pending} onClick={() => { onLink(email); setEmail(""); }}>
          <UserPlus className="h-3.5 w-3.5 mr-1" /> Link
        </Button>
      </div>
    </div>
  );
}

function AllocateRow({ clients, allocated, onAllocate, onEnd, pending }:
  { clients: ClientOpt[]; allocated: Allocation[]; onAllocate: (id: string) => void; onEnd: (id: string) => void; pending: boolean }) {
  const [sel, setSel] = useState("");
  const allocatedIds = new Set(allocated.map((a) => a.participant_id));
  const options = clients.filter((c) => !allocatedIds.has(c.id));
  return (
    <div>
      <div className="flex items-center gap-2 mb-1.5 text-sm font-medium"><Building2 className="h-4 w-4" /> Allocated participants ({allocated.length})</div>
      <div className="flex flex-wrap gap-1.5 mb-2">
        {allocated.length === 0 ? <span className="text-xs text-muted-foreground">None</span>
          : allocated.map((a) => (
            <Badge key={a.allocation_id} variant="outline" className="gap-1">
              {a.name}
              <button onClick={() => onEnd(a.allocation_id)} className="hover:text-destructive" aria-label={`End allocation for ${a.name}`}>
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
      </div>
      <div className="flex gap-2">
        <Select value={sel} onValueChange={setSel}>
          <SelectTrigger className="max-w-xs"><SelectValue placeholder="Choose a participant…" /></SelectTrigger>
          <SelectContent>
            {options.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button size="sm" variant="outline" disabled={!sel || pending} onClick={() => { onAllocate(sel); setSel(""); }}>
          <Plus className="h-3.5 w-3.5 mr-1" /> Allocate
        </Button>
      </div>
    </div>
  );
}
