import { useState, useRef, useEffect } from "react";
import { useSecureMessaging, useMessageThreads } from "@/hooks/use-secure-messaging";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MessageSquare, Send, Plus, Users, Lock } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";

export default function MessagingCenter({ portalMode = false }: { portalMode?: boolean }) {
  const { user, tenant } = useAuth();
  const { threads, isLoading: threadsLoading, createThread } = useMessageThreads();
  const [selectedThread, setSelectedThread] = useState<string | null>(null);
  const [showNewThread, setShowNewThread] = useState(false);

  return (
    <div className={`flex ${portalMode ? "h-[70vh]" : "h-[calc(100vh-12rem)]"} border rounded-lg overflow-hidden`}>
      {/* Thread list */}
      <div className="w-80 border-r flex flex-col bg-muted/30">
        <div className="p-3 border-b flex items-center justify-between">
          <h3 className="font-semibold text-sm flex items-center gap-2">
            <Lock className="h-3.5 w-3.5" /> Secure Messages
          </h3>
          <Button size="sm" variant="ghost" onClick={() => setShowNewThread(true)}>
            <Plus className="h-4 w-4" />
          </Button>
        </div>
        <ScrollArea className="flex-1">
          {threads.map((t: any) => (
            <button
              key={t.id}
              onClick={() => setSelectedThread(t.id)}
              className={`w-full text-left p-3 border-b hover:bg-muted/50 transition-colors ${
                selectedThread === t.id ? "bg-muted" : ""
              }`}
            >
              <div className="flex items-center gap-2">
                {t.thread_type === "group" ? (
                  <Users className="h-4 w-4 text-muted-foreground" />
                ) : (
                  <MessageSquare className="h-4 w-4 text-muted-foreground" />
                )}
                <span className="text-sm font-medium truncate">{t.title || "Direct Message"}</span>
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                {format(new Date(t.updated_at), "MMM d, HH:mm")}
              </p>
            </button>
          ))}
          {!threadsLoading && threads.length === 0 && (
            <div className="p-4 text-center text-sm text-muted-foreground">
              No conversations yet
            </div>
          )}
        </ScrollArea>
      </div>

      {/* Message area */}
      <div className="flex-1 flex flex-col">
        {selectedThread ? (
          <MessageArea threadId={selectedThread} />
        ) : (
          <div className="flex-1 flex items-center justify-center text-muted-foreground">
            <div className="text-center">
              <MessageSquare className="h-12 w-12 mx-auto mb-3 opacity-30" />
              <p className="text-sm">Select a conversation or start a new one</p>
            </div>
          </div>
        )}
      </div>

      {/* New thread dialog */}
      <NewThreadDialog
        open={showNewThread}
        onClose={() => setShowNewThread(false)}
        onCreated={(id) => { setSelectedThread(id); setShowNewThread(false); }}
      />
    </div>
  );
}

function MessageArea({ threadId }: { threadId: string }) {
  const { messages, isLoading, sendMessage, markRead } = useSecureMessaging(threadId);
  const { user } = useAuth();
  const [input, setInput] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    markRead();
  }, [threadId, messages.length]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const handleSend = () => {
    if (!input.trim()) return;
    sendMessage.mutate(input.trim());
    setInput("");
  };

  return (
    <>
      {/* Header
          This used to claim "End-to-end encrypted". It is not: use-secure-messaging.ts obfuscates
          the body with a XOR against a constant key that ships in the client bundle
          (ENCRYPTION_KEY), and the server holds everything needed to read it. End-to-end means the
          provider cannot read the message; we can. Claiming otherwise to participants and families
          discussing care is a privacy representation we cannot stand behind, so the label now states
          what is actually true — TLS on the wire, encrypted volumes at rest. */}
      <div className="p-3 border-b flex items-center justify-between bg-muted/20">
        <div
          className="flex items-center gap-2"
          title="Messages travel over TLS and are stored on encrypted disks. They are not end-to-end encrypted: authorised staff of your organisation, and ProtectorCare as the platform operator, can read them."
        >
          <Lock className="h-3.5 w-3.5 text-success" />
          <span className="text-sm text-muted-foreground">Encrypted in transit and at rest</span>
        </div>
      </div>

      {/* Messages */}
      <ScrollArea className="flex-1 p-4" ref={scrollRef}>
        <div className="space-y-3">
          {messages.map((msg) => {
            const isOwn = msg.senderId === user?.id;
            return (
              <div key={msg.id} className={`flex ${isOwn ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[70%] rounded-lg px-3 py-2 ${
                  isOwn
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted"
                }`}>
                  <p className="text-sm whitespace-pre-wrap">{msg.content}</p>
                  <p className={`text-[10px] mt-1 ${isOwn ? "text-primary-foreground/70" : "text-muted-foreground"}`}>
                    {format(new Date(msg.createdAt), "HH:mm")}
                    {isOwn && msg.isRead && " ✓✓"}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </ScrollArea>

      {/* Input */}
      <div className="p-3 border-t flex gap-2">
        <Input
          value={input}
          onChange={e => setInput(e.target.value)}
          placeholder="Type a message..."
          onKeyDown={e => e.key === "Enter" && !e.shiftKey && handleSend()}
          className="flex-1"
        />
        <Button onClick={handleSend} disabled={!input.trim() || sendMessage.isPending} size="sm">
          <Send className="h-4 w-4" />
        </Button>
      </div>
    </>
  );
}

function NewThreadDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (threadId: string) => void;
}) {
  const { tenant } = useAuth();
  const { createThread } = useMessageThreads();
  const [title, setTitle] = useState("");
  const [selectedUsers, setSelectedUsers] = useState<string[]>([]);

  const { data: profiles = [] } = useQuery({
    queryKey: ["messaging_profiles", tenant?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("id, full_name")
        .eq("tenant_id", tenant!.id);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenant && open,
  });

  const handleCreate = async () => {
    if (selectedUsers.length === 0) {
      toast.error("Select at least one participant");
      return;
    }

    try {
      const thread = await createThread.mutateAsync({
        threadType: selectedUsers.length > 1 ? "group" : "direct",
        title: title || undefined,
        participantIds: selectedUsers,
      });
      onCreated(thread.id);
    } catch {
      toast.error("Failed to create conversation");
    }
  };

  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New Conversation</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="text-sm font-medium">Title (optional)</label>
            <Input value={title} onChange={e => setTitle(e.target.value)} placeholder="Group name..." />
          </div>
          <div>
            <label className="text-sm font-medium">Participants</label>
            <div className="mt-2 max-h-48 overflow-auto space-y-1">
              {profiles.map((p: any) => (
                <label key={p.id} className="flex items-center gap-2 p-2 hover:bg-muted rounded cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedUsers.includes(p.id)}
                    onChange={e => {
                      setSelectedUsers(prev =>
                        e.target.checked ? [...prev, p.id] : prev.filter(id => id !== p.id)
                      );
                    }}
                  />
                  <span className="text-sm">{p.full_name || "Unnamed"}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleCreate} disabled={createThread.isPending}>
            {createThread.isPending ? "Creating..." : "Create"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
