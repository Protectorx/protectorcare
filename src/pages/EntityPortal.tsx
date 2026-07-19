import { useQuery } from "@tanstack/react-query";
import { Navigate, useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Loader2, Building2, Users, ShieldCheck, LogOut } from "lucide-react";
import { format } from "date-fns";

type EntityRow = { entity_id: string; entity_type: string; legal_name: string; trading_name: string | null; status: string; member_role: string };
type ParticipantRow = { participant_id: string; participant_name: string | null; service_kind: string; entity_id: string; entity_name: string | null; engaged_since: string | null };

const KIND_LABEL: Record<string, string> = { pm: "Plan management", sc: "Support coordination" };

/**
 * Scoped PM/SC portal. An entity member ("partner" role, tenant-less) lands here and sees ONLY the
 * participants engaged with their entity — served by the get_my_entities / get_entity_participants
 * SECURITY DEFINER RPCs, which are the entire data firewall. No tenant, no broad table access.
 */
export default function EntityPortal() {
  const { user, profile, isLoading, signOut } = useAuth();
  const navigate = useNavigate();

  const { data: entities = [], isLoading: le } = useQuery({
    queryKey: ["my_entities"],
    queryFn: async () => {
      const { data, error } = await dbRpc<EntityRow[]>("get_my_entities");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: !!user,
  });

  const { data: participants = [], isLoading: lp } = useQuery({
    queryKey: ["entity_participants"],
    queryFn: async () => {
      const { data, error } = await dbRpc<ParticipantRow[]>("get_entity_participants");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: !!user,
  });

  if (!isLoading && !user) return <Navigate to="/login" replace />;

  const handleLogout = async () => { await signOut(); navigate("/login"); };

  return (
    <div className="min-h-screen bg-background">
      <div className="border-b bg-card">
        <div className="max-w-4xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-primary" />
            <span className="font-semibold">ProtectorCare — Partner portal</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground hidden sm:inline">{profile?.full_name}</span>
            <Button variant="ghost" size="sm" onClick={handleLogout}><LogOut className="h-4 w-4 mr-1" /> Sign out</Button>
          </div>
        </div>
      </div>

      <div className="max-w-4xl mx-auto px-4 py-8 space-y-6">
        {/* Who am I */}
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><Building2 className="h-4 w-4" /> Your business</CardTitle></CardHeader>
          <CardContent>
            {le ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            : entities.length === 0 ? <p className="text-sm text-muted-foreground">No active entity membership. Contact ProtectorCare if you believe this is an error.</p>
            : entities.map((e) => (
              <div key={e.entity_id} className="flex items-center justify-between py-1.5 first:pt-0">
                <div>
                  <p className="text-sm font-medium">{e.trading_name || e.legal_name}</p>
                  <p className="text-[11px] text-muted-foreground capitalize">{e.entity_type.replace(/_/g, " ")} · your role: {e.member_role}</p>
                </div>
                <Badge variant={e.status === "active" ? "default" : "secondary"} className="capitalize">{e.status}</Badge>
              </div>
            ))}
          </CardContent>
        </Card>

        {/* Engaged participants */}
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><Users className="h-4 w-4" /> Your participants <Badge variant="secondary">{participants.length}</Badge></CardTitle></CardHeader>
          <CardContent className="p-0 divide-y">
            {lp ? <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
            : participants.length === 0 ? <p className="px-4 py-8 text-center text-sm text-muted-foreground">No participants have chosen your service yet. Participants select their plan manager and support coordinator themselves — you'll see them here once engaged.</p>
            : participants.map((p) => (
              <div key={`${p.participant_id}-${p.service_kind}`} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{p.participant_name || "Participant"}</p>
                  <p className="text-[11px] text-muted-foreground">{KIND_LABEL[p.service_kind] || p.service_kind}{p.engaged_since ? ` · since ${format(new Date(p.engaged_since), "dd MMM yyyy")}` : ""}</p>
                </div>
                <Badge variant="outline" className="text-[10px] shrink-0">{p.entity_name}</Badge>
              </div>
            ))}
          </CardContent>
        </Card>

        <p className="text-xs text-muted-foreground text-center">You see only the participants engaged with your business. ProtectorCare is the registered provider; plan management and support coordination operate independently under its umbrella.</p>
      </div>
    </div>
  );
}
