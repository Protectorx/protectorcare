import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { QueryError } from "@/components/QueryError";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import {
  useAssignCoordinatorBulk, useAssignmentList, useCoordinatorCandidates, useSetDesignation,
} from "@/hooks/use-coordination";
import { bulkResultSummary, coordinationErrorMessage } from "@/lib/coordination";
import { AssignCoordinatorForm } from "./AssignCoordinatorForm";
import { CoordinatorAssignmentsTable } from "./CoordinatorAssignmentsTable";

/**
 * Client Management → Coordinators (managers / company admins): every coordinator assignment in the
 * organisation, bulk assignment, and who may coordinate. All writes go through the
 * coordinator-assignment RPCs (tenant + role checked, audit-logged, coordinator notified).
 */
export default function CoordinatorAssignmentsBoard() {
  const [showEnded, setShowEnded] = useState(false);
  const [search, setSearch] = useState("");
  const [bulkOpen, setBulkOpen] = useState(false);
  const { data: rows = [], isLoading, error, refetch, isFetching } = useAssignmentList(null, showEnded);

  const q = search.trim().toLowerCase();
  const filtered = q
    ? rows.filter((r) => r.client_name.toLowerCase().includes(q) || r.coordinator_name.toLowerCase().includes(q))
    : rows;
  const current = rows.filter((r) => r.status === "current").length;
  const upcoming = rows.filter((r) => r.status === "upcoming").length;

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="text-base">Coordinator assignments</CardTitle>
            <CardDescription>
              {isLoading || error ? "Who coordinates each participant." : `${current} current · ${upcoming} upcoming`}
            </CardDescription>
          </div>
          <Button onClick={() => setBulkOpen(true)}><Plus className="mr-1 h-4 w-4" />Assign participants</Button>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <Input className="max-w-sm" placeholder="Filter by participant or coordinator…" value={search} onChange={(e) => setSearch(e.target.value)} />
            <div className="flex items-center gap-2">
              <Switch id="board-show-ended" checked={showEnded} onCheckedChange={setShowEnded} />
              <Label htmlFor="board-show-ended" className="text-sm">Show past assignments</Label>
            </div>
          </div>
          {error ? (
            <QueryError what="coordinator assignments" error={error} onRetry={() => void refetch()} retrying={isFetching} />
          ) : isLoading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>
          ) : filtered.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {rows.length === 0 ? "No participant has a coordinator yet. Use “Assign participants” to add one." : "No assignment matches that filter."}
            </p>
          ) : (
            <CoordinatorAssignmentsTable rows={filtered} showClient />
          )}
        </CardContent>
      </Card>

      <CoordinatorPeople />

      {bulkOpen && <BulkAssignDialog onClose={() => setBulkOpen(false)} />}
    </div>
  );
}

function CoordinatorPeople() {
  const { data: people = [], isLoading, error, refetch, isFetching } = useCoordinatorCandidates();
  const setDesignation = useSetDesignation();
  const [pendingUser, setPendingUser] = useState<string | null>(null);

  const toggle = (userId: string, name: string, designated: boolean) => {
    setPendingUser(userId);
    setDesignation.mutate({ userId, designated }, {
      onSuccess: () => toast.success(designated ? `${name} can now coordinate participants` : `${name} is no longer a coordinator`),
      onError: (e) => toast.error(coordinationErrorMessage(e, { entity: "coordinator", verb: "update" })),
      onSettled: () => setPendingUser(null),
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">People who can coordinate</CardTitle>
        <CardDescription>
          Managers and company admins can always coordinate. Employees coordinate only once you mark them here — a
          coordinator can amend a participant's care plan and medication chart, which support workers otherwise can't.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error ? (
          <QueryError what="staff" error={error} onRetry={() => void refetch()} retrying={isFetching} />
        ) : isLoading ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
        ) : people.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No staff accounts in this organisation yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Participants</TableHead>
                <TableHead className="text-right">Coordinator</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {people.map((p) => (
                <TableRow key={p.user_id}>
                  <TableCell>
                    <div className="font-medium">{p.full_name}</div>
                    {p.email && <div className="text-xs text-muted-foreground">{p.email}</div>}
                  </TableCell>
                  <TableCell className="text-sm">{p.role_label}</TableCell>
                  <TableCell className="text-sm tabular-nums">{p.open_assignments}</TableCell>
                  <TableCell className="text-right">
                    {p.needs_designation ? (
                      <div className="flex items-center justify-end gap-2">
                        <Label htmlFor={`designate-${p.user_id}`} className="text-xs text-muted-foreground">
                          {p.is_designated ? "Marked" : "Not marked"}
                        </Label>
                        <Switch
                          id={`designate-${p.user_id}`}
                          checked={p.is_designated}
                          disabled={pendingUser === p.user_id}
                          onCheckedChange={(v) => toggle(p.user_id, p.full_name, v)}
                          aria-label={`${p.full_name} can coordinate`}
                        />
                      </div>
                    ) : (
                      <Badge variant="outline">Always</Badge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function BulkAssignDialog({ onClose }: { onClose: () => void }) {
  const { tenantId } = useAuth();
  const bulk = useAssignCoordinatorBulk();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [formKey, setFormKey] = useState(0);
  const { data: clients = [], isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["coordination-bulk-clients", tenantId],
    enabled: !!tenantId,
    meta: { errorInline: true },
    queryFn: async (): Promise<Array<{ id: string; name: string; segment: string | null }>> => {
      const { data, error: e } = await dbUntyped.from("clients").select("id, name, segment")
        .eq("tenant_id", tenantId!).is("deleted_at", null).eq("status", "active").order("name");
      if (e) throw e;
      return data ?? [];
    },
  });
  const nameOf = useMemo(() => {
    const m = new Map(clients.map((c) => [c.id, c.name]));
    return (id: string) => m.get(id) ?? "Unknown participant";
  }, [clients]);
  const f = filter.trim().toLowerCase();
  const shown = f ? clients.filter((c) => c.name.toLowerCase().includes(f)) : clients;
  const allShownSelected = shown.length > 0 && shown.every((c) => selected.has(c.id));

  const toggleAll = () => setSelected((s) => {
    const n = new Set(s);
    if (allShownSelected) shown.forEach((c) => n.delete(c.id)); else shown.forEach((c) => n.add(c.id));
    return n;
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Assign participants to a coordinator</DialogTitle>
          <DialogDescription>Pick the participants, then the coordinator and period.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Input placeholder="Filter participants…" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <Button variant="outline" size="sm" onClick={toggleAll} disabled={shown.length === 0}>
              {allShownSelected ? "Clear" : "Select all"}
            </Button>
          </div>
          {error ? (
            <QueryError compact what="participants" error={error} onRetry={() => void refetch()} retrying={isFetching} />
          ) : isLoading ? (
            <p className="py-4 text-center text-sm text-muted-foreground">Loading…</p>
          ) : clients.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">No active participants.</p>
          ) : (
            <div className="max-h-56 overflow-y-auto rounded-md border">
              {shown.map((c) => (
                <label key={c.id} className="flex cursor-pointer items-center gap-2 border-b px-3 py-2 text-sm last:border-b-0 hover:bg-muted/50">
                  <Checkbox
                    checked={selected.has(c.id)}
                    onCheckedChange={(v) => setSelected((s) => { const n = new Set(s); if (v === true) n.add(c.id); else n.delete(c.id); return n; })}
                  />
                  <span className="flex-1">{c.name}</span>
                  <span className="text-xs text-muted-foreground">{c.segment === "aged_care" ? "Aged care" : "NDIS"}</span>
                </label>
              ))}
            </div>
          )}
          <p className="text-xs text-muted-foreground">{selected.size} selected</p>
        </div>
        <AssignCoordinatorForm
          key={formKey}
          submitLabel={`Assign ${selected.size || ""} participant${selected.size === 1 ? "" : "s"}`.replace("  ", " ")}
          pending={bulk.isPending}
          onSubmit={(v) => {
            if (selected.size === 0) { toast.error("Select at least one participant."); return; }
            bulk.mutate(
              { clientIds: [...selected], userId: v.userId, startDate: v.startDate, endDate: v.endDate || null, notes: v.notes.trim() || null },
              {
                onSuccess: (res) => {
                  const s = bulkResultSummary(res, nameOf);
                  if (s.assigned > 0) toast.success(s.message); else toast.warning(s.message);
                  if (s.skipped === 0) onClose(); else { setSelected(new Set()); setFormKey((k) => k + 1); }
                },
                onError: (e) => toast.error(coordinationErrorMessage(e, { verb: "assign" })),
              },
            );
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
