import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { Plus, Send, FlaskConical, CalendarClock, Undo2, FileText, Pencil, Trash2, Loader2, Info, Lock, AlertTriangle, RefreshCw } from "lucide-react";
import { ModuleHeader } from "@/components/ModuleHeader";
import { QueryError } from "@/components/QueryError";
import { EmptyState } from "@/components/EmptyState";
import {
  AUDIENCE_OPTIONS, EMAIL_NOT_SET_UP, STATE_LABEL, STATUS_LABEL, campaignError, deliveryReadiness, deliverySummary, isEditable,
  localInputToIso, sendBlockedReason, sendNowMessage, testSendMessage,
  type AudienceCounts, type CampaignAudience, type CampaignReport, type DeliveryReadiness, type EmailCampaign,
} from "@/lib/email-campaigns";
import { useEmailDomainConfig } from "@/hooks/use-email-domain";

const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  draft: "secondary", scheduled: "outline", sent: "default", cancelled: "secondary", failed: "destructive",
};

interface Draft { id: string | null; name: string; subject: string; body_html: string; audiences: CampaignAudience[] }
const EMPTY_DRAFT: Draft = { id: null, name: "", subject: "", body_html: "", audiences: [] };

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(fn, args);
  if (error) throw new Error(campaignError(error.message));
  return data as T;
}

function fmt(ts: string | null): string {
  return ts ? new Date(ts).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" }) : "—";
}

export default function EmailMarketing() {
  const { tenantId, hasRole } = useAuth();
  const canManage = hasRole("company_admin") || hasRole("manager");
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmSend, setConfirmSend] = useState<EmailCampaign | null>(null);
  const [scheduling, setScheduling] = useState<EmailCampaign | null>(null);
  const [scheduleAt, setScheduleAt] = useState("");
  const [reportFor, setReportFor] = useState<EmailCampaign | null>(null);
  const [deleting, setDeleting] = useState<EmailCampaign | null>(null);
  // Is outbound email set up at all? (The same check Settings → Email domain shows.) Without it nothing
  // is delivered, so sending is refused here rather than reported as queued (E2E #11).
  const emailConfig = useEmailDomainConfig({ enabled: !!tenantId && canManage });
  const readiness: DeliveryReadiness = deliveryReadiness(emailConfig);
  const blocked = sendBlockedReason(readiness);
  // A test send goes straight out (no confirm step), so it also waits for the check to answer — the
  // Send now confirm dialog does the same.
  const testBlocked = blocked ?? (readiness === "checking" ? "Checking that outbound email is set up…" : null);

  const campaignsQ = useQuery({
    queryKey: ["email_campaigns", tenantId],
    queryFn: () => rpc<EmailCampaign[]>("email_campaign_list"),
    enabled: !!tenantId && canManage,
    meta: { errorInline: true },
    // Delivery state moves as the queue drains.
    refetchInterval: (q) => ((q.state.data ?? []).some((c) => (c.delivery?.pending ?? 0) > 0) ? 15000 : false),
  });
  const campaigns = useMemo(() => campaignsQ.data ?? [], [campaignsQ.data]);

  const invalidate = () => qc.invalidateQueries({ queryKey: ["email_campaigns"] });

  const save = useMutation({
    mutationFn: (d: Draft) => rpc<string>("email_campaign_save", {
      p_id: d.id, p_name: d.name, p_subject: d.subject, p_body_html: d.body_html, p_audiences: d.audiences,
    }),
    onSuccess: () => { invalidate(); setDraft(null); toast.success("Campaign saved as a draft"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const sendNow = useMutation({
    mutationFn: (c: EmailCampaign) => rpc<{ queued: number; suppressed: number }>("email_campaign_send_now", { p_id: c.id }),
    onSuccess: (r) => {
      invalidate(); setConfirmSend(null);
      const m = sendNowMessage(r, readiness);
      if (m.tone === "success") toast.success(m.text); else toast.warning(m.text, { duration: 10000 });
    },
    onError: (e: Error) => { setConfirmSend(null); toast.error(e.message); },
  });

  const sendTest = useMutation({
    mutationFn: (c: EmailCampaign) => rpc<{ to: string }>("email_campaign_send_test", { p_id: c.id }),
    onSuccess: (r) => {
      invalidate();
      const m = testSendMessage(r.to, readiness);
      if (m.tone === "success") toast.success(m.text); else toast.warning(m.text, { duration: 10000 });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const schedule = useMutation({
    mutationFn: (v: { c: EmailCampaign; at: string }) => rpc("email_campaign_schedule", { p_id: v.c.id, p_send_at: v.at }),
    onSuccess: () => { invalidate(); setScheduling(null); toast.success("Campaign scheduled"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const unschedule = useMutation({
    mutationFn: (c: EmailCampaign) => rpc("email_campaign_unschedule", { p_id: c.id }),
    onSuccess: () => { invalidate(); toast.success("Back to draft — it will not send"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    mutationFn: (c: EmailCampaign) => rpc("email_campaign_delete", { p_id: c.id }),
    onSuccess: () => { invalidate(); setDeleting(null); toast.success("Campaign moved to the recycle bin"); },
    onError: (e: Error) => { setDeleting(null); toast.error(e.message); },
  });

  const sentCount = campaigns.filter((c) => c.status === "sent").length;
  const delivered = campaigns.reduce((a, c) => a + (c.delivery?.sent ?? 0), 0);

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="email-marketing"
        title="Email Campaigns"
        description="Email campaigns for participants, families and referral partners"
        actions={canManage ? <Button onClick={() => setDraft({ ...EMPTY_DRAFT })}><Plus className="mr-2 h-4 w-4" />New campaign</Button> : undefined}
      />

      {!canManage ? (
        <Alert>
          <Lock className="h-4 w-4" />
          <AlertTitle>Admins and managers only</AlertTitle>
          <AlertDescription>Only your organisation&apos;s company admins and managers can create and send email campaigns.</AlertDescription>
        </Alert>
      ) : (
        <>
          <Alert>
            <Info className="h-4 w-4" />
            <AlertTitle>How sending works</AlertTitle>
            <AlertDescription>
              Campaigns send from your organisation&apos;s verified domain (<Link to="/settings/email-domain" className="underline underline-offset-2">Settings → Email domain</Link>), or from the ProtectorCare address until one is verified.
              Every email names your organisation and carries an unsubscribe link; anyone who unsubscribed, bounced or complained is skipped.
              If your domain is paused for a deliverability review, campaign mail is held until a platform admin releases it.
            </AlertDescription>
          </Alert>

          {readiness === "not_configured" && (
            <Alert variant="destructive" data-testid="campaign-email-not-set-up">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Email isn&apos;t being delivered</AlertTitle>
              <AlertDescription>
                {EMAIL_NOT_SET_UP} Sending and test sends are switched off here until it is. This is a platform setting — contact ProtectorCare support.
              </AlertDescription>
            </Alert>
          )}
          {readiness === "unknown" && (
            <Alert data-testid="campaign-email-unchecked">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Couldn&apos;t check whether email is being delivered</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span>{(emailConfig.error as Error | null)?.message ?? "The email configuration check failed."} You can still send, but check each campaign&apos;s Delivery column before relying on it.</span>
                <Button size="sm" variant="outline" onClick={() => emailConfig.refetch()} disabled={emailConfig.isFetching}>
                  <RefreshCw className={`mr-1 h-3.5 w-3.5 ${emailConfig.isFetching ? "animate-spin" : ""}`} />Check again
                </Button>
              </AlertDescription>
            </Alert>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <Card><CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">Campaigns</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{campaignsQ.isSuccess ? campaigns.length : "—"}</p></CardContent></Card>
            <Card><CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">Sent</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{campaignsQ.isSuccess ? sentCount : "—"}</p></CardContent></Card>
            <Card><CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">Emails delivered to mail servers</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{campaignsQ.isSuccess ? delivered : "—"}</p></CardContent></Card>
          </div>

          <Card>
            <CardContent className="p-0">
              {campaignsQ.isError ? (
                <div className="p-4"><QueryError what="campaigns" error={campaignsQ.error} onRetry={() => campaignsQ.refetch()} retrying={campaignsQ.isFetching} /></div>
              ) : campaignsQ.isLoading ? (
                <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>
              ) : campaigns.length === 0 ? (
                <EmptyState icon={Send} title="No campaigns yet" description="Write a campaign, send yourself a test, then send it or schedule it." actionLabel="New campaign" onAction={() => setDraft({ ...EMPTY_DRAFT })} />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Campaign</TableHead><TableHead>Audience</TableHead><TableHead>Status</TableHead>
                      <TableHead>Delivery</TableHead><TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {campaigns.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell>
                          <div className="font-medium">{c.name}</div>
                          <div className="text-xs text-muted-foreground">{c.subject || "No subject yet"}</div>
                          {c.test_sent_at && <div className="text-xs text-muted-foreground">Test sent to {c.test_sent_to} · {fmt(c.test_sent_at)}</div>}
                        </TableCell>
                        <TableCell className="text-sm">{c.audiences.length ? c.audiences.map((a) => AUDIENCE_OPTIONS.find((o) => o.value === a)?.label ?? a).join(", ") : "—"}</TableCell>
                        <TableCell>
                          <Badge variant={STATUS_VARIANT[c.status]}>{STATUS_LABEL[c.status]}</Badge>
                          {c.status === "scheduled" && <div className="mt-1 text-xs text-muted-foreground">{fmt(c.scheduled_at)}</div>}
                          {c.status === "sent" && <div className="mt-1 text-xs text-muted-foreground">{fmt(c.sent_at)}</div>}
                          {c.status === "failed" && c.last_error && <div className="mt-1 max-w-[220px] text-xs text-destructive">{campaignError(c.last_error)}</div>}
                        </TableCell>
                        <TableCell className="text-sm">{deliverySummary(c.delivery, readiness)}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap justify-end gap-1">
                            {isEditable(c.status) && (
                              <>
                                <Button size="sm" variant="ghost" onClick={() => setDraft({ id: c.id, name: c.name, subject: c.subject ?? "", body_html: c.body_html ?? "", audiences: c.audiences })}><Pencil className="mr-1 h-3.5 w-3.5" />Edit</Button>
                                <Button size="sm" variant="ghost" disabled={sendTest.isPending || !!testBlocked} title={testBlocked ?? undefined} onClick={() => sendTest.mutate(c)}><FlaskConical className="mr-1 h-3.5 w-3.5" />Test to me</Button>
                                <Button size="sm" variant="ghost" onClick={() => { setScheduling(c); setScheduleAt(""); }}><CalendarClock className="mr-1 h-3.5 w-3.5" />Schedule</Button>
                                <Button size="sm" disabled={!!blocked} title={blocked ?? undefined} onClick={() => setConfirmSend(c)}><Send className="mr-1 h-3.5 w-3.5" />Send now</Button>
                              </>
                            )}
                            {c.status === "scheduled" && (
                              <Button size="sm" variant="outline" disabled={unschedule.isPending} onClick={() => unschedule.mutate(c)}><Undo2 className="mr-1 h-3.5 w-3.5" />Unschedule</Button>
                            )}
                            {(c.status === "sent" || c.delivery) && (
                              <Button size="sm" variant="ghost" onClick={() => setReportFor(c)}><FileText className="mr-1 h-3.5 w-3.5" />Send log</Button>
                            )}
                            {c.status !== "sent" && (
                              <Button size="sm" variant="ghost" aria-label={`Delete ${c.name}`} onClick={() => setDeleting(c)}><Trash2 className="h-3.5 w-3.5" /></Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}

      {draft && <CampaignEditor draft={draft} onChange={setDraft} onClose={() => setDraft(null)} onSave={() => save.mutate(draft)} saving={save.isPending} />}

      <SendConfirm campaign={confirmSend} readiness={readiness} onCancel={() => setConfirmSend(null)} onConfirm={(c) => sendNow.mutate(c)} sending={sendNow.isPending} />

      <Dialog open={!!scheduling} onOpenChange={(o) => !o && setScheduling(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Schedule “{scheduling?.name}”</DialogTitle>
            <DialogDescription>It sends to the audience as it stands at that time. Times are in your local time zone.</DialogDescription>
          </DialogHeader>
          {readiness === "not_configured" && (
            <p className="text-sm text-destructive" data-testid="schedule-email-not-set-up">
              Email isn&apos;t set up for this platform yet. If it still isn&apos;t when this campaign is due, nothing will be delivered.
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor="schedule-at">Send at</Label>
            <Input id="schedule-at" type="datetime-local" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setScheduling(null)}>Cancel</Button>
            <Button
              disabled={schedule.isPending || !localInputToIso(scheduleAt)}
              onClick={() => { const at = localInputToIso(scheduleAt); if (scheduling && at) schedule.mutate({ c: scheduling, at }); }}
            >
              {schedule.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Schedule
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {reportFor && <SendLog campaign={reportFor} readiness={readiness} onClose={() => setReportFor(null)} />}

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleting?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>It moves to the recycle bin. A scheduled campaign is cancelled and will not send.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); if (deleting) remove.mutate(deleting); }}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function useAudience(audiences: CampaignAudience[], enabled: boolean) {
  const key = [...audiences].sort();
  return useQuery({
    queryKey: ["email_campaign_audience", key],
    queryFn: () => rpc<AudienceCounts>("email_campaign_audience", { p_audiences: key }),
    enabled: enabled && key.length > 0,
  });
}

function AudienceLine({ audiences }: { audiences: CampaignAudience[] }) {
  const q = useAudience(audiences, true);
  if (audiences.length === 0) return <p className="text-xs text-muted-foreground">Choose at least one audience.</p>;
  if (q.isError) return <p className="text-xs text-destructive">Couldn&apos;t count the audience: {(q.error as Error).message}</p>;
  if (!q.data) return <p className="text-xs text-muted-foreground">Counting…</p>;
  return (
    <p className="text-xs text-muted-foreground">
      <span className="font-medium text-foreground">{q.data.deliverable}</span> will receive it
      {q.data.suppressed > 0 && <> · {q.data.suppressed} skipped (unsubscribed or bounced)</>}
      {q.data.unique < q.data.clients + q.data.partners + q.data.leads && <> · duplicates counted once</>}
    </p>
  );
}

function CampaignEditor({ draft, onChange, onClose, onSave, saving }: {
  draft: Draft; onChange: (d: Draft) => void; onClose: () => void; onSave: () => void; saving: boolean;
}) {
  const toggle = (a: CampaignAudience, on: boolean) =>
    onChange({ ...draft, audiences: on ? [...new Set([...draft.audiences, a])] : draft.audiences.filter((x) => x !== a) });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{draft.id ? "Edit campaign" : "New campaign"}</DialogTitle>
          <DialogDescription>Saved as a draft. Send yourself a test before sending it to everyone.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2"><Label htmlFor="ec-name">Campaign name</Label><Input id="ec-name" value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} /></div>
          <div className="space-y-2"><Label htmlFor="ec-subject">Subject</Label><Input id="ec-subject" value={draft.subject} onChange={(e) => onChange({ ...draft, subject: e.target.value })} /></div>
          <div className="space-y-2">
            <Label htmlFor="ec-body">Email body (HTML)</Label>
            <Textarea id="ec-body" rows={8} value={draft.body_html} onChange={(e) => onChange({ ...draft, body_html: e.target.value })} />
            <p className="text-xs text-muted-foreground">Your organisation&apos;s name and an unsubscribe link are added at the bottom of every email.</p>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Send to</legend>
            {AUDIENCE_OPTIONS.map((o) => (
              <label key={o.value} className="flex items-start gap-2 text-sm">
                <Checkbox checked={draft.audiences.includes(o.value)} onCheckedChange={(v) => toggle(o.value, v === true)} aria-label={o.label} />
                <span><span className="font-medium">{o.label}</span> <span className="text-muted-foreground">— {o.hint}</span></span>
              </label>
            ))}
            <AudienceLine audiences={draft.audiences} />
          </fieldset>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={onSave} disabled={saving || !draft.name.trim()}>{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save draft</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SendConfirm({ campaign, readiness, onCancel, onConfirm, sending }: {
  campaign: EmailCampaign | null; readiness: DeliveryReadiness; onCancel: () => void; onConfirm: (c: EmailCampaign) => void; sending: boolean;
}) {
  const q = useAudience(campaign?.audiences ?? [], !!campaign);
  const blocked = sendBlockedReason(readiness);
  return (
    <AlertDialog open={!!campaign} onOpenChange={(o) => !o && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Send “{campaign?.name}” now?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm">
              {campaign && campaign.audiences.length === 0 ? <p>Choose an audience first (Edit).</p>
                : q.isError ? <p className="text-destructive">Couldn&apos;t count the audience: {(q.error as Error).message}</p>
                : !q.data ? <p>Counting recipients…</p>
                : <p>This queues <span className="font-medium text-foreground">{q.data.deliverable}</span> email{q.data.deliverable === 1 ? "" : "s"}{q.data.suppressed ? ` (${q.data.suppressed} unsubscribed or bounced addresses are skipped)` : ""}. It can&apos;t be undone.</p>}
              {!campaign?.test_sent_at && <p>You haven&apos;t sent yourself a test of this campaign.</p>}
              {blocked && <p className="text-destructive">{blocked}</p>}
              {readiness === "checking" && <p>Checking that outbound email is set up…</p>}
              {readiness === "unknown" && <p className="text-warning-emphasis">Couldn&apos;t confirm that outbound email is set up — the mail may not be delivered.</p>}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={sending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={sending || !q.data || q.data.deliverable === 0 || !!blocked || readiness === "checking"}
            onClick={(e) => { e.preventDefault(); if (campaign) onConfirm(campaign); }}
          >
            {sending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Send now
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function SendLog({ campaign, readiness, onClose }: { campaign: EmailCampaign; readiness: DeliveryReadiness; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["email_campaign_report", campaign.id],
    queryFn: () => rpc<CampaignReport>("email_campaign_report", { p_id: campaign.id }),
    meta: { errorInline: true },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Send log — {campaign.name}</DialogTitle>
          <DialogDescription>{q.data ? deliverySummary(q.data.counts, readiness) : "What happened to each email, from the email queue's log."}</DialogDescription>
        </DialogHeader>
        {q.isError ? <QueryError compact what="the send log" error={q.error} onRetry={() => q.refetch()} retrying={q.isFetching} />
          : !q.data ? <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
          : q.data.recipients.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">Nothing has been sent for this campaign.</p>
          : (
            <div className="max-h-[420px] overflow-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Recipient</TableHead><TableHead>From</TableHead><TableHead>State</TableHead><TableHead>Updated</TableHead></TableRow></TableHeader>
                <TableBody>
                  {q.data.recipients.map((r) => (
                    <TableRow key={`${r.email}-${r.created_at}`}>
                      <TableCell className="text-sm">{r.email}{r.is_test && <Badge variant="outline" className="ml-2 text-xs">Test</Badge>}</TableCell>
                      <TableCell className="text-sm capitalize">{r.source}</TableCell>
                      <TableCell className="text-sm">{r.state ? STATE_LABEL[r.state] : "Waiting in queue"}{r.detail && <div className="text-xs text-muted-foreground">{r.detail}</div>}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{fmt(r.updated_at ?? r.created_at)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {q.data.total > q.data.recipients.length && <p className="mt-2 text-xs text-muted-foreground">Showing the latest {q.data.recipients.length} of {q.data.total}.</p>}
            </div>
          )}
      </DialogContent>
    </Dialog>
  );
}
