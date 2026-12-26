import { useState, useEffect, useCallback } from "react";
import { toast } from "sonner";
import { Bell, CheckCheck, Trash2, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useNavigate } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { sanitizeInternalLink } from "@/lib/url-sanitizer";
import { updateMutation } from "@/lib/migrate-mutation";
import { useBoundedPolling, type PollSignal } from "@/lib/bounded-poll";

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
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const unreadCount = notifications.filter((n) => !n.is_read).length;

  const fetchNotifications = useCallback(async (signal?: PollSignal) => {
    if (!user) return;
    const { data, error } = await supabase
      .from("notifications")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(50);
    // A request already in flight may finish after unmount, hiding or offline
    // transition. Discard it rather than writing stale state into a new cycle.
    if (signal?.cancelled) return;
    if (error) {
      console.error("Failed to load notifications:", error);
      setLoadError(error.message);
      throw new Error(error.message);
    }
    setLoadError(null);
    setLoaded(true);
    if (data) setNotifications(data as Notification[]);
  }, [user]);

  // One bounded read at a time replaces the Realtime insert channel. Re-reading
  // the 50-row window also reconciles deletes/read state, which insert-only
  // events could not do. Hidden/offline tabs do not poll.
  useBoundedPolling((signal) => fetchNotifications(signal), {
    enabled: !!user, intervalMs: 30_000, maxBackoffMs: 120_000,
  });

  // Re-read when the panel opens, so a failed first load can recover.
  useEffect(() => { if (open) void fetchNotifications().catch(() => undefined); }, [open, fetchNotifications]);

  const markAsRead = async (id: string) => {
    try {
      await updateMutation("notifications", id, { is_read: true });
    } catch (err) {
      console.warn("markAsRead failed:", err);
      return;
    }
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)));
  };

  const markAllRead = async () => {
    const unreadIds = notifications.filter((n) => !n.is_read).map((n) => n.id);
    if (unreadIds.length === 0) return;
    const { error } = await (supabase as any).from("notifications").update({ is_read: true }).in("id", unreadIds);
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
    const { error } = await (supabase as any).from("notifications").delete().in("id", ids);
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
          {unreadCount > 0 && <span className="absolute -top-0.5 -right-0.5 h-4 w-4 rounded-full bg-primary text-[10px] font-bold text-primary-foreground flex items-center justify-center">{unreadCount > 9 ? "9+" : unreadCount}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-96 max-w-[calc(100vw-1rem)] p-0" align="end">
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h4 className="text-sm font-semibold">Notifications</h4>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={markAllRead}><CheckCheck className="h-3 w-3 mr-1" /> Read all</Button>
            <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground" onClick={clearAll}><Trash2 className="h-3 w-3 mr-1" /> Clear</Button>
          </div>
        </div>
        <ScrollArea className="max-h-[400px]">
          {loadError && <div role="alert" className="border-b px-4 py-3 text-xs text-destructive">Couldn't load notifications{notifications.length > 0 ? " — showing what was loaded earlier" : ""}. <button type="button" className="underline" onClick={() => void fetchNotifications().catch(() => undefined)}>Try again</button></div>}
          {notifications.length === 0 ? (
            loadError ? null : <div className="py-12 text-center text-sm text-muted-foreground">{loaded ? "No notifications yet" : "Loading…"}</div>
          ) : (
            <div className="divide-y">
              {notifications.map((n) => (
                <div key={n.id} onClick={() => handleClick(n)} className={`flex items-start gap-3 px-4 py-3 cursor-pointer hover:bg-muted/50 transition-colors ${!n.is_read ? "bg-primary/5" : ""}`}>
                  <div className={`mt-0.5 h-2 w-2 rounded-full shrink-0 ${!n.is_read ? "bg-primary" : "bg-transparent"}`} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <p className={`text-sm truncate ${!n.is_read ? "font-medium" : ""}`}>{n.title}</p>
                      <Badge variant="outline" className={`text-[9px] h-4 shrink-0 ${typeColors[n.type] || typeColors.info}`}>{n.type}</Badge>
                    </div>
                    {n.message && <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{n.message}</p>}
                    <p className="text-[10px] text-muted-foreground mt-1">{formatDistanceToNow(new Date(n.created_at), { addSuffix: true })}</p>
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
