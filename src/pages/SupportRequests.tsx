// Worker support requests for an organisation WITHOUT the Helpdesk module (owner decision 1 Oct): a
// worker's request is delivered to every admin and manager as an in-app notification and lands here,
// where they reply and resolve it. Server: support_requests / support_request_respond (not gated on
// the Helpdesk module) in 20261001010000_owner_decisions_careers_chat_support.sql. With the Helpdesk
// switched on, new requests go to /helpdesk instead — this page says so and still lists worker requests.
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { format, parseISO } from "date-fns";
import { Loader2 } from "lucide-react";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { QueryError } from "@/components/QueryError";
import { Tag } from "@/components/workspace/primitives";
import { cn } from "@/lib/utils";
import { CATEGORY_LABEL, PRIORITY_LABEL, STATUS_LABEL, isActive, responseLine } from "@/lib/helpdesk";
import { useRespondSupportRequest, useSupportRequests, type SupportRequestsData } from "@/hooks/use-helpdesk";

type Filter = "active" | "resolved" | "all";
type Request = SupportRequestsData["requests"][number];

export default function SupportRequests() {
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>("active");
  const q = useSupportRequests(filter);
  const openId = params.get("ticket");
  const setOpen = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set("ticket", id); else next.delete("ticket");
    setParams(next, { replace: true });
  };
  // A notification link to a resolved request should still open it.
  useEffect(() => {
    if (openId && q.data && filter === "active" && !q.data.requests.some((r) => r.id === openId)) setFilter("all");
  }, [openId, q.data, filter]);

  return (
    <div className="space-y-6">
      <Helmet><title>Worker support — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Worker support"
        description="Requests your workers raise from their Support tab. Every admin and manager is notified; reply here and the worker sees it in their app."
      />

      {q.data?.helpdesk_enabled && (
        <p className="border-2 border-border bg-card p-3 text-sm">
          The Helpdesk is switched on, so new requests go to the <Link to="/helpdesk" className="font-semibold text-primary underline">Helpdesk</Link>. Requests from before are still listed here.
        </p>
      )}

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter requests">
        {(["active", "resolved", "all"] as Filter[]).map((f) => (
          <Button key={f} size="sm" variant={filter === f ? "default" : "outline"} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}>
            {f === "active" ? "Needs attention" : f === "resolved" ? "Resolved" : "All"}
            {q.data && f !== "all" && <span className="ml-1.5 opacity-70">{q.data.counts[f]}</span>}
          </Button>
        ))}
      </div>

      {q.isLoading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading requests…</p>
      ) : q.error || !q.data ? (
        <QueryError what="worker support requests" error={q.error} onRetry={() => q.refetch()} />
      ) : q.data.requests.length === 0 ? (
        <p className="border-2 border-dashed border-border p-8 text-center text-sm text-muted-foreground">
          {filter === "active" ? "No worker requests need attention." : filter === "resolved" ? "No resolved requests yet." : "Your workers haven't raised any support requests."}
        </p>
      ) : (
        <div className="divide-y border-2 border-border bg-card">
          {q.data.requests.map((r) => (
            <div key={r.id}>
              <button type="button" onClick={() => setOpen(openId === r.id ? null : r.id)} aria-expanded={openId === r.id}
                      className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left hover:bg-sidebar-active">
                <div className="min-w-0">
                  <div className="text-[10px] uppercase tracking-[0.1em] text-primary">{r.ref} · {CATEGORY_LABEL[r.category]} · {PRIORITY_LABEL[r.priority]}</div>
                  <div className="truncate font-semibold">{r.subject}</div>
                  <div className="text-xs text-muted-foreground">{r.requester_name ?? "Worker"} · raised {format(parseISO(r.created_at), "d MMM, h:mm a")} · {responseLine(r)}</div>
                </div>
                <Tag tone={isActive(r.status) ? (r.response_overdue ? "accent" : "outline") : "neutral"}>{STATUS_LABEL[r.status]}</Tag>
              </button>
              {openId === r.id && <RequestThread request={r} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function RequestThread({ request }: { request: Request }) {
  const respond = useRespondSupportRequest();
  const [body, setBody] = useState("");
  const messages = (request.messages ?? []).filter((m) => m.author_kind !== "system" || m.body);
  const closed = request.status === "closed";
  return (
    <Card className="m-3 mt-0 rounded-none border-0 border-t">
      <CardContent className="space-y-3 pt-4">
        {request.description && <p className="whitespace-pre-wrap text-sm">{request.description}</p>}
        {messages.map((m) => (
          <div key={m.id} className={cn("border-l-2 pl-2", m.author_kind === "requester" ? "border-primary" : "border-border")}>
            <div className="text-xs text-muted-foreground">{m.author_name ?? (m.author_kind === "requester" ? "Worker" : "Staff")} · {format(parseISO(m.created_at), "d MMM, h:mm a")}</div>
            <p className="whitespace-pre-wrap text-sm">{m.body}</p>
          </div>
        ))}
        {messages.length === 0 && <p className="text-xs text-muted-foreground">No replies yet.</p>}
        {!request.has_login && <p className="text-xs text-destructive">This worker can no longer sign in to see replies — contact them directly.</p>}
        {!closed && (
          <div className="space-y-2">
            <Textarea rows={3} maxLength={5000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Reply to the worker" aria-label="Reply to the worker" />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={!body.trim() || respond.isPending}
                      onClick={() => respond.mutate({ ticketId: request.id, body }, { onSuccess: () => setBody("") })}>Send reply</Button>
              {request.status !== "resolved" && (
                <Button size="sm" variant="outline" disabled={respond.isPending}
                        onClick={() => respond.mutate({ ticketId: request.id, body, resolve: true }, { onSuccess: () => setBody("") })}>
                  {body.trim() ? "Reply and mark resolved" : "Mark resolved"}
                </Button>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
