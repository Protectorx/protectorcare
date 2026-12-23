// Client Management > Early Childhood: NDIS participants younger than 9 and their early childhood teams. The office
// builds each child's team, names the key worker the family chose, and sees the goals and team reports.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Loader2 } from "lucide-react";
import { EcWorkspacePanel } from "@/components/early-childhood/EcWorkspacePanel";
import { EC_AGE_LIMIT, ageOn } from "@/lib/early-childhood";
import { todayIso } from "@/lib/rn-coverage-week";

type ChildRow = { id: string; name: string; preferred_name: string | null; date_of_birth: string | null };

export default function EarlyChildhoodTab() {
  const { tenantId } = useAuth();
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const today = todayIso();

  const { data: clients = [], isLoading, error } = useQuery({
    queryKey: ["ec_children", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("clients")
        .select("id, name, preferred_name, date_of_birth")
        .eq("segment", "ndis")
        .is("deleted_at", null)
        .not("date_of_birth", "is", null)
        .order("name");
      if (error) throw new Error(`Couldn't load participants: ${error.message}`);
      return (data ?? []) as ChildRow[];
    },
    enabled: !!tenantId,
  });

  const children = useMemo(() => {
    const q = search.trim().toLowerCase();
    return clients
      .map((c) => ({ ...c, age: ageOn(c.date_of_birth, today) }))
      .filter((c) => c.age !== null && c.age < EC_AGE_LIMIT)
      .filter((c) => !q || `${c.preferred_name ?? ""} ${c.name}`.toLowerCase().includes(q));
  }, [clients, search, today]);

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Early childhood teams</h2>
        <p className="text-sm text-muted-foreground">
          NDIS participants younger than {EC_AGE_LIMIT}. Put the child's therapists on one team, name the key worker the family
          chose, split each goal across the disciplines, and collate one team report.
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-[16rem_1fr]">
        <Card>
          <CardContent className="space-y-2 p-3">
            <Input aria-label="Find a child" placeholder="Find a child" value={search} onChange={(e) => setSearch(e.target.value)} />
            {isLoading ? (
              <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin" aria-label="Loading" /></div>
            ) : error ? (
              <p className="text-sm text-destructive">{(error as Error).message}</p>
            ) : children.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No NDIS participants younger than {EC_AGE_LIMIT} with a date of birth.
              </p>
            ) : (
              <ul className="space-y-1">
                {children.map((c) => (
                  <li key={c.id}>
                    <Button variant={selected === c.id ? "secondary" : "ghost"} className="w-full justify-between"
                            onClick={() => setSelected(c.id)}>
                      <span className="truncate">{c.preferred_name || c.name}</span>
                      <span className="text-xs text-muted-foreground">{c.age}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        {selected ? <EcWorkspacePanel clientId={selected} /> : (
          <p className="self-center text-sm text-muted-foreground">Choose a child to see their team.</p>
        )}
      </div>
    </div>
  );
}
