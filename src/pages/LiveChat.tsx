import { useState, useEffect, useRef } from "react";
import { RowCapNotice } from "@/components/RowCapNotice";

/** The chat sessions listed (the latest). */
const CHAT_SESSIONS_SHOWN = 200;
/** The messages of a chat shown (the latest). */
const CHAT_MESSAGES_SHOWN = 500;
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { insertMutation, updateMutation } from "@/lib/migrate-mutation";
import { toast } from "sonner";
import {
  MessageCircle, Send, User, Clock, CheckCircle2,
  Circle, Loader2, Phone, Mail, XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { dbUntyped } from "@/integrations/supabase/db";
import { ModuleHeader } from "@/components/ModuleHeader";
import { useSearchParams } from "react-router-dom";
import { useLayaDecisions } from "@/hooks/use-laya";
import { ChatLayaPanel, sessionOpenFlags } from "@/components/laya/ChatLayaPanel";
import { LayaFlagChips } from "@/components/laya/LayaDecisionBox";
import type { LayaDecision } from "@/lib/laya";

const STATUS_CONFIG: Record<string, { label: string; color: string; variant: "default" | "secondary" | "outline" }> = {
  active:  { label: "Active",   color: "text-success",  variant: "default" },
  waiting: { label: "Waiting",  color: "text-warning-emphasis",  variant: "secondary" },
  ended:   { label: "Ended",    color: "text-muted-foreground", variant: "outline" },
};

export default function LiveChat() {
  const { tenantId, user, isReadOnly } = useAuth();
  const qc = useQueryClient();
  // ?session=<id> — the link in a Laya "message may be urgent" notification opens that chat.
  const [searchParams] = useSearchParams();
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(() => searchParams.get("session"));
  const [reply, setReply] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const { data: sessions = [], isLoading } = useQuery({
    queryKey: ["chat_sessions", tenantId],
    queryFn: async () => {
      // the latest sessions only: this list is read again every 15 seconds (SEC4: it read every session there was)
      const { data, error } = await dbUntyped.from("chat_sessions")
        .select("*").eq("tenant_id", tenantId!).order("started_at", { ascending: false }).limit(CHAT_SESSIONS_SHOWN);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenantId,
    refetchInterval: 15_000,
  });

  // The latest CHAT_MESSAGES_SHOWN, in one request every 5 seconds (one more is asked for, to know whether there are
  // older ones), shown oldest first (SEC4: the data API returns at most 1,000 rows a request).
  const { data: messages = [] } = useQuery({
    queryKey: ["chat_messages", selectedSessionId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("chat_messages")
        .select("*").eq("session_id", selectedSessionId!)
        .order("created_at", { ascending: false }).order("id", { ascending: false })
        .limit(CHAT_MESSAGES_SHOWN + 1);
      if (error) throw error;
      return (data ?? []).reverse();
    },
    enabled: !!selectedSessionId,
    refetchInterval: 5_000,
  });
  const olderMessages = messages.length > CHAT_MESSAGES_SHOWN;
  const shownMessages = olderMessages ? messages.slice(-CHAT_MESSAGES_SHOWN) : messages;

  // A session the list does not hold (a ?session= link to an older chat) is read on its own.
  const listedSession = sessions.find((s: any) => s.id === selectedSessionId);
  const { data: linkedSession } = useQuery({
    queryKey: ["chat_sessions", tenantId, "one", selectedSessionId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("chat_sessions").select("*").eq("id", selectedSessionId!).maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: !!selectedSessionId && !isLoading && !listedSession,
  });
  const selectedSession: any = listedSession ?? linkedSession;

  // Laya (Suggest mode only; nothing when the tenant has Laya off for Live Chat). Grouped per chat.
  // the listed sessions, and a linked one the list does not hold (its Laya panel too)
  const layaIds = [...sessions.map((s: { id: string }) => s.id), ...(linkedSession && !listedSession ? [linkedSession.id as string] : [])];
  const laya = useLayaDecisions("chat_sessions", layaIds, "context_id");
  const layaBySession = new Map<string, LayaDecision[]>();
  for (const d of laya.data ?? []) {
    if (!d.context_id) continue;
    layaBySession.set(d.context_id, [...(layaBySession.get(d.context_id) ?? []), d]);
  }

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const sendReply = useMutation({
    mutationFn: async () => {
      if (!reply.trim() || !selectedSessionId) return;
      await insertMutation("chat_messages", {
        session_id: selectedSessionId,
        sender_type: "staff",
        body: reply.trim(),
        tenant_id: tenantId!,
      });
    },
    onSuccess: () => {
      setReply("");
      qc.invalidateQueries({ queryKey: ["chat_messages", selectedSessionId] });
    },
    onError: () => toast.error("Failed to send message"),
  });

  const closeSession = useMutation({
    mutationFn: async (id: string) => {
      await updateMutation("chat_sessions", id, { status: "ended", ended_at: new Date().toISOString() });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["chat_sessions"] });
      toast.success("Chat session closed");
    },
  });

  const active  = sessions.filter((s: any) => s.status === "active").length;
  const waiting = sessions.filter((s: any) => s.status === "waiting").length;
  const total   = sessions.length;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendReply.mutate(); }
  };

  return (
    <div className="space-y-6">
      <ModuleHeader
        icon={MessageCircle}
        title="Live Chat"
        description="Real-time support for participants, families, and referral partners"
      />

      {/* KPIs */}
      <div className="grid grid-cols-3 gap-4">
        <Card><CardContent className="pt-4">
          <p className="text-xs text-muted-foreground">Active</p>
          <div className="flex items-center gap-2 mt-1">
            <Circle className="h-2.5 w-2.5 fill-success text-success" />
            <p className="text-2xl font-bold">{active}</p>
          </div>
        </CardContent></Card>
        <Card><CardContent className="pt-4">
          <p className="text-xs text-muted-foreground">Waiting</p>
          <div className="flex items-center gap-2 mt-1">
            <Clock className="h-3.5 w-3.5 text-warning-emphasis" />
            <p className="text-2xl font-bold">{waiting}</p>
          </div>
        </CardContent></Card>
        <Card><CardContent className="pt-4">
          <p className="text-xs text-muted-foreground">Total sessions</p>
          <p className="text-2xl font-bold mt-1">{total}</p>
        </CardContent></Card>
      </div>

      {laya.error && (
        <p role="alert" className="text-sm text-destructive">
          Couldn't load Laya's urgency flags, so no chat shows one.{" "}
          <button type="button" className="underline" onClick={() => laya.refetch()}>Try again</button>
        </p>
      )}

      {/* Main split panel */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4" style={{ minHeight: 480 }}>
        {/* Session list */}
        <Card className="md:col-span-1">
          <CardHeader className="pb-2 pt-4 px-4">
            <CardTitle className="text-sm">Conversations</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {isLoading ? (
              <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
            ) : sessions.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm px-4">
                <MessageCircle className="h-8 w-8 mx-auto mb-2 opacity-30" />
                <p className="font-medium">No chat sessions yet</p>
                <p className="text-xs mt-1">Conversations are started by families and participants from the chat button in their portal. New chats appear here for you to answer.</p>
              </div>
            ) : (
              <ScrollArea className="h-96">
                {sessions.map((s: any) => (
                  <button
                    key={s.id}
                    onClick={() => setSelectedSessionId(s.id)}
                    className={cn(
                      "w-full text-left px-4 py-3 border-b hover:bg-muted/50 transition-colors",
                      selectedSessionId === s.id && "bg-muted"
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-sm truncate">{s.visitor_name || "Anonymous Visitor"}</span>
                      <Badge variant={STATUS_CONFIG[s.status]?.variant ?? "secondary"} className="text-xs ml-1 shrink-0">
                        {STATUS_CONFIG[s.status]?.label ?? s.status}
                      </Badge>
                    </div>
                    {s.visitor_email && (
                      <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
                        <Mail className="h-2.5 w-2.5" />{s.visitor_email}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {new Date(s.started_at).toLocaleString()}
                    </p>
                    <LayaFlagChips className="mt-1" flags={sessionOpenFlags(layaBySession.get(s.id) ?? []).filter((f) => f !== "churn")} />
                  </button>
                ))}
              </ScrollArea>
            )}
          </CardContent>
        </Card>

        {/* Message panel */}
        <Card className="md:col-span-2 flex flex-col">
          {!selectedSession ? (
            <CardContent className="flex-1 flex items-center justify-center text-muted-foreground">
              <div className="text-center">
                <MessageCircle className="h-10 w-10 mx-auto mb-2 opacity-20" />
                <p className="text-sm">Select a conversation to view messages</p>
              </div>
            </CardContent>
          ) : (
            <>
              {/* Session header */}
              <div className="flex items-center justify-between px-4 py-3 border-b">
                <div>
                  <p className="font-medium">{selectedSession.visitor_name || "Anonymous"}</p>
                  <p className="text-xs text-muted-foreground flex items-center gap-2">
                    {selectedSession.visitor_email && <><Mail className="h-3 w-3" />{selectedSession.visitor_email}</>}
                    {selectedSession.visitor_phone && <><Phone className="h-3 w-3 ml-1" />{selectedSession.visitor_phone}</>}
                  </p>
                </div>
                {selectedSession.status !== "ended" && (
                  <Button size="sm" variant="outline" className="text-destructive border-destructive/30 hover:bg-destructive/5"
                    onClick={() => closeSession.mutate(selectedSession.id)}>
                    <XCircle className="h-3.5 w-3.5 mr-1.5" />Close
                  </Button>
                )}
              </div>

              <ChatLayaPanel decisions={layaBySession.get(selectedSession.id) ?? []} canAct={!isReadOnly} />

              {/* Messages */}
              <ScrollArea className="flex-1 p-4" style={{ height: 300 }}>
                {messages.length === 0 ? (
                  <p className="text-center text-sm text-muted-foreground py-8">No messages yet</p>
                ) : (
                  <div className="space-y-3">
                    {olderMessages && (
                      <RowCapNotice>Showing the latest {CHAT_MESSAGES_SHOWN.toLocaleString("en-AU")} messages of this chat only.</RowCapNotice>
                    )}
                    {shownMessages.map((m: any) => (
                      <div key={m.id} className={cn("flex gap-2", m.sender_type === "staff" ? "justify-end" : "justify-start")}>
                        {m.sender_type !== "staff" && (
                          <div className="h-7 w-7 rounded-full bg-muted flex items-center justify-center shrink-0 mt-0.5">
                            <User className="h-3.5 w-3.5 text-muted-foreground" />
                          </div>
                        )}
                        <div className={cn(
                          "rounded-xl px-3 py-2 max-w-xs text-sm",
                          m.sender_type === "staff"
                            ? "bg-primary text-primary-foreground rounded-br-sm"
                            : "bg-muted rounded-bl-sm"
                        )}>
                          <p>{m.body}</p>
                          <p className={cn("text-xs mt-1 opacity-70")}>{new Date(m.created_at).toLocaleTimeString()}</p>
                        </div>
                      </div>
                    ))}
                    <div ref={messagesEndRef} />
                  </div>
                )}
              </ScrollArea>

              {/* Reply box */}
              {selectedSession.status !== "ended" ? (
                <div className="p-3 border-t flex gap-2">
                  <Textarea
                    placeholder="Type your reply… (Enter to send, Shift+Enter for new line)"
                    value={reply}
                    onChange={e => setReply(e.target.value)}
                    onKeyDown={handleKeyDown}
                    rows={2}
                    className="resize-none text-sm"
                  />
                  <Button onClick={() => sendReply.mutate()} disabled={!reply.trim() || sendReply.isPending} className="shrink-0 self-end">
                    {sendReply.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  </Button>
                </div>
              ) : (
                <div className="p-3 border-t text-center text-sm text-muted-foreground flex items-center justify-center gap-2">
                  <CheckCircle2 className="h-4 w-4" />Session ended
                </div>
              )}
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
