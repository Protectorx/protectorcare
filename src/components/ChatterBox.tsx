import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { MessageSquare, Send, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { format } from "date-fns";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

interface ChatterBoxProps {
  entityType: string;
  entityId: string;
}

export function ChatterBox({ entityType, entityId }: ChatterBoxProps) {
  const [body, setBody] = useState("");
  const { tenant, user, profile } = useAuth();
  const queryClient = useQueryClient();
  const queryKey = ["record_messages", entityType, entityId];

  const { data: messages = [], isLoading } = useQuery({
    queryKey,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("record_messages")
        .select("*")
        .eq("entity_type", entityType)
        .eq("entity_id", entityId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenant,
  });

  // Realtime subscription
  useEffect(() => {
    if (!tenant) return;
    const channel = supabase
      .channel(`messages-${entityType}-${entityId}`)
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "record_messages",
        filter: `entity_id=eq.${entityId}`,
      }, () => {
        queryClient.invalidateQueries({ queryKey });
      })
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [tenant, entityType, entityId]);

  const sendMutation = useMutation({
    mutationFn: async () => {
      if (!tenant || !user || !body.trim()) throw new Error("Missing data");
      await insertMutation("record_messages", {
        tenant_id: tenant.id,
        entity_type: entityType,
        entity_id: entityId,
        body: body.trim(),
        author_id: user.id,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey });
      setBody("");
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="space-y-3">
      <h4 className="text-sm font-semibold flex items-center gap-2">
        <MessageSquare className="h-4 w-4" /> Messages
      </h4>

      {isLoading ? (
        <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
      ) : messages.length === 0 ? (
        <p className="text-xs text-muted-foreground py-2">No messages yet. Start the conversation.</p>
      ) : (
        <div className="space-y-2 max-h-48 overflow-y-auto">
          {messages.map((m: any) => (
            <div key={m.id} className="p-2 rounded-md bg-muted/50 border text-sm">
              <div className="flex items-center justify-between mb-1">
                <span className="font-medium text-xs">
                  {m.author_id === user?.id ? (profile?.full_name || "You") : "Team member"}
                </span>
                <span className="text-xs text-muted-foreground">{format(new Date(m.created_at), "MMM d, HH:mm")}</span>
              </div>
              <p className="text-sm whitespace-pre-wrap">{m.body}</p>
            </div>
          ))}
        </div>
      )}

      <div className="flex gap-2">
        <Textarea
          placeholder="Write a message..."
          value={body}
          onChange={(e) => setBody(e.target.value)}
          className="text-sm min-h-[60px]"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && body.trim()) {
              e.preventDefault();
              sendMutation.mutate();
            }
          }}
        />
        <Button size="sm" variant="outline" className="shrink-0 self-end" onClick={() => sendMutation.mutate()} disabled={!body.trim() || sendMutation.isPending}>
          <Send className="h-3 w-3" />
        </Button>
      </div>
    </div>
  );
}
