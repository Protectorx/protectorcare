import { useState, useEffect, useCallback, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import { Plus, CheckCircle2, RotateCcw, AlertTriangle } from "lucide-react";
import { logAuditAction } from "@/lib/audit-log";
import { formatDateTime, humanise } from "@/lib/display-format";
import { enqueueWrite, retryFailedItem } from "@/lib/offline/sync-queue";
import { ownQueuedWrites, readOwnCache } from "@/lib/offline/own-data";
import { processSyncQueue } from "@/lib/offline/sync-engine";
import { SyncStatusBadge } from "@/components/OfflineIndicator";
import { ConflictResolver } from "@/components/ConflictResolver";
import type { SyncQueueItem } from "@/lib/offline/db";
import type { Tables } from "@/integrations/supabase/types";

type ClientOption = { id: string; name: string };
type NoteRow = Tables<"client_notes">;
/** A note as the list shows it: a server row, or one of this user's queued (not yet sent) notes. */
type ListedNote = Partial<NoteRow> & { _queued?: boolean; _queueItem?: SyncQueueItem };

export default function NotesTab() {
  const { tenantId, user } = useAuth();
  const uid = user?.id ?? null;
  const qc = useQueryClient();
  const [clientId, setClientId] = useState("");
  const [content, setContent] = useState("");
  const [isTask, setIsTask] = useState(false);
  const [noteType, setNoteType] = useState("general");
  const [queuedItems, setQueuedItems] = useState<SyncQueueItem[]>([]);
  const [conflictItem, setConflictItem] = useState<SyncQueueItem | null>(null);

  // Load queued note items. Exposed as a callback so a just-written note can be shown immediately
  // instead of waiting for the 5s poll (QA 2026-09-24: the list didn't move after "Add").
  // Only this user's own (task #12 H2): on a shared device the queue also holds other logins' unsent notes,
  // which are never shown here. Reloaded when the user changes; a load that finishes after a switch is dropped.
  const uidRef = useRef(uid);
  uidRef.current = uid;
  const loadQueue = useCallback(async () => {
    const items = await ownQueuedWrites(uid, "client_notes");
    if (uidRef.current === uid) setQueuedItems(items);
  }, [uid]);

  useEffect(() => {
    setQueuedItems([]);
    loadQueue();
    const interval = setInterval(loadQueue, 5000);
    return () => clearInterval(interval);
  }, [loadQueue]);

  const getQueueStatus = (noteId: string): SyncQueueItem | undefined => {
    return queuedItems.find(q => q.payload?.id === noteId);
  };

  const { data: clients = [] } = useQuery({
    queryKey: ["clients", tenantId, uid],
    queryFn: async (): Promise<ClientOption[]> => {
      if (!navigator.onLine) return readOwnCache("clients", uid);
      const { data, error } = await supabase.from("clients").select("id, name").order("name");
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId,
  });

  const { data: notes = [] } = useQuery({
    queryKey: ["client_notes", tenantId, clientId],
    queryFn: async () => {
      let q = supabase.from("client_notes").select("*").order("created_at", { ascending: false }).limit(50);
      if (clientId) q = q.eq("client_id", clientId);
      const { data, error } = await q;
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId && navigator.onLine,
  });

  // Merge queued notes (not yet synced) with server notes
  const queuedNotes: ListedNote[] = queuedItems
    .filter(q => q.action === "insert" && q.payload?.client_id === clientId)
    .map(q => ({
      ...(q.payload as Partial<NoteRow>),
      _queued: true,
      _queueItem: q,
      created_at: q.created_at,
    }));

  const allNotes: ListedNote[] = [
    ...queuedNotes.filter((qn) => !notes.some((n) => n.id === qn.id)),
    ...notes,
  ].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  const create = useMutation({
    mutationFn: async () => {
      if (!clientId || !content.trim()) throw new Error("Select a client and enter content");
      const tempId = crypto.randomUUID();
      const payload = { id: tempId, tenant_id: tenantId!, client_id: clientId, author_id: user?.id, content: content.trim(), is_task: isTask, note_type: noteType };
      await enqueueWrite({ table: "client_notes", action: "insert", payload, tempId, userId: user?.id, tenantId: tenantId! });
      // Await the flush instead of firing it into a timer: the cache invalidation below then
      // refetches AFTER the row exists on the server, so the new note is in the first response.
      if (navigator.onLine) {
        try { await processSyncQueue(); } catch { /* the note stays queued and retries */ }
      }
    },
    onSuccess: async () => {
      // Two sources feed the list: the offline queue (unsynced) and the server query. Refresh both
      // — refreshing only the query left a just-added note invisible until the 5s poll caught up.
      await loadQueue();
      qc.invalidateQueries({ queryKey: ["client_notes"] });
      logAuditAction(tenantId, user?.id, "created", "client_note", undefined, null, { client_id: clientId });
      toast.success(navigator.onLine ? "Note added" : "Note queued — will sync when connected");
      setContent("");
      setIsTask(false);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const completeTask = useMutation({
    mutationFn: async (noteId: string) => {
      const tempId = crypto.randomUUID();
      await enqueueWrite({ table: "client_notes", action: "update", payload: { id: noteId, task_completed: true, task_completed_at: new Date().toISOString() }, tempId, userId: user?.id, tenantId: tenantId! });
      if (navigator.onLine) {
        try { await processSyncQueue(); } catch { /* stays queued and retries */ }
      }
    },
    onSuccess: async () => {
      await loadQueue();
      qc.invalidateQueries({ queryKey: ["client_notes"] });
      toast.success("Task completed");
    },
  });

  const handleRetry = async (tempId: string) => {
    await retryFailedItem(tempId);
    processSyncQueue();
  };

  const clientName = (id: string) => clients.find((c) => c.id === id)?.name || "Unknown";

  const getNoteStatusColor = (n: ListedNote) => {
    if (n._queued) {
      const status = n._queueItem?.status;
      if (status === "conflict") return "border-destructive/40";
      if (status === "failed") return "border-destructive/30";
      return "border-warning/15";
    }
    return "";
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader><CardTitle className="text-base">Add Note / Task</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <Select value={clientId} onValueChange={setClientId}>
            <SelectTrigger><SelectValue placeholder="Select client" /></SelectTrigger>
            <SelectContent>
              {clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={noteType} onValueChange={setNoteType}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="general">General</SelectItem>
              <SelectItem value="visit">Visit Note</SelectItem>
              <SelectItem value="followup">Follow-up</SelectItem>
            </SelectContent>
          </Select>
          <Textarea placeholder="Write your note or task…" value={content} onChange={e => setContent(e.target.value)} rows={3} />
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={isTask} onCheckedChange={(v) => setIsTask(!!v)} />
              Mark as task
            </label>
            <Button onClick={() => create.mutate()} disabled={!clientId || !content.trim() || create.isPending}>
              <Plus className="h-4 w-4 mr-1" />{create.isPending ? "Adding…" : "Add"}
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="space-y-2">
        {allNotes.length === 0 ? (
          <p className="text-center py-8 text-muted-foreground">No notes yet</p>
        ) : allNotes.map((n) => {
          const qItem = n._queueItem || getQueueStatus(n.id);
          return (
            <Card key={n.id} className={getNoteStatusColor(n)}>
              <CardContent className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-1 flex-wrap">
                      <span className="text-xs font-medium text-muted-foreground">{clientName(n.client_id)}</span>
                      <Badge variant="outline" className="text-[10px]">{humanise(n.note_type)}</Badge>
                      {n.is_task && (
                        <Badge variant={n.task_completed ? "default" : "secondary"} className="text-[10px]">
                          {n.task_completed ? "Done" : "Task"}
                        </Badge>
                      )}
                      {qItem && (
                        <SyncStatusBadge status={
                          qItem.status === "conflict" ? "conflict"
                          : qItem.status === "failed" ? "failed"
                          : qItem.status === "manual_intervention" ? "manual"
                          : qItem.status === "syncing" ? "syncing"
                          : "queued"
                        } />
                      )}
                    </div>
                    <p className="text-sm">{n.content}</p>
                    <p className="text-xs text-muted-foreground mt-1">{formatDateTime(n.created_at)}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    {n.is_task && !n.task_completed && (
                      <Button variant="ghost" size="icon" onClick={() => completeTask.mutate(n.id)}>
                        <CheckCircle2 className="h-4 w-4 text-primary" />
                      </Button>
                    )}
                    {qItem?.status === "failed" && (
                      <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => handleRetry(qItem.temp_id)}>
                        <RotateCcw className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    {qItem?.status === "conflict" && (
                      <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setConflictItem(qItem)}>
                        <AlertTriangle className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <ConflictResolver
        item={conflictItem}
        open={!!conflictItem}
        onOpenChange={(open) => !open && setConflictItem(null)}
        onResolved={() => {
          qc.invalidateQueries({ queryKey: ["client_notes"] });
        }}
      />
    </div>
  );
}
