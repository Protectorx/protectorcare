import { useMemo } from "react";
import { QueryError } from "@/components/QueryError";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Loader2, Users } from "lucide-react";
import { useReferToSc } from "@/hooks/use-sc-workspace";
import { toast } from "sonner";

interface Entity { id: string; entity_type: string; legal_name: string; trading_name: string | null; }
interface Engagement { participant_id: string; entity_id: string; service_kind: string; }
interface Client { id: string; name: string | null; }

const entName = (e?: Entity) => e ? (e.trading_name || e.legal_name) : null;

/**
 * Participant PM/SC choice. Umbrella staff record which independent Plan Manager and Support
 * Coordinator each participant has chosen (from the ACTIVE marketplace). The umbrella is never an
 * option — the firewall is structural (set_participant_engagement rejects a mismatched entity type).
 */
export default function ParticipantEngagementsTab() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const refer = useReferToSc();

  const { data: clients = [], isLoading: lc, error: clientsError, refetch: refetchClients } = useQuery({
    queryKey: ["pe_clients", tenant?.id],
    queryFn: async (): Promise<Client[]> => { const { data, error } = await dbUntyped.from("clients").select("id, name").eq("tenant_id", tenant!.id).is("deleted_at", null).order("name").limit(200);
    if (error) throw error; return (data ?? []) as Client[]; },
    enabled: !!tenant,
  });
  const { data: entities = [], error: entitiesError, refetch: refetchEntities } = useQuery({
    queryKey: ["pe_entities", tenant?.id],
    queryFn: async (): Promise<Entity[]> => { const { data, error } = await dbUntyped.from("business_entities").select("id, entity_type, legal_name, trading_name").eq("tenant_id", tenant!.id).eq("status", "active").order("legal_name");
    if (error) throw error; return (data ?? []) as Entity[]; },
    enabled: !!tenant,
  });
  const { data: engagements = [], isLoading: le, error: engagementsError, refetch: refetchEngagements } = useQuery({
    queryKey: ["pe_engagements", tenant?.id],
    queryFn: async (): Promise<Engagement[]> => { const { data, error } = await dbUntyped.from("participant_engagements").select("participant_id, entity_id, service_kind").eq("tenant_id", tenant!.id).eq("status", "active");
    if (error) throw error; return (data ?? []) as Engagement[]; },
    enabled: !!tenant,
  });

  const pmEntities = useMemo(() => entities.filter((e) => e.entity_type === "plan_management"), [entities]);
  const scEntities = useMemo(() => entities.filter((e) => e.entity_type === "support_coordination"), [entities]);
  const entById = useMemo(() => new Map(entities.map((e) => [e.id, e])), [entities]);
  const engMap = useMemo(() => {
    const m = new Map<string, { pm?: string; sc?: string }>();
    for (const e of engagements) {
      const cur = m.get(e.participant_id) ?? {};
      if (e.service_kind === "pm") cur.pm = e.entity_id; else if (e.service_kind === "sc") cur.sc = e.entity_id;
      m.set(e.participant_id, cur);
    }
    return m;
  }, [engagements]);

  const setEngagement = useMutation({
    // dbRpc resolves with { error } rather than rejecting: a refused call must reach onError, not the
    // "Choice recorded" toast.
    mutationFn: async ({ participant_id, entity_id, service_kind }: { participant_id: string; entity_id: string; service_kind: "pm" | "sc" }) => {
      const { error } = await dbRpc("set_participant_engagement", { _participant_id: participant_id, _entity_id: entity_id, _service_kind: service_kind });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pe_engagements"] }); toast.success("Choice recorded"); },
    onError: (e: Error) => toast.error(e.message),
  });

  // End an engagement without picking a replacement — the provider immediately loses access to the
  // participant (and their family). Mirrors the participant's own "stop working with" action.
  const disengage = useMutation({
    mutationFn: async ({ participant_id, entity_id }: { participant_id: string; entity_id: string }) => {
      const { error } = await dbRpc("disengage_subcontractor", { _participant_id: participant_id, _entity_id: entity_id });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pe_engagements"] }); toast.success("Engagement ended — the provider can no longer see this participant."); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (lc || le) return <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  const loadError = clientsError ?? entitiesError ?? engagementsError;
  if (loadError) {
    return <QueryError what="participant PM / SC choices" error={loadError} onRetry={() => { void refetchClients(); void refetchEntities(); void refetchEngagements(); }} />;
  }

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold flex items-center gap-2"><Users className="h-5 w-5" /> Participant PM / SC choice</h2>
        <p className="text-sm text-muted-foreground">Record each participant's chosen Plan Manager and Support Coordinator from the active marketplace. The umbrella can never be selected — PM/SC are independent providers.</p>
      </div>

      {pmEntities.length === 0 && scEntities.length === 0 && (
        <Card><CardContent className="py-4 text-sm text-warning-emphasis">No active PM/SC providers yet — invite and approve some in "PM/SC Providers" first.</CardContent></Card>
      )}

      <Card><CardContent className="p-0 divide-y">
        {clients.length === 0 ? <div className="py-10 text-center text-muted-foreground text-sm">No participants.</div>
        : clients.map((c) => {
          const eng = engMap.get(c.id) ?? {};
          return (
            <div key={c.id} className="grid sm:grid-cols-[1fr_auto_auto] items-center gap-3 p-3">
              <p className="font-medium text-sm truncate">{c.name || "—"}</p>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-muted-foreground w-6">PM</span>
                <Select value={eng.pm ?? ""} onValueChange={(v) => setEngagement.mutate({ participant_id: c.id, entity_id: v, service_kind: "pm" })}>
                  <SelectTrigger className="h-8 w-48"><SelectValue placeholder={pmEntities.length ? "Choose PM" : "None active"} /></SelectTrigger>
                  <SelectContent>{pmEntities.map((e) => <SelectItem key={e.id} value={e.id}>{entName(e)}</SelectItem>)}</SelectContent>
                </Select>
                {eng.pm && <Badge variant="secondary" className="text-[10px] hidden md:inline">{entName(entById.get(eng.pm))}</Badge>}
                {eng.pm && <Button variant="ghost" size="sm" className="h-8 px-2 text-xs text-destructive" onClick={() => disengage.mutate({ participant_id: c.id, entity_id: eng.pm! })}>End</Button>}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-muted-foreground w-6">SC</span>
                <Select value={eng.sc ?? ""} onValueChange={(v) => setEngagement.mutate({ participant_id: c.id, entity_id: v, service_kind: "sc" })}>
                  <SelectTrigger className="h-8 w-48"><SelectValue placeholder={scEntities.length ? "Choose SC" : "None active"} /></SelectTrigger>
                  <SelectContent>{scEntities.map((e) => <SelectItem key={e.id} value={e.id}>{entName(e)}</SelectItem>)}</SelectContent>
                </Select>
                {eng.sc && <Button variant="ghost" size="sm" className="h-8 px-2 text-xs text-destructive" onClick={() => disengage.mutate({ participant_id: c.id, entity_id: eng.sc! })}>End</Button>}
                {!eng.sc && scEntities.length > 0 && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" className="h-8 px-2 text-xs" disabled={refer.isPending}>Refer</Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Send to the coordinator’s RFS inbox — they accept or decline</DropdownMenuLabel>
                      {scEntities.map((e) => (
                        <DropdownMenuItem key={e.id} onSelect={() => refer.mutate({ participantId: c.id, entityId: e.id })}>{entName(e)}</DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </div>
          );
        })}
      </CardContent></Card>
    </div>
  );
}
