import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { dbRpc } from "@/integrations/supabase/db";
import { useMirrorClients, useSubContext } from "@/hooks/use-subcontractor-workspace";
import { coordinationProgress } from "@/lib/subcontractor-eligibility";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";
import { shortDate } from "./format";

interface SpaceCoordination {
  onboarded_clients: number; required: number; unlocked: boolean;
  assignments: Array<{ id: string; client_id: string; client_name: string; coordinator: string; start_date: string; end_date: string | null; active: boolean }>;
  candidates: Array<{ employee_id: string; full_name: string }>;
}

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(fn, args);
  if (error) throw new Error(error.message.replace(/^[a-z_]+:\s*/, ""));
  return data as T;
}

/** In-house coordination for a subcontractor's own clients (BR-1: unlocks at 5 clients it onboarded). In a PRTCAS
 *  space the coordinators are its own workers; a legacy own-tenant workspace uses the Coordination screen. */
export default function SubCoordination() {
  const qc = useQueryClient();
  const ctx = useSubContext();
  const isSpace = ctx.data?.mode === "space";
  const clients = useMirrorClients();
  const coord = useQuery({ queryKey: ["space-coordination"], enabled: isSpace, queryFn: () => rpc<SpaceCoordination | null>("get_my_space_coordination") });
  const [form, setForm] = useState({ client: "", employee: "", start: "", end: "" });
  const refresh = () => qc.invalidateQueries({ queryKey: ["space-coordination"] });
  const assign = useMutation({
    mutationFn: () => rpc("space_assign_coordinator", { _client_id: form.client, _employee_id: form.employee, _start_date: form.start || null, _end_date: form.end || null }),
    onSuccess: () => { toast.success("Coordinator assigned"); setForm({ client: "", employee: "", start: "", end: "" }); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const end = useMutation({
    mutationFn: (id: string) => rpc("space_end_coordinator_assignment", { _assignment_id: id, _reason: null }),
    onSuccess: () => { toast.success("Coordination ended"); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const p = coord.data ? coordinationProgress(coord.data.onboarded_clients, coord.data.required) : null;

  return (
    <SubcontractorShell title="Coordination" description="In-house coordination for your own clients — offered once 5 clients you onboarded are active under PRTCAS.">
      {!isSpace ? (
        <p className="text-sm text-muted-foreground">Your workspace runs on its own tenant: manage coordinators from <Link className="underline" to="/coordination">Coordination</Link>.</p>
      ) : (
        <SectionState loading={coord.isLoading} error={coord.error} empty={null}>
          {p && <p className="mb-3 text-sm font-medium" data-testid="coordination-progress">{p.label}</p>}
          {coord.data?.unlocked ? (
            <div className="mb-4 grid gap-2 sm:grid-cols-5 items-end">
              <div className="space-y-1"><Label>Client</Label>
                <Select value={form.client} onValueChange={(v) => setForm((f) => ({ ...f, client: v }))}>
                  <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
                  <SelectContent>{(clients.data ?? []).map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1"><Label>Coordinator</Label>
                <Select value={form.employee} onValueChange={(v) => setForm((f) => ({ ...f, employee: v }))}>
                  <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
                  <SelectContent>{(coord.data?.candidates ?? []).map((w) => <SelectItem key={w.employee_id} value={w.employee_id}>{w.full_name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1"><Label htmlFor="co-start">From</Label><Input id="co-start" type="date" value={form.start} onChange={(e) => setForm((f) => ({ ...f, start: e.target.value }))} /></div>
              <div className="space-y-1"><Label htmlFor="co-end">To (optional)</Label><Input id="co-end" type="date" value={form.end} onChange={(e) => setForm((f) => ({ ...f, end: e.target.value }))} /></div>
              <Button disabled={!form.client || !form.employee || assign.isPending} onClick={() => assign.mutate()}>Assign</Button>
            </div>
          ) : (
            <p className="mb-4 text-sm text-muted-foreground">Existing coordination keeps running; new coordinators can be added once you're back at 5.</p>
          )}
          <Table>
            <TableHeader><TableRow><TableHead>Client</TableHead><TableHead>Coordinator</TableHead><TableHead>Period</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {(coord.data?.assignments ?? []).map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="text-[13px] font-semibold">{a.client_name}</TableCell>
                  <TableCell className="text-[13px]">{a.coordinator}</TableCell>
                  <TableCell className="text-[13px]">{shortDate(a.start_date)}{a.end_date ? ` – ${shortDate(a.end_date)}` : " – ongoing"}</TableCell>
                  <TableCell className="text-right"><Button variant="outline" className="h-[34px] px-2.5 text-xs" disabled={end.isPending} onClick={() => end.mutate(a.id)}>End</Button></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </SectionState>
      )}
    </SubcontractorShell>
  );
}
