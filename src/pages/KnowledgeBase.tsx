// Knowledge Base (/knowledge-base) — the organisation's own procedures, policies and how-tos, with
// "read and understood" sign-off. Module `knowledge`. Server: 20260930050200_knowledge_base.sql.
// Separate from the public PRTCAS Knowledge Hub (/knowledge): nothing here is ever public.
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ModuleHeader } from "@/components/ModuleHeader";
import { QueryError } from "@/components/QueryError";
import { Tag } from "@/components/workspace/primitives";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import { groupByCategory, kbError, needsMyAck, type KbAckReport, type KbArticle, type KbLibrary } from "@/lib/knowledge-base";

async function call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await dbRpc<T>(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export default function KnowledgeBase() {
  const { user, isReadOnly } = useAuth();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState("");
  const [onlyTodo, setOnlyTodo] = useState(false);
  const [editing, setEditing] = useState<KbArticle | "new" | null>(null);
  const lib = useQuery({
    queryKey: ["kb_library", user?.id],
    enabled: !!user,
    meta: { errorInline: true },
    queryFn: () => call<KbLibrary>("kb_library"),
  });
  const canEdit = !!lib.data?.can_edit && !isReadOnly;
  const articles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (lib.data?.articles ?? []).filter((a) =>
      (!q || a.title.toLowerCase().includes(q) || a.body.toLowerCase().includes(q) || a.category.toLowerCase().includes(q))
      && (!onlyTodo || needsMyAck(a)));
  }, [lib.data, search, onlyTodo]);
  const todo = (lib.data?.articles ?? []).filter(needsMyAck).length;
  const selectedId = params.get("article");
  const selected = (lib.data?.articles ?? []).find((a) => a.id === selectedId) ?? null;
  const open = (id: string | null) => setParams(id ? { article: id } : {}, { replace: true });

  return (
    <div className="space-y-4">
      <Helmet><title>Knowledge Base — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Knowledge Base"
        description="Your organisation’s procedures, policies and how-tos. Where an article asks for it, confirm you’ve read and understood it — that confirmation is kept for audit."
        actions={canEdit ? <Button className="min-h-[42px]" onClick={() => setEditing("new")}>+ New article</Button> : undefined}
      />
      {lib.isLoading ? (
        <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : lib.error ? (
        <QueryError what="the knowledge base" error={new Error(kbError((lib.error as Error).message))} onRetry={() => lib.refetch()} retrying={lib.isFetching} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
          <div className="space-y-3">
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search articles" aria-label="Search articles" />
            <label className="flex items-center gap-2 text-[12px]">
              <Switch checked={onlyTodo} onCheckedChange={setOnlyTodo} aria-label="Only what I need to confirm" /> Only what I need to confirm {todo > 0 && <Tag tone="accent">{todo}</Tag>}
            </label>
            <div className="border-2 border-border bg-card">
              {articles.length === 0 ? (
                <p className="p-6 text-center text-sm text-muted-foreground">
                  {(lib.data?.articles ?? []).length === 0 ? (canEdit ? "No articles yet. Write the first one." : "Nothing has been published yet.") : "No articles match."}
                </p>
              ) : groupByCategory(articles).map(([cat, list]) => (
                <div key={cat}>
                  <div className="border-b border-border px-3 pb-1 pt-3 text-[10px] font-bold uppercase tracking-[0.12em] text-foreground/50">{cat}</div>
                  {list.map((a) => (
                    <button key={a.id} type="button" onClick={() => open(a.id)}
                      className={cn("flex w-full items-center gap-2 border-b border-border px-3 py-2.5 text-left last:border-0 hover:bg-sidebar-active", selectedId === a.id && "border-l-[3px] border-l-primary bg-sidebar-active")}>
                      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{a.title}</span>
                      {a.status !== "published" && <Tag tone="outline">{a.status === "draft" ? "Draft" : "Archived"}</Tag>}
                      {a.audience === "managers" && <Tag>Managers</Tag>}
                      {needsMyAck(a) && <Tag tone="accent">Confirm</Tag>}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>
          <div>
            {selected ? <ArticleView article={selected} canEdit={canEdit} onEdit={() => setEditing(selected)} readOnly={isReadOnly} />
              : <p className="border-2 border-dashed border-border p-6 text-center text-sm text-muted-foreground">Choose an article to read.</p>}
          </div>
        </div>
      )}
      {editing && <EditorDialog article={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={(id) => open(id)} />}
    </div>
  );
}

function useKbMutation<A>(fn: string, toArgs: (a: A) => Record<string, unknown>, success?: (r: Record<string, unknown>) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: A) => call<Record<string, unknown>>(fn, toArgs(a)),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["kb_library"] }); qc.invalidateQueries({ queryKey: ["kb_ack_report"] }); success?.(r); },
    onError: (e: Error) => toast.error(kbError(e.message)),
  });
}

function ArticleView({ article: a, canEdit, onEdit, readOnly }: { article: KbArticle; canEdit: boolean; onEdit: () => void; readOnly: boolean }) {
  const [report, setReport] = useState(false);
  const ack = useKbMutation<void>("kb_acknowledge", () => ({ _article_id: a.id }), () => toast.success("Confirmed — thank you."));
  const setStatus = useKbMutation<string>("kb_set_status", (s) => ({ _article_id: a.id, _status: s }), (r) => {
    const n = Number(r.notified ?? 0);
    toast.success(r.status === "published" ? (n > 0 ? `Published — ${n} ${n === 1 ? "person was" : "people were"} asked to read and confirm.` : "Published.") : r.status === "archived" ? "Archived." : "Moved back to draft.");
  });
  return (
    <article className="border-2 border-border bg-card">
      <header className="border-b-2 border-border p-4">
        <div className="flex flex-wrap items-center gap-2 text-[10px] uppercase tracking-[0.1em] text-primary">
          <span>{a.category}</span>
          <span className="text-foreground/50">· version {a.version}{a.updated_at ? ` · updated ${format(new Date(a.updated_at), "d MMM yyyy")}` : ""}{a.updated_by_name ? ` by ${a.updated_by_name}` : ""}</span>
        </div>
        <h2 className="mt-1.5 text-[20px] font-bold leading-tight">{a.title}</h2>
        <div className="mt-2 flex flex-wrap gap-2">
          {a.status !== "published" && <Tag tone="outline">{a.status === "draft" ? "Draft — only managers can see it" : "Archived — only managers can see it"}</Tag>}
          {a.audience === "managers" && <Tag>Managers only</Tag>}
          {a.requires_ack && <Tag tone={a.my_ack_at ? "neutral" : "accent"}>{a.my_ack_at ? `You confirmed ${format(new Date(a.my_ack_at), "d MMM yyyy")}` : "Read and confirm"}</Tag>}
        </div>
        {canEdit && (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={onEdit}>Edit</Button>
            {a.status !== "published" && <Button size="sm" disabled={setStatus.isPending} onClick={() => setStatus.mutate("published")}>Publish</Button>}
            {a.status === "published" && <Button size="sm" variant="outline" disabled={setStatus.isPending} onClick={() => setStatus.mutate("draft")}>Unpublish</Button>}
            {a.status !== "archived" && <Button size="sm" variant="outline" disabled={setStatus.isPending} onClick={() => setStatus.mutate("archived")}>Archive</Button>}
            {a.requires_ack && a.status === "published" && <Button size="sm" variant="outline" onClick={() => setReport(true)}>Who has confirmed</Button>}
          </div>
        )}
      </header>
      <div className="whitespace-pre-wrap p-4 text-[14px] leading-[1.65]">{a.body || <span className="text-muted-foreground">This article is empty.</span>}</div>
      {a.requires_ack && a.status === "published" && !a.my_ack_at && !readOnly && (
        <footer className="border-t-2 border-border p-4">
          <Button disabled={ack.isPending} onClick={() => ack.mutate()}>{ack.isPending ? "Saving…" : "I’ve read and understood this"}</Button>
        </footer>
      )}
      {report && <AckReportDialog article={a} onClose={() => setReport(false)} />}
    </article>
  );
}

function AckReportDialog({ article, onClose }: { article: KbArticle; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["kb_ack_report", article.id, article.version],
    meta: { errorInline: true },
    queryFn: () => call<KbAckReport>("kb_ack_report", { _article_id: article.id }),
  });
  const people = q.data?.people ?? [];
  const done = people.filter((p) => p.acknowledged_at).length;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Who has confirmed “{article.title}”</DialogTitle>
          <DialogDescription>Version {article.version}. {q.data ? `${done} of ${people.length} confirmed.` : ""}</DialogDescription>
        </DialogHeader>
        {q.isLoading ? <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
          : q.error ? <QueryError compact what="confirmations" error={new Error(kbError((q.error as Error).message))} onRetry={() => q.refetch()} />
          : (
            <div className="max-h-[50vh] divide-y overflow-y-auto border-2 border-border">
              {people.map((p) => (
                <div key={p.user_id} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                  <span>{p.name}</span>
                  <span className="text-[12px] text-foreground/60">
                    {p.acknowledged_at ? `Confirmed ${format(new Date(p.acknowledged_at), "d MMM yyyy")}`
                      : p.earlier_version_at ? `Confirmed an earlier version (${format(new Date(p.earlier_version_at), "d MMM yyyy")})` : "Not yet"}
                  </span>
                </div>
              ))}
            </div>
          )}
      </DialogContent>
    </Dialog>
  );
}

function EditorDialog({ article, onClose, onSaved }: { article: KbArticle | null; onClose: () => void; onSaved: (id: string) => void }) {
  const [title, setTitle] = useState(article?.title ?? "");
  const [category, setCategory] = useState(article?.category ?? "General");
  const [audience, setAudience] = useState<"team" | "managers">(article?.audience ?? "team");
  const [requiresAck, setRequiresAck] = useState(article?.requires_ack ?? false);
  const [body, setBody] = useState(article?.body ?? "");
  const save = useKbMutation<void>("kb_save", () => ({
    _article_id: article?.id ?? null, _title: title.trim(), _body: body, _category: category.trim() || "General", _audience: audience, _requires_ack: requiresAck,
  }), (r) => {
    toast.success(r.new_version ? `Saved as version ${r.version} — readers will be asked to confirm again.` : article ? "Saved." : "Draft saved. Publish it when it’s ready.");
    onSaved(String(r.id)); onClose();
  });
  const published = article?.status === "published";
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{article ? "Edit article" : "New article"}</DialogTitle>
          <DialogDescription>
            {published ? "This article is published. Changing its title or text makes a new version; if it asks for confirmation, everyone is asked again." : "New articles start as drafts that only managers can see."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="kb-title">Title</Label>
            <Input id="kb-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="kb-cat">Category</Label>
              <Input id="kb-cat" value={category} maxLength={60} onChange={(e) => setCategory(e.target.value)} placeholder="e.g. Medication" />
            </div>
            <div className="space-y-1">
              <Label>Who can read it</Label>
              <Select value={audience} onValueChange={(v) => setAudience(v as "team" | "managers")}>
                <SelectTrigger aria-label="Audience"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="team">Everyone on the team</SelectItem>
                  <SelectItem value="managers">Managers only</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <label className="flex items-center gap-2 text-[13px]"><Switch checked={requiresAck} onCheckedChange={setRequiresAck} aria-label="Ask readers to confirm" /> Ask readers to confirm they’ve read and understood it</label>
          <div className="space-y-1">
            <Label htmlFor="kb-body">Text</Label>
            <Textarea id="kb-body" rows={14} maxLength={50000} value={body} onChange={(e) => setBody(e.target.value)} />
            <p className="text-[11px] text-muted-foreground">Plain text — line breaks are kept.</p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={title.trim().length < 3 || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
