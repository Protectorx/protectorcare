import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MessageCircle, X, Send, Loader2 } from "lucide-react";
import { toast } from "sonner";

interface ChatMsg { id: string; sender_type: string; body: string; created_at: string; }

/**
 * Floating live-chat widget for the family/client portal. A token-authenticated
 * family member can chat with support staff (who reply from /live-chat). Auth is
 * passed the same way the portal calls its other functions: JWT when logged in,
 * else the legacy access_token.
 */
export default function FamilyChatWidget({ loggedIn, accessToken }: { loggedIn: boolean; accessToken: string | null }) {
  const [open, setOpen] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const canAuth = loggedIn || !!accessToken;

  const call = async (action: string, extra: Record<string, unknown> = {}) => {
    const body: Record<string, unknown> = { action, ...extra };
    if (!loggedIn && accessToken) body.access_token = accessToken;
    const { data, error } = await supabase.functions.invoke("family-portal-chat", { body });
    if (error) throw error;
    if ((data as any)?.error) throw new Error((data as any).error);
    return data as { session_id?: string; messages?: ChatMsg[]; status?: string };
  };

  // Open (get-or-create session) when the panel is first opened.
  useEffect(() => {
    if (!open || sessionId || !canAuth) return;
    setBusy(true);
    call("open")
      .then((d) => { setSessionId(d.session_id ?? null); setMessages(d.messages ?? []); })
      .catch((e) => toast.error(e.message || "Could not start chat"))
      .finally(() => setBusy(false));
  }, [open, sessionId, canAuth]);

  // Poll for staff replies while open.
  useEffect(() => {
    if (!open || !sessionId) return;
    const t = setInterval(() => {
      call("poll", { session_id: sessionId })
        .then((d) => setMessages(d.messages ?? []))
        .catch(() => {});
    }, 5000);
    return () => clearInterval(t);
  }, [open, sessionId]);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);

  const send = async () => {
    const text = input.trim();
    if (!text) return;
    setInput("");
    setBusy(true);
    try {
      // No session yet → the first message creates it (returns the new session_id).
      const d = await call("send", { ...(sessionId ? { session_id: sessionId } : {}), message: text });
      if (d.session_id) setSessionId(d.session_id);
      setMessages(d.messages ?? []);
    } catch (e: any) {
      toast.error(e.message || "Could not send");
      setInput(text);
    } finally {
      setBusy(false);
    }
  };

  if (!canAuth) return null;

  return (
    <div className="fixed bottom-4 right-4 z-50">
      {open ? (
        <div className="w-80 h-[26rem] bg-background border rounded-lg shadow-xl flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2 border-b bg-primary text-primary-foreground">
            <span className="font-semibold text-sm flex items-center gap-2"><MessageCircle className="h-4 w-4" /> Support Chat</span>
            <button onClick={() => setOpen(false)} aria-label="Close chat"><X className="h-4 w-4" /></button>
          </div>
          <div className="flex-1 overflow-auto p-3 space-y-2">
            {messages.length === 0 && !busy && (
              <div className="text-center py-6 px-3">
                <MessageCircle className="h-8 w-8 mx-auto mb-2 opacity-30" />
                <p className="text-sm font-medium">Start a conversation</p>
                <p className="text-xs text-muted-foreground mt-1">Type your message below — our team will reply here.</p>
              </div>
            )}
            {messages.map((m) => {
              const own = m.sender_type === "family";
              return (
                <div key={m.id} className={`flex ${own ? "justify-end" : "justify-start"}`}>
                  <div className={`max-w-[80%] rounded-lg px-3 py-2 text-sm ${own ? "bg-primary text-primary-foreground" : "bg-muted"}`}>
                    {m.body}
                  </div>
                </div>
              );
            })}
            <div ref={endRef} />
          </div>
          <div className="p-2 border-t flex gap-2">
            <Input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
              placeholder="Type a message…"
              disabled={busy && !sessionId}
            />
            <Button size="sm" onClick={send} disabled={!input.trim() || busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </Button>
          </div>
        </div>
      ) : (
        <Button size="lg" className="rounded-full h-14 w-14 shadow-lg p-0" onClick={() => setOpen(true)} aria-label="Open support chat">
          <MessageCircle className="h-6 w-6" />
        </Button>
      )}
    </div>
  );
}
