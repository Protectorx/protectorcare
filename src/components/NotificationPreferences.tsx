import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { dbUntyped } from "@/integrations/supabase/db";

const EVENT_TYPES = [
  { key: "invoice_overdue", label: "Invoice Overdue", description: "When an invoice passes its due date" },
  { key: "task_assigned", label: "Task Assigned", description: "When a task is assigned to you" },
  { key: "approval_request", label: "Approval Request", description: "When an approval is requested" },
  { key: "deal_won", label: "Deal Won", description: "When a deal is marked as won" },
  { key: "leave_request", label: "Leave Request", description: "When a leave request needs review" },
  { key: "low_stock", label: "Low Stock Alert", description: "When product stock falls below threshold" },
  { key: "new_message", label: "New Message", description: "When you receive a new message" },
];

const CHANNELS = ["in_app", "email"] as const;

type Pref = { id: string; event_type: string; channel: string; is_enabled: boolean };

export function NotificationPreferences() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const { data: prefs = [], isLoading } = useQuery({
    queryKey: ["notification_preferences", user?.id],
    queryFn: async () => {
      if (!user) return [];
      const { data, error } = await dbUntyped
        .from("notification_preferences")
        .select("*")
        .eq("user_id", user.id);
      if (error) throw error;
      return (data || []) as Pref[];
    },
    enabled: !!user,
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ event_type, channel, enabled }: { event_type: string; channel: string; enabled: boolean }) => {
      if (!user) return;
      const existing = prefs.find((p) => p.event_type === event_type && p.channel === channel);
      if (existing) {
        const { error } = await dbUntyped
          .from("notification_preferences")
          .update({ is_enabled: enabled })
          .eq("id", existing.id);
        if (error) throw error;
      } else {
        const { error } = await dbUntyped
          .from("notification_preferences")
          .insert({ user_id: user.id, event_type, channel, is_enabled: enabled });
        if (error) throw error;
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notification_preferences"] });
    },
    onError: () => toast.error("Failed to update preference"),
  });

  const isEnabled = (event_type: string, channel: string) => {
    const pref = prefs.find((p) => p.event_type === event_type && p.channel === channel);
    return pref ? pref.is_enabled : true; // default enabled
  };

  if (isLoading) {
    return (
      <Card>
        <CardContent className="py-8 flex justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Notification Preferences</CardTitle>
        <CardDescription>Choose which notifications you want to receive and how</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="space-y-1">
          {/* Header */}
          <div className="grid grid-cols-[1fr_80px_80px] gap-2 pb-2 border-b text-xs font-medium text-muted-foreground">
            <div>Event</div>
            {CHANNELS.map((ch) => (
              <div key={ch} className="text-center capitalize">{ch.replace("_", " ")}</div>
            ))}
          </div>
          {/* Rows */}
          {EVENT_TYPES.map((evt) => (
            <div key={evt.key} className="grid grid-cols-[1fr_80px_80px] gap-2 py-3 border-b last:border-0 items-center">
              <div>
                <p className="text-sm font-medium">{evt.label}</p>
                <p className="text-xs text-muted-foreground">{evt.description}</p>
              </div>
              {CHANNELS.map((ch) => (
                <div key={ch} className="flex justify-center">
                  <Switch
                    checked={isEnabled(evt.key, ch)}
                    onCheckedChange={(checked) =>
                      toggleMutation.mutate({ event_type: evt.key, channel: ch, enabled: checked })
                    }
                  />
                </div>
              ))}
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
