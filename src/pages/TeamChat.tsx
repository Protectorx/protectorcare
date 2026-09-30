// Team Chat (/discuss) — channels and direct messages for the organisation's staff and workers.
// Module `discuss`. Server: 20260930050100_team_chat.sql — reads are RLS-scoped to the team (so the
// Realtime feed only delivers what the viewer may see) and every write is an RPC.
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { format, isToday } from "date-fns";
import { Hash, Lock, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ModuleHeader } from "@/components/ModuleHeader";
import { QueryError } from "@/components/QueryError";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import { channelSlug, chatError, sortPeople, type ChatChannel, type ChatMessage, type ChatOverview, type ChatTarget } from "@/lib/team-chat";

async function call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await dbRpc<T>(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export default function TeamChat() {
  const { user, tenantId } = useAuth();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const overview = useQuery({
    queryKey: ["chat_overview", user?.id],
    enabled: !!user,
    meta: { errorInline: true },
    queryFn: () => call<ChatOverview>("chat_overview"),
    refetchInterval: 60_000,
  });

  const target: ChatTarget | null = params.get("dm") ? { kind: "dm", id: params.get("dm")! }
    : params.get("channel") ? { kind: "channel", id: params.get("channel")! } : null;
  const channels = overview.data?.channels ?? [];
  const people = useMemo(() => sortPeople(overview.data?.people ?? []), [overview.data?.people]);
  const active: ChatTarget | null = target ?? (channels.find((c) => c.is_default) ? { kind: "channel", id: channels.find((c) => c.is_default)!.id } : null);

  const go = (t: ChatTarget) => setParams(t.kind === "dm" ? { dm: t.id } : { channel: t.id }, { replace: true });

  // Realtime: RLS decides what reaches this viewer; any new message refreshes the lists.
  useEffect(() => {
    if (!tenantId || !user) return;
    const ch = supabase
      .channel(`team-chat-${user.id}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "channel_messages", filter: `tenant_id=eq.${tenantId}` }, () => {
        qc.invalidateQueries({ queryKey: ["chat_messages"] });
        qc.invalidateQueries({ queryKey: ["chat_overview"] });
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "direct_messages", filter: `recipient_id=eq.${user.id}` }, () => {
        qc.invalidateQueries({ queryKey: ["chat_dm"] });
        qc.invalidateQueries({ queryKey: ["chat_overview"] });
      })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [tenantId, user, qc]);

  return (
    <div className="space-y-4">
      <Helmet><title>Team Chat — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Team Chat"
        description="Channels and direct messages for your staff and workers. Participants and families aren’t in Team Chat — use Messages for them."
        actions={overview.data ? <Button className="min-h-[42px]" onClick={() => setCreating(true)}>+ New channel</Button> : undefined}
      />
      {overview.isLoading ? (
        <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : overview.error ? (
        <QueryError what="Team Chat" error={new Error(chatError((overview.error as Error).message))} onRetry={() => overview.refetch()} retrying={overview.isFetching} />
      ) : (
        <div className="grid min-h-[60vh] gap-0 border-2 border-border bg-card md:grid-cols-[240px_minmax(0,1fr)]">
          <aside className="border-b-2 border-border md:border-b-0 md:border-r-2">
            <SideList title="Channels">
              {channels.map((c) => (
                <SideItem key={c.id} active={active?.kind === "channel" && active.id === c.id} onClick={() => go({ kind: "channel", id: c.id })}
                  icon={c.is_private ? <Lock className="h-3.5 w-3.5" /> : <Hash className="h-3.5 w-3.5" />}
                  label={c.name} badge={c.unread} muted={!c.is_member} />
              ))}
            </SideList>
            <SideList title="Direct messages">
              {people.length === 0 && <p className="px-3 py-1 text-[12px] text-muted-foreground">No one else on the team yet.</p>}
              {people.map((p) => (
                <SideItem key={p.user_id} active={active?.kind === "dm" && active.id === p.user_id} onClick={() => go({ kind: "dm", id: p.user_id })}
                  label={p.name} badge={p.unread} />
              ))}
            </SideList>
          </aside>
          <section className="flex min-h-[60vh] min-w-0 flex-col">
            {active?.kind === "channel" ? (
              <ChannelPane key={active.id} channel={channels.find((c) => c.id === active.id) ?? null} people={overview.data?.people ?? []} />
            ) : active?.kind === "dm" ? (
              <DmPane key={active.id} otherId={active.id} name={people.find((p) => p.user_id === active.id)?.name ?? null} />
            ) : (
              <p className="p-6 text-sm text-muted-foreground">Choose a channel or a person.</p>
            )}
          </section>
        </div>
      )}
      {creating && overview.data && <CreateChannelDialog people={overview.data.people} onClose={() => setCreating(false)} onCreated={(id) => go({ kind: "channel", id })} />}
    </div>
  );
}

function SideList({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="py-2">
      <div className="px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-[0.12em] text-foreground/50">{title}</div>
      <div className="flex flex-col">{children}</div>
    </div>
  );
}

function SideItem({ label, icon, badge, active, muted, onClick }: { label: string; icon?: React.ReactNode; badge?: number; active: boolean; muted?: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className={cn("flex min-h-[36px] items-center gap-2 border-l-[3px] border-transparent px-3 text-left text-[13px] font-semibold",
        active ? "border-primary bg-sidebar-active text-primary" : "text-foreground/80 hover:bg-sidebar-active", muted && !active && "text-foreground/50")}>
      {icon}<span className="min-w-0 flex-1 truncate">{label}</span>
      {!!badge && badge > 0 && <span className="bg-primary/10 px-1.5 text-[11px] tabular-nums text-sidebar-primary" aria-label={`${badge} unread`}>{badge}</span>}
    </button>
  );
}

function useChatMutation<A>(fn: string, toArgs: (a: A) => Record<string, unknown>, onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: A) => call(fn, toArgs(a)),
    onSuccess: () => {
      ["chat_overview", "chat_messages", "chat_dm"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      onDone?.();
    },
    onError: (e: Error) => toast.error(chatError(e.message)),
  });
}

function ChannelPane({ channel, people }: { channel: ChatChannel | null; people: ChatOverview["people"] }) {
  const [adding, setAdding] = useState(false);
  const msgs = useQuery({
    queryKey: ["chat_messages", channel?.id],
    enabled: !!channel,
    meta: { errorInline: true },
    queryFn: () => call<ChatMessage[]>("chat_messages", { _channel_id: channel!.id, _limit: 100 }),
  });
  const post = useChatMutation<string>("chat_post", (body) => ({ _channel_id: channel!.id, _body: body }));
  const join = useChatMutation<void>("chat_join", () => ({ _channel_id: channel!.id }));
  const leave = useChatMutation<void>("chat_leave", () => ({ _channel_id: channel!.id }));
  const archive = useChatMutation<void>("chat_archive_channel", () => ({ _channel_id: channel!.id }), () => toast.success("Channel archived."));
  const markRead = useChatMutation<void>("chat_mark_read", () => ({ _channel_id: channel!.id }));
  const count = msgs.data?.length ?? 0;
  const { mutate: mark } = markRead;
  useEffect(() => { if (channel?.is_member && count > 0 && channel.unread > 0) mark(); }, [channel?.is_member, channel?.unread, count, mark]);

  if (!channel) return <p className="p-6 text-sm text-muted-foreground">That channel isn’t available — it may have been archived or you were removed.</p>;
  return (
    <>
      <header className="flex flex-wrap items-center gap-2 border-b-2 border-border px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[16px] font-bold">{channel.is_private ? <Lock className="h-4 w-4" /> : <Hash className="h-4 w-4" />}{channel.name}</div>
          <div className="text-[12px] text-foreground/60">{[channel.description, `${channel.members} member${channel.members === 1 ? "" : "s"}`, channel.is_private ? "private" : "public"].filter(Boolean).join(" · ")}</div>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          {(!channel.is_private || channel.can_manage) && channel.is_member && <Button size="sm" variant="outline" onClick={() => setAdding(true)}>Add people</Button>}
          {!channel.is_member && !channel.is_private && <Button size="sm" onClick={() => join.mutate()} disabled={join.isPending}>Join</Button>}
          {channel.is_member && !channel.is_default && <Button size="sm" variant="outline" onClick={() => leave.mutate()} disabled={leave.isPending}>Leave</Button>}
          {channel.can_manage && !channel.is_default && <Button size="sm" variant="outline" onClick={() => { if (window.confirm(`Archive #${channel.name}? Messages are kept but no one can post.`)) archive.mutate(); }} disabled={archive.isPending}>Archive</Button>}
        </div>
      </header>
      <MessageList q={msgs} />
      <Composer placeholder={channel.is_member ? `Message #${channel.name}` : `Message #${channel.name} (sending joins the channel)`} sending={post.isPending} onSend={(b, done) => post.mutate(b, { onSuccess: done })} />
      {adding && <AddPeopleDialog channel={channel} people={people} onClose={() => setAdding(false)} />}
    </>
  );
}

function DmPane({ otherId, name }: { otherId: string; name: string | null }) {
  const msgs = useQuery({
    queryKey: ["chat_dm", otherId],
    meta: { errorInline: true },
    queryFn: () => call<ChatMessage[]>("chat_dm_thread", { _other: otherId, _limit: 100 }),
  });
  const send = useChatMutation<string>("chat_dm_send", (body) => ({ _other: otherId, _body: body }));
  const markRead = useChatMutation<void>("chat_dm_mark_read", () => ({ _other: otherId }));
  const unread = (msgs.data ?? []).some((m) => !m.mine && m.is_read === false);
  const { mutate: mark } = markRead;
  useEffect(() => { if (unread) mark(); }, [unread, mark]);
  if (!name) return <p className="p-6 text-sm text-muted-foreground">That person isn’t on your team any more.</p>;
  return (
    <>
      <header className="border-b-2 border-border px-4 py-3">
        <div className="text-[16px] font-bold">{name}</div>
        <div className="text-[12px] text-foreground/60">Direct message</div>
      </header>
      <MessageList q={msgs} />
      <Composer placeholder={`Message ${name}`} sending={send.isPending} onSend={(b, done) => send.mutate(b, { onSuccess: done })} />
    </>
  );
}

function MessageList({ q }: { q: UseQueryResult<ChatMessage[]> }) {
  const end = useRef<HTMLDivElement>(null);
  const n = q.data?.length ?? 0;
  useEffect(() => { end.current?.scrollIntoView?.({ block: "end" }); }, [n]);
  return (
    <div className="max-h-[56vh] flex-1 space-y-3 overflow-y-auto px-4 py-3">
      {q.isLoading ? <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
        : q.error ? <QueryError compact what="messages" error={new Error(chatError((q.error as Error).message))} onRetry={() => q.refetch()} />
        : n === 0 ? <p className="text-sm text-muted-foreground">No messages yet — say hello.</p>
        : q.data!.map((m) => (
          <div key={m.id} className="text-[13px]">
            <div className="flex items-baseline gap-2">
              <b className={m.mine ? "text-primary" : ""}>{m.mine ? "You" : m.author}</b>
              <span className="text-[11px] text-foreground/50">{format(new Date(m.created_at), isToday(new Date(m.created_at)) ? "h:mm a" : "d MMM, h:mm a")}</span>
            </div>
            <p className="whitespace-pre-wrap leading-[1.55]">{m.body}</p>
          </div>
        ))}
      <div ref={end} />
    </div>
  );
}

function Composer({ placeholder, sending, onSend }: { placeholder: string; sending: boolean; onSend: (body: string, done: () => void) => void }) {
  const [draft, setDraft] = useState("");
  const send = () => { const d = draft.trim(); if (!d || sending) return; onSend(d, () => setDraft("")); };
  return (
    <div className="flex gap-2 border-t-2 border-border p-3">
      <Textarea value={draft} rows={2} maxLength={4000} onChange={(e) => setDraft(e.target.value)} placeholder={placeholder} aria-label="Message"
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
      <Button onClick={send} disabled={sending || !draft.trim()} className="self-end">{sending ? "Sending…" : "Send"}</Button>
    </div>
  );
}

function PeoplePicker({ people, picked, onToggle }: { people: ChatOverview["people"]; picked: Set<string>; onToggle: (id: string) => void }) {
  const [q, setQ] = useState("");
  const shown = people.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="space-y-1">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find people" aria-label="Find people" />
      <div className="max-h-48 overflow-y-auto border-2 border-border">
        {shown.length === 0 ? <p className="p-2 text-xs text-muted-foreground">No one matches.</p> : shown.map((p) => (
          <label key={p.user_id} className="flex cursor-pointer items-center gap-2 px-2 py-1.5 text-[13px] hover:bg-sidebar-active">
            <Checkbox checked={picked.has(p.user_id)} onCheckedChange={() => onToggle(p.user_id)} /> {p.name}
          </label>
        ))}
      </div>
    </div>
  );
}

function CreateChannelDialog({ people, onClose, onCreated }: { people: ChatOverview["people"]; onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [priv, setPriv] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const create = useMutation({
    mutationFn: () => call<{ id: string; name: string }>("chat_create_channel", { _name: name, _description: description || null, _private: priv, _member_ids: [...picked] }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["chat_overview"] }); toast.success(`#${r.name} created.`); onCreated(r.id); onClose(); },
    onError: (e: Error) => toast.error(chatError(e.message)),
  });
  const slug = channelSlug(name);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>New channel</DialogTitle>
          <DialogDescription>Public channels can be found and joined by anyone on the team. Private channels are for the people you add.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="ch-name">Name</Label>
            <Input id="ch-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="e.g. rostering" />
            {slug && <p className="text-[11px] text-muted-foreground">Shown as #{slug}</p>}
          </div>
          <div className="space-y-1">
            <Label htmlFor="ch-desc">What’s it for? (optional)</Label>
            <Input id="ch-desc" value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-[13px]"><Switch checked={priv} onCheckedChange={setPriv} aria-label="Private" /> Private channel</label>
          <PeoplePicker people={people} picked={picked} onToggle={(id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; })} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={slug.length < 2 || create.isPending} onClick={() => create.mutate()}>{create.isPending ? "Creating…" : "Create"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddPeopleDialog({ channel, people, onClose }: { channel: ChatChannel; people: ChatOverview["people"]; onClose: () => void }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const qc = useQueryClient();
  const add = useMutation({
    mutationFn: () => call<{ added: number; skipped: number }>("chat_add_members", { _channel_id: channel.id, _user_ids: [...picked] }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["chat_overview"] });
      toast.success(r.added === 0 ? "They were already in the channel." : `Added ${r.added} ${r.added === 1 ? "person" : "people"}.`);
      onClose();
    },
    onError: (e: Error) => toast.error(chatError(e.message)),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Add people to #{channel.name}</DialogTitle></DialogHeader>
        <PeoplePicker people={people} picked={picked} onToggle={(id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; })} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={picked.size === 0 || add.isPending} onClick={() => add.mutate()}>Add</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
