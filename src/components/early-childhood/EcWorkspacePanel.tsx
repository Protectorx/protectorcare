// One child's early childhood team: who is on it and who the key worker is, the goals split across disciplines, and
// the team reports. The same panel serves the office (Client Management) and the therapists (worker portal); what
// each person can change comes from the server's answer (can_manage_team, can_lead, my_discipline).
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Loader2 } from "lucide-react";
import { EcTeamSection } from "./EcTeamSection";
import { EcGoalsSection } from "./EcGoalsSection";
import { EcReportsSection } from "./EcReportsSection";
import { EC_AGE_LIMIT, ecApi } from "@/lib/early-childhood";
import { todayIso } from "@/lib/rn-coverage-week";

export function EcWorkspacePanel({ clientId }: { clientId: string }) {
  const { data: ws, isLoading, error } = useQuery({
    queryKey: ["ec_workspace", clientId],
    queryFn: () => ecApi.workspace(clientId),
  });

  if (isLoading) {
    return <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Loading" /></div>;
  }
  if (error || !ws) {
    return <p className="text-sm text-destructive">{(error as Error | null)?.message ?? "Couldn't load the child's team."}</p>;
  }

  const notEligible = !ws.eligible
    ? ws.age === null
      ? "No date of birth recorded, so no key worker can be named yet."
      : ws.age >= EC_AGE_LIMIT
        ? `${ws.child_name} is ${ws.age}: the early childhood approach is for children younger than ${EC_AGE_LIMIT}, so no new key worker can be named.`
        : "The key worker role is for NDIS participants."
    : null;

  return (
    <Card>
      <CardHeader className="space-y-1">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          {ws.child_name}
          {ws.age !== null && <span className="text-sm font-normal text-muted-foreground">age {ws.age}</span>}
          {ws.eligible && <Badge variant="outline">Early childhood approach</Badge>}
        </CardTitle>
        {notEligible && <p className="text-sm text-muted-foreground">{notEligible}</p>}
      </CardHeader>
      <CardContent className="space-y-6">
        <EcTeamSection ws={ws} />
        <EcGoalsSection ws={ws} />
        <EcReportsSection ws={ws} today={todayIso()} />
      </CardContent>
    </Card>
  );
}
