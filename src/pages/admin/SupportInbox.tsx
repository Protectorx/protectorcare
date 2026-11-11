// Support inbox — PRTCAS platform admins only. "Talk to a person" in the help assistant sends an
// organisation admin's, plan manager's, support coordinator's, provider's or subcontractor's conversation
// here (20261028190000_help_handover); a worker's goes to their own organisation's Helpdesk instead.
// Replies reach the person in their help assistant ("Your questions"), and as a notification where their
// pages have the bell (not a provider portal without an organisation); internal notes never do. Status
// changes are audit-logged server-side (platform_support_set_status). The "Unanswered questions & guide
// feedback" tab reads what the assistant records (HelpInsights).
import { Fragment, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, Loading, StatCard, StatGrid, TabStrip, TableEmpty } from "@/components/admin/design";
import { HelpInsights } from "@/components/help/HelpInsights";
import { QueryError } from "@/components/QueryError";
import { dbRpc } from "@/integrations/supabase/db";
import { rpcMessage } from "@/lib/admin-design";
import { replyNotifies } from "@/lib/help/capabilities";

type Status = "open" | "in_progress" | "resolved" | "closed";
type Message = {
  id: string; author_kind: "requester" | "support" | "system"; author_name: string | null; body: string;
  is_internal: boolean; created_at: string;
};
type Ticket = {
  id: string; ref: string; subject: string; description: string | null; status: Status; persona: string;
  requester_name: string | null; requester_org: string | null; requester_email: string | null; assignee_name: string | null;
  /**
   * Sent by an applicant (a member of a firm still being onboarded): requester_org is then the firm's name in
   * their own words, on one line and already quoted and escaped by the server (help_handover). Missing from a
   * server older than round 4, which never marks one.
   */
  requester_applicant?: boolean;
  created_at: string; last_activity_at: string; awaiting_reply: boolean; messages: Message[];
};
type Payload = { counts: { awaiting_reply: number; active: number; resolved: number }; tickets: Ticket[] };
type Filter = "active" | "resolved" | "all";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "active", label: "Open" }, { key: "resolved", label: "Resolved / closed" }, { key: "all", label: "All" },
];
const STATUS_LABEL: Record<Status, string> = { open: "New", in_progress: "In progress", resolved: "Resolved", closed: "Closed" };
const PERSONA_LABEL: Record<string, string> = {
  staff_admin: "Organisation admin", staff_employee: "Organisation staff", plan_manager: "Plan manager",
  support_coordinator: "Support coordinator", provider: "Provider / subcontractor", worker: "Worker",
};
const ERRORS: Record<string, string> = {
  ticket_closed: "This question is closed.", no_change: "Nothing to change.",
  message_required: "Write a reply first.", message_too_long: "Keep replies under 5,000 characters.",
};
/**
 * Who asked, under their name: "<persona> · <organisation>", or for an applicant "<persona> (applicant) ·
 * "<firm name>"" — the firm's name is what they typed when registering, so it is marked as theirs and never
 * reads as a verified organisation (N5). The server quotes it; it is shown as sent, not quoted again.
 */
function requesterLine(t: Pick<Ticket, "persona" | "requester_org" | "requester_applicant">): string {
  const persona = (PERSONA_LABEL[t.persona] ?? t.persona) + (t.requester_applicant ? " (applicant)" : "");
  return t.requester_org ? `${persona} · ${t.requester_org}` : persona;
}
const fmt = (iso: string) => new Date(iso).toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const errorText = (m: string) => ERRORS[m] ?? rpcMessage(m);

/** What a PRTCAS operator can do next with a question, by its status. */
function nextStatuses(s: Status): { status: Status; label: string; variant?: "outline" | "ghost" }[] {
  if (s === "open" || s === "in_progress") return [{ status: "resolved", label: "Mark resolved" }];
  if (s === "resolved") return [{ status: "in_progress", label: "Reopen", variant: "outline" }, { status: "closed", label: "Close", variant: "ghost" }];
  return [];
}

type View = "questions" | "insights";
const VIEWS: { key: View; label: string }[] = [
  { key: "questions", label: "Questions sent to us" }, { key: "insights", label: "Unanswered questions & guide feedback" },
];

export default function SupportInbox() {
  const [params, setParams] = useSearchParams();
  const view: View = params.get("view") === "insights" ? "insights" : "questions";
  const setView = (v: View) => {
    const next = new URLSearchParams(params);
    if (v === "insights") next.set("view", v); else next.delete("view");
    setParams(next, { replace: true });
  };
  return (
    <div className="space-y-5">
      <Helmet><title>Support inbox — ProtectorCare</title></Helmet>
      <ModuleHeader title="Support inbox" description="Questions the help assistant couldn't answer, sent to ProtectorCare by organisation admins, plan managers, support coordinators and providers — and what people asked it that nobody answered." />
      <TabStrip tabs={VIEWS} value={view} onChange={setView} />
      {view === "insights" ? <HelpInsights /> : <SupportQueue />}
    </div>
  );
}

function SupportQueue() {
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<Filter>("active");
  const [openId, setOpenId] = useState<string | null>(params.get("ticket"));
  const [reply, setReply] = useState("");
  const [internal, setInternal] = useState(false);

  const q = useQuery({
    queryKey: ["platform_support_queue", filter],
    queryFn: async () => {
      const { data, error } = await dbRpc<Payload>("platform_support_queue", { _status: filter });
      if (error) throw new Error(rpcMessage(error.message));
      return data as Payload;
    },
    meta: { errorInline: true },
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["platform_support_queue"] });
    qc.invalidateQueries({ queryKey: ["admin_nav_badges"] });
  };

  const post = useMutation({
    mutationFn: async ({ id }: { id: string; persona: string }) => {
      const { error } = await dbRpc("platform_support_post", { _ticket_id: id, _body: reply, _internal: internal });
      if (error) throw new Error(errorText(error.message));
    },
    onSuccess: (_d, { persona }) => {
      // Only promise a notification where their pages show one (W4). The queue doesn't say whether a
      // provider has an organisation, so providers aren't promised one.
      toast.success(internal ? "Internal note added — only PRTCAS sees it."
        : `Reply sent — they'll see it in their help assistant${replyNotifies(persona, null) ? " and get a notification" : ""}.`);
      setReply(""); setInternal(false);
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const setStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: Status }) => {
      const { error } = await dbRpc("platform_support_set_status", { _ticket_id: id, _status: status });
      if (error) throw new Error(errorText(error.message));
      return status;
    },
    onSuccess: (s) => { toast.success(`Marked ${STATUS_LABEL[s].toLowerCase()} — recorded in the audit log.`); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const rows = q.data?.tickets ?? [];

  return (
    <div className="space-y-5">
      {q.isLoading ? <Loading /> : q.isError ? (
        <QueryError what="support questions" error={q.error} onRetry={() => q.refetch()} retrying={q.isFetching} />
      ) : (
        <>
          <StatGrid>
            <StatCard k="Waiting on us" v={q.data!.counts.awaiting_reply} sub="new, or they replied last" />
            <StatCard k="Open" v={q.data!.counts.active} sub="new or in progress" />
            <StatCard k="Resolved" v={q.data!.counts.resolved} sub="resolved or closed" />
          </StatGrid>
          <div className="flex flex-wrap gap-2">
            {FILTERS.map((f) => (
              <button key={f.key} onClick={() => setFilter(f.key)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${filter === f.key ? "bg-primary text-primary-foreground" : "bg-secondary text-secondary-foreground hover:bg-secondary/70"}`}>
                {f.label}
              </button>
            ))}
          </div>
          <DesignTable cols={["Question", "From", "Last activity", "Status", ""]}
            empty={rows.length === 0 ? <TableEmpty>{filter === "active" ? "No open questions." : "No questions here."}</TableEmpty> : null}>
            {rows.map((t) => {
              const open = openId === t.id;
              return (
                <Fragment key={t.id}>
                  <tr>
                    <td>
                      <div className="font-semibold">{t.subject}</div>
                      <div className="text-[11px] text-foreground/60">{t.ref}{t.awaiting_reply ? " · waiting on us" : ""}</div>
                    </td>
                    <td>
                      <div>{t.requester_name ?? "—"}</div>
                      <div className="text-[11px] text-foreground/60">{requesterLine(t)}</div>
                    </td>
                    <td className="whitespace-nowrap">{fmt(t.last_activity_at)}</td>
                    <td><Tag tone={t.awaiting_reply ? "accent" : t.status === "resolved" || t.status === "closed" ? "neutral" : "outline"}>{STATUS_LABEL[t.status] ?? t.status}</Tag></td>
                    <td className="text-right">
                      <Button size="sm" variant="outline" onClick={() => { setOpenId(open ? null : t.id); setReply(""); setInternal(false); }}>{open ? "Close" : "Open"}</Button>
                    </td>
                  </tr>
                  {open && (
                    <tr><td colSpan={5} className="bg-muted/30">
                      <div className="grid gap-3 text-sm sm:grid-cols-2">
                        <p><span className="text-muted-foreground">Email: </span>{t.requester_email ? <a className="text-primary hover:underline" href={`mailto:${t.requester_email}`}>{t.requester_email}</a> : "—"}</p>
                        <p><span className="text-muted-foreground">Handled by: </span>{t.assignee_name ?? "nobody yet"}</p>
                      </div>
                      {t.description && (
                        <div className="mt-3">
                          <p className="text-xs font-medium text-muted-foreground">What they sent (from the help assistant, redacted)</p>
                          <p className="mt-1 whitespace-pre-wrap break-words rounded border border-border bg-background p-2 text-sm">{t.description}</p>
                        </div>
                      )}
                      {t.messages.length > 0 && (
                        <ul className="mt-3 space-y-1.5 text-sm" aria-label="Messages">
                          {t.messages.map((m) => (
                            <li key={m.id} className="border-l-2 border-border pl-2">
                              <span className="text-xs text-muted-foreground">
                                {fmt(m.created_at)} · {m.author_kind === "requester" ? (t.requester_name ?? "They") : (m.author_name ?? "PRTCAS")}
                              </span>
                              {m.is_internal && <Tag tone="outline" className="ml-2">Internal</Tag>}
                              <br /><span className="whitespace-pre-wrap break-words">{m.body}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {t.status !== "closed" && (
                        <div className="mt-3 space-y-2">
                          <Textarea rows={3} value={reply} onChange={(e) => setReply(e.target.value)} maxLength={5000}
                            placeholder={internal ? "Internal note — only PRTCAS sees it" : "Reply — they'll see it in their help assistant"} aria-label="Reply" />
                          <label className="flex items-center gap-2 text-xs text-muted-foreground">
                            <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
                            Internal note (not sent to them)
                          </label>
                          <div className="flex flex-wrap gap-2">
                            <Button size="sm" disabled={!reply.trim() || post.isPending} onClick={() => post.mutate({ id: t.id, persona: t.persona })}>
                              {internal ? "Add note" : "Send reply"}
                            </Button>
                            {nextStatuses(t.status).map((a) => (
                              <Button key={a.status} size="sm" variant={a.variant ?? "outline"} disabled={setStatus.isPending}
                                onClick={() => setStatus.mutate({ id: t.id, status: a.status })}>{a.label}</Button>
                            ))}
                          </div>
                        </div>
                      )}
                    </td></tr>
                  )}
                </Fragment>
              );
            })}
          </DesignTable>
        </>
      )}
    </div>
  );
}
