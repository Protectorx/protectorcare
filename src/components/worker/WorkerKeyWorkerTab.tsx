// Worker portal > Early childhood: the children whose early childhood team this therapist is on. A team member adds
// their discipline's progress to a team report; the key worker also splits goals and collates and finalises the report.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Loader2 } from "lucide-react";
import { EcWorkspacePanel } from "@/components/early-childhood/EcWorkspacePanel";
import { disciplineLabel, ecApi } from "@/lib/early-childhood";

export default function WorkerKeyWorkerTab() {
  const [selected, setSelected] = useState<string | null>(null);
  const { data: children = [], isLoading, error } = useQuery({
    queryKey: ["ec_my_children"],
    queryFn: () => ecApi.myChildren(),
  });

  if (isLoading) return <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin" aria-label="Loading" /></div>;
  if (error) return <p className="text-sm text-destructive">{(error as Error).message}</p>;
  if (children.length === 0) {
    return (
      <Card><CardContent className="py-6 text-sm text-muted-foreground">
        You are not on any child's early childhood team. The office adds you with your discipline.
      </CardContent></Card>
    );
  }
  const current = selected ?? (children.length === 1 ? children[0].client_id : null);
  return (
    <div className="space-y-4">
      <ul className="flex flex-wrap gap-2">
        {children.map((c) => (
          <li key={c.client_id}>
            <Button variant={current === c.client_id ? "secondary" : "outline"} size="sm" onClick={() => setSelected(c.client_id)}>
              {c.child_name}
              <span className="ml-2 text-xs text-muted-foreground">{disciplineLabel(c.discipline)}</span>
              {c.is_key_worker && <Badge className="ml-2">Key worker</Badge>}
              {c.open_reports > 0 && <Badge variant="secondary" className="ml-2">{c.open_reports === 1 ? "1 report open" : `${c.open_reports} reports open`}</Badge>}
            </Button>
          </li>
        ))}
      </ul>
      {current ? <EcWorkspacePanel clientId={current} /> : (
        <p className="text-sm text-muted-foreground">Choose a child.</p>
      )}
    </div>
  );
}
