import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tag } from "@/components/workspace/primitives";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { useMirrorClients, useSubShifts, useSubWorkers } from "@/hooks/use-subcontractor-workspace";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";

interface Note {
  id: string;
  shift_id: string | null;
  client_id: string | null;
  employee_id: string | null;
  note_type: string | null;
  content: string;
  created_at: string;
}

export default function SubCareNotes() {
  const { tenant } = useAuth();
  const clients = useMirrorClients();
  const workers = useSubWorkers();
  const ids = useMemo(() => (clients.data ?? []).map((c) => c.id), [clients.data]);
  const names = useMemo(() => new Map((clients.data ?? []).map((c) => [c.id, c.name])), [clients.data]);
  const shifts = useSubShifts(ids);
  const shiftDate = useMemo(() => new Map((shifts.data ?? []).map((x) => [x.id, x.shift_date])), [shifts.data]);
  const workerNames = useMemo(() => new Map((workers.data ?? []).map((w) => [w.id, w.full_name])), [workers.data]);

  // Notes filed at visit checkout for the subcontractor's own (mirror) clients.
  const notes = useQuery({
    queryKey: ["sub-care-notes", tenant?.id, ids],
    enabled: !!tenant && ids.length > 0,
    queryFn: async (): Promise<Note[]> => {
      const { data, error } = await dbUntyped
        .from("shift_notes")
        .select("id, shift_id, client_id, employee_id, note_type, content, created_at")
        .eq("tenant_id", tenant!.id)
        .in("client_id", ids)
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return data ?? [];
    },
  });

  return (
    <SubcontractorShell
      title="Care notes & wellbeing"
      description="Visit notes for your own clients — filed at checkout, visible to PRTCAS for compliance."
    >
      <SectionState
        loading={clients.isLoading || (ids.length > 0 && notes.isLoading)}
        error={clients.error || notes.error}
        empty={ids.length === 0 || notes.data?.length === 0 ? "No visit notes yet. Workers file them in the app when they check out." : null}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Client</TableHead>
              <TableHead>Visit</TableHead>
              <TableHead>Note</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(notes.data ?? []).map((n) => (
              <TableRow key={n.id}>
                <TableCell className="text-[13px] font-semibold align-top">{(n.client_id && names.get(n.client_id)) ?? "—"}</TableCell>
                <TableCell className="text-[13px] align-top whitespace-nowrap">
                  {/* The visit's date (the note's filing date for notes not tied to a visit in range). */}
                  {new Date(n.shift_id && shiftDate.get(n.shift_id) ? `${shiftDate.get(n.shift_id)}T00:00:00` : n.created_at)
                    .toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" })}
                  {n.employee_id && workerNames.get(n.employee_id) ? <div className="text-xs text-muted-foreground">{workerNames.get(n.employee_id)}</div> : null}
                </TableCell>
                <TableCell className="text-[13px] max-w-[60ch]">{n.content}</TableCell>
                <TableCell className="align-top"><Tag tone="neutral">Filed</Tag></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </SectionState>
    </SubcontractorShell>
  );
}
