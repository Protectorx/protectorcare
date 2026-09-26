import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Zap } from "lucide-react";
import { StubBanner } from "@/components/StubBanner";
import { ModuleHeader } from "@/components/ModuleHeader";

/**
 * Marketing automation rules are stored (public.automation_rules) but NO process executes them:
 * a rule has only a generic trigger kind ("event" / "time" / "condition") and an action kind, with
 * no event, audience, template or schedule to act on, and nothing in the database or edge
 * functions reads the table. So this page no longer lets anyone create or "activate" rules that
 * would sit there showing Active with 0 runs forever. Existing rows are listed read-only as
 * "Not running", and automations that do run live in Workflows (fired server-side).
 */
export default function MarketingAutomation() {
  const { tenantId } = useAuth();

  const { data: rules = [], isLoading, error, refetch } = useQuery({
    queryKey: ["automation_rules", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.from("automation_rules").select("*").order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenantId,
  });

  return (
    <div className="space-y-6">
      <StubBanner
        title="Marketing automation rules do not run"
        message="There is no engine behind these rules yet: a rule has no event, audience, message template or schedule to act on, so nothing would ever send. You can't create new rules here. Use Workflows to email, notify, create tasks or call a webhook when an invoice, task, deal, order or employee record is created or changes — those run on the server."
      />
      <ModuleHeader
        moduleId="marketing-automation"
        title="Marketing Automation"
        description="Saved automation rules (not running)"
        actions={<Button asChild><Link to="/workflows">Open Workflows</Link></Button>}
      />
      <Card><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Trigger</TableHead><TableHead>Action</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
          <TableBody>
            {isLoading ? <TableRow><TableCell colSpan={4} className="text-center py-8">Loading…</TableCell></TableRow> :
             error ? (
               <TableRow><TableCell colSpan={4} className="text-center py-8">
                 <p className="text-destructive">Automation rules could not be loaded: {(error as Error).message}</p>
                 <Button variant="outline" size="sm" className="mt-2" onClick={() => refetch()}>Try again</Button>
               </TableCell></TableRow>
             ) :
             rules.length === 0 ? <TableRow><TableCell colSpan={4} className="text-center py-8 text-muted-foreground">No saved automation rules.</TableCell></TableRow> :
             rules.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="font-medium"><Zap className="h-4 w-4 inline mr-1" />{r.name}</TableCell>
                <TableCell><Badge variant="outline">{r.trigger_type}</Badge></TableCell>
                <TableCell><Badge variant="secondary">{r.action_type}</Badge></TableCell>
                <TableCell><Badge variant="outline" className="text-muted-foreground">Not running</Badge></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
    </div>
  );
}
