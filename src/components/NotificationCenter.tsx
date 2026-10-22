import { useState, useEffect, useCallback } from "react";
import { toast } from "sonner";
import { Bell, Check, CheckCheck, Trash2, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Popover, PopoverContent, PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useNavigate } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { sanitizeInternalLink } from "@/lib/url-sanitizer";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

interface Notification {
  id: string;
  title: string;
  message: string | null;
  type: string;
  is_read: boolean;
  link: string | null;
  created_at: string;
}

const typeColors: Record<string, string> = {
  info: "bg-info/10 text-info",
  success: "bg-success/10 text-success",
  warning: "bg-warning/10 text-warning-emphasis",
  error: "bg-destructive/10 text-destructive",
};

export function NotificationCenter() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [open, setOpen] = useState(false);
  // A failed read is shown as a failure, never as "No notifications yet".
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  const fetchNotifications = useCallback(async () => {
    if (!user) return;
    const { data, error } = await supabase
      .from("notifications")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) {
      // Keep whatever we already have, and say the refresh failed.
      console.error("Failed to load notifications:", error);
      setLoadError(error.message);
      return;
    }
    setLoadError(null);
    setLoaded(true);
    if (data) setNotifications(data as Notification[]);
  }, [user]);

  useEffect(() => {
    if (!user) return;

    void fetchNotifications();

    // Realtime subscription
    const channel = supabase
      .channel("user-notifications")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "notifications",
          filter: `user_id=eq.${user.id}`,
        },
        (payload) => {
          setNotifications((prev) => [payload.new as Notification, ...prev]);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [user, fetchNotifications]);

  // Re-read when the panel opens, so a failed first load can recover.
  useEffect(() => { if (open) void fetchNotifications(); }, [open, fetchNotifications]);

  const markAsRead = async (id: string) => {
    // Called fire-and-forget from handleClick; swallow failures so a read-marker
    // error never becomes an unhandled rejection. Only update UI on success.
    try {
      await updateMutation("notifications", id, { is_read: true });
    } catch (err) {
      console.warn("markAsRead failed:", err);
      return;
    }
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, is_read: true } : n))
    );
  };

  const markAllRead = async () => {
    const unreadIds = notifications.filter((n) => !n.is_read).map((n) => n.id);
    if (unreadIds.length === 0) return;
    // Single bulk UPDATE rather than N parallel mutations. The previous
    // Promise.all fan-out reported success even on partial failure and
    // hit the DB connection pool hard for power users with hundreds of
    // unread notifications.
    const { error } = await (supabase as any)
      .from("notifications")
      .update({ is_read: true })
      .in("id", unreadIds);
    if (error) {
      console.error("markAllRead failed:", error);
      toast.error("Couldn't mark your notifications as read. Please try again.");
      return;
    }
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
  };

  const clearAll = async () => {
    const ids = notifications.map((n) => n.id);
    if (ids.length === 0) return;
    // "Clear all" removes the user's notifications. The notifications table
    // has no soft-delete column, so delete the rows (RLS scopes to this user).
    // One bulk round trip instead of N.
    const { error } = await (supabase as any)
      .from("notifications")
      .delete()
      .in("id", ids);
    if (error) {
      console.error("clearAll failed:", error);
      toast.error("Couldn't clear your notifications. Please try again.");
      return;
    }
    setNotifications([]);
  };

  const handleClick = (n: Notification) => {
    if (!n.is_read) markAsRead(n.id);
    if (n.link) {
      const safeLink = sanitizeInternalLink(n.link);
      if (safeLink) {
        navigate(safeLink);
        setOpen(false);
      }
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative shrink-0" aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"} title="Notifications">
          <Bell className="h-4 w-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 h-4 w-4 rounded-full bg-primary text-[10px] font-bold text-primary-foreground flex items-center justify-center">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-96 max-w-[calc(100vw-1rem)] p-0" align="end">
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h4 className="text-sm font-semibold">Notifications</h4>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={markAllRead}>
              <CheckCheck className="h-3 w-3 mr-1" /> Read all
            </Button>
            <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground" onClick={clearAll}>
              <Trash2 className="h-3 w-3 mr-1" /> Clear
            </Button>
          </div>
        </div>
        <ScrollArea className="max-h-[400px]">
          {loadError && (
            <div role="alert" className="border-b px-4 py-3 text-xs text-destructive">
              Couldn't load notifications{notifications.length > 0 ? " — showing what was loaded earlier" : ""}.{" "}
              <button type="button" className="underline" onClick={() => void fetchNotifications()}>Try again</button>
            </div>
          )}
          {notifications.length === 0 ? (
            loadError ? null : (
              <div className="py-12 text-center text-sm text-muted-foreground">
                {loaded ? "No notifications yet" : "Loading…"}
              </div>
            )
          ) : (
            <div className="divide-y">
              {notifications.map((n) => (
                <div
                  key={n.id}
                  onClick={() => handleClick(n)}
                  className={`flex items-start gap-3 px-4 py-3 cursor-pointer hover:bg-muted/50 transition-colors ${!n.is_read ? "bg-primary/5" : ""}`}
                >
                  <div className={`mt-0.5 h-2 w-2 rounded-full shrink-0 ${!n.is_read ? "bg-primary" : "bg-transparent"}`} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <p className={`text-sm truncate ${!n.is_read ? "font-medium" : ""}`}>{n.title}</p>
                      <Badge variant="outline" className={`text-[9px] h-4 shrink-0 ${typeColors[n.type] || typeColors.info}`}>
                        {n.type}
                      </Badge>
                    </div>
                    {n.message && (
                      <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{n.message}</p>
                    )}
                    <p className="text-[10px] text-muted-foreground mt-1">
                      {formatDistanceToNow(new Date(n.created_at), { addSuffix: true })}
                    </p>
                  </div>
                  {n.link && <ExternalLink className="h-3 w-3 text-muted-foreground shrink-0 mt-1" />}
                </div>
              ))}
            </div>
          )}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}
