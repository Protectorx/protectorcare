import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { CalendarDays, CheckCircle2, Circle, Plus, Clock, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { format } from "date-fns";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

interface ActivityTimelineProps {
  entityType: string;
  entityId: string;
}

export function ActivityTimeline({ entityType, entityId }: ActivityTimelineProps) {
  const [newSummary, setNewSummary] = useState("");
  const [newDueDate, setNewDueDate] = useState("");
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const queryKey = ["activities", entityType, entityId];

  const { data: activities = [], isLoading } = useQuery({
    queryKey,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("activities")
        .select("*")
        .eq("entity_type", entityType)
        .eq("entity_id", entityId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenant,
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!tenant || !user || !newSummary.trim()) throw new Error("Missing data");
      await insertMutation("activities", {
        tenant_id: tenant.id,
        entity_type: entityType,
        entity_id: entityId,
        summary: newSummary.trim(),
        due_date: newDueDate || null,
        created_by: user.id,
        assigned_to: user.id,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey });
      setNewSummary("");
      setNewDueDate("");
      toast.success("Activity added");
    },
    onError: (e) => toast.error(e.message),
  });

  const toggleDone = useMutation({
    mutationFn: async ({ id, done }: { id: string; done: boolean }) => {
      const { error } = await supabase
        .from("activities")
        .update({ done } as any)
        .eq("id", id);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  });

  if (isLoading) return <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>;

  return (
    <div className="space-y-3">
      <h4 className="text-sm font-semibold flex items-center gap-2">
        <CalendarDays className="h-4 w-4" /> Activities
      </h4>

      <div className="flex items-center gap-2">
        <Input
          placeholder="Schedule an activity..."
          value={newSummary}
          onChange={(e) => setNewSummary(e.target.value)}
          className="text-sm"
          onKeyDown={(e) => e.key === "Enter" && newSummary.trim() && createMutation.mutate()}
        />
        <Input
          type="date"
          value={newDueDate}
          onChange={(e) => setNewDueDate(e.target.value)}
          className="text-sm w-36"
        />
        <Button size="sm" variant="outline" onClick={() => createMutation.mutate()} disabled={!newSummary.trim() || createMutation.isPending}>
          <Plus className="h-3 w-3" />
        </Button>
      </div>

      {activities.length === 0 ? (
        <p className="text-xs text-muted-foreground py-2">No activities scheduled.</p>
      ) : (
        <div className="space-y-2 max-h-64 overflow-y-auto">
          {activities.map((a: any) => (
            <div key={a.id} className={`flex items-start gap-2 p-2 rounded-md border text-sm ${a.done ? "opacity-60 bg-muted/30" : "bg-card"}`}>
              <Checkbox
                checked={a.done}
                onCheckedChange={(checked) => toggleDone.mutate({ id: a.id, done: !!checked })}
                className="mt-0.5"
              />
              <div className="flex-1 min-w-0">
                <p className={`${a.done ? "line-through" : ""}`}>{a.summary}</p>
                <div className="flex items-center gap-2 mt-1">
                  {a.due_date && (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <Clock className="h-3 w-3" />
                      {format(new Date(a.due_date), "MMM d, yyyy")}
                    </span>
                  )}
                  <Badge variant="outline" className="text-xs">{a.activity_type}</Badge>
                </div>
              </div>
              {a.done ? <CheckCircle2 className="h-4 w-4 text-success shrink-0" /> : <Circle className="h-4 w-4 text-muted-foreground shrink-0" />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
