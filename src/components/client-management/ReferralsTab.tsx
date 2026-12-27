import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { History, Loader2, Plus } from "lucide-react";
import { reportSaveError } from "@/lib/form-feedback";
import { LIST_MAX_ROWS, fetchAllById, retryUnlessTooManyRows } from "@/lib/paged-query";
import { FUNDING, FUNDING_LABEL, SERVICE_LABEL, WAITLIST_SERVICES, type Funding, type WaitlistService } from "@/lib/waitlist";
import {
  CONTACT_METHODS, CONTACT_METHOD_LABEL, DECLINE_REASON_LABEL, LOGGED_SOURCES, REFERRAL_EVENT_LABEL, STAFF_DECLINE_REASONS,
  REFERRAL_STATUS_LABEL, SOURCE_LABEL, fmtDay, pct, referralProblems, reportPeriod, sortReferrals, timerState,
  type ContactMethod, type DeclineReason, type FirstContactReport, type Referral, type ReferralSource, type TimerTone,
} from "@/lib/referrals";

/**
 * Referrals (R03): every referral the organisation receives, and the 3-business-day first-contact timer.
 *
 * The rules live in the database (20261225094100_referral_first_contact_timer.sql): web-form referrals arrive by
 * themselves, the due day is 3 business days after the day of arrival (the state's public holidays skipped), the first
 * contact or a decline before contact stops the timer, only staff write, the history only grows, and the daily job
 * tells the managers on the due day and when a referral is overdue. This screen offers what the caller may do; a
 * refusal is the database's sentence.
 */

const localToday = () => new Date().toLocaleDateString("en-CA");
const fmtStamp = (ts: string) => new Date(ts).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
/** A datetime-local value (yyyy-mm-ddThh:mm) for now. */
const nowLocal = () => { const d = new Date(); d.setSeconds(0, 0); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

const TONE_CLASS: Record<TimerTone, string> = {
  overdue: "bg-red-100 text-red-900 border-red-300", due: "bg-amber-100 text-amber-900 border-amber-300", waiting: "",
  on_time: "bg-emerald-50 text-emerald-900 border-emerald-300", late: "bg-orange-50 text-orange-900 border-orange-300",
  none: "text-muted-foreground",
};

interface Form {
  id: string | null; source: ReferralSource | ""; received_at: string; referrer_name: string; referrer_org: string;
  referrer_phone: string; referrer_email: string; person_name: string; person_phone: string; person_email: string;
  contact_preferences: string; funding: Funding; services: WaitlistService[]; suburb: string; postcode: string; notes: string;
}
const blank = (): Form => ({
  id: null, source: "", received_at: nowLocal(), referrer_name: "", referrer_org: "", referrer_phone: "", referrer_email: "",
  person_name: "", person_phone: "", person_email: "", contact_preferences: "", funding: "unknown", services: [], suburb: "",
  postcode: "", notes: "",
});
const toForm = (r: Referral): Form => ({
  id: r.id, source: r.source, received_at: "", referrer_name: r.referrer_name ?? "", referrer_org: r.referrer_org ?? "",
  referrer_phone: r.referrer_phone ?? "", referrer_email: r.referrer_email ?? "", person_name: r.person_name,
  person_phone: r.person_phone ?? "", person_email: r.person_email ?? "", contact_preferences: r.contact_preferences ?? "",
  funding: (r.funding as Funding) ?? "unknown", services: r.services as WaitlistService[], suburb: r.suburb ?? "",
  postcode: r.postcode ?? "", notes: r.notes ?? "",
});

type View = "waiting" | "contacted" | "decided" | "all";
type Period = "this_month" | "last_month" | "last_90";
type Decision = { r: Referral; outcome: "accepted" | "declined" | "withdrawn"; reason: DeclineReason | ""; note: string; link: string };

export default function ReferralsTab() {
  const { tenantId, hasRole } = useAuth();
  const qc = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const canWrite = (hasRole("manager") || hasRole("company_admin") || hasRole("platform_admin")) && !hasRole("auditor");

  const [view, setView] = useState<View>("waiting");
  const [period, setPeriod] = useState<Period>("this_month");
  const [form, setForm] = useState<Form | null>(null);
  const [contact, setContact] = useState<{ r: Referral; at: string; method: ContactMethod | ""; note: string } | null>(null);
  const [deciding, setDeciding] = useState<Decision | null>(null);
  const [reopening, setReopening] = useState<{ r: Referral; note: string } | null>(null);
  const [historyOf, setHistoryOf] = useState<Referral | null>(null);

  // every referral still open (read past the data API's row cap, up to LIST_MAX_ROWS), and the latest 500 decided ones
  const { data: list, isLoading, isError: listFailed } = useQuery({
    queryKey: ["referrals", tenantId],
    enabled: !!tenantId,
    meta: { errorInline: true },
    retry: retryUnlessTooManyRows,
    queryFn: async () => {
      const [open, decided] = await Promise.all([
        fetchAllById<Referral>(() => dbUntyped.from("client_referrals").select("*").in("status", ["new", "contacted"]),
          { max: LIST_MAX_ROWS, overMax: "truncate" }),
        dbUntyped.from("client_referrals").select("*").in("status", ["accepted", "declined", "withdrawn"]).order("received_at", { ascending: false }).limit(500),
      ]);
      if (decided.error) throw decided.error;
      return { rows: [...open.rows, ...((decided.data ?? []) as Referral[])], truncated: open.truncated };
    },
  });
  const rows = useMemo(() => list?.rows ?? [], [list]);

  // an alert's link (?referral=) opens that referral's history once per navigation, also when this tab is already open
  const handledLink = useRef<string | null>(null);
  useEffect(() => {
    const id = new URLSearchParams(location.search).get("referral");
    if (!id || handledLink.current === location.key) return;
    const r = rows.find((x) => x.id === id);
    if (r) {
      handledLink.current = location.key; setHistoryOf(r); setView("all");
      const p = new URLSearchParams(location.search); p.delete("referral");
      navigate({ pathname: location.pathname, search: p.toString() ? `?${p}` : "" }, { replace: true });
    }
  }, [location.key, location.search, location.pathname, rows, navigate]);

  // the organisation's today (the report says it; the browser's day until then), not the browser's
  const [orgToday, setOrgToday] = useState<string | null>(null);
  const today = orgToday ?? localToday();
  const range = reportPeriod(period, today);
  const { data: report, isError: reportFailed } = useQuery({
    queryKey: ["referral-report", tenantId, range.from, range.to],
    enabled: !!tenantId,
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbRpc<FirstContactReport>("referral_first_contact_report", { _from: range.from, _to: range.to });
      if (error) throw error;
      return data as FirstContactReport;
    },
  });
  useEffect(() => { if (report?.today && report.today !== orgToday) setOrgToday(report.today); }, [report?.today, orgToday]);

  const { data: targets, isError: targetsFailed } = useQuery({
    queryKey: ["referral-targets", tenantId],
    enabled: !!tenantId && deciding?.outcome === "accepted",
    queryFn: async () => {
      const [{ data: cs, error: ce }, { data: ws, error: we }] = await Promise.all([
        supabase.from("clients").select("id, name").eq("tenant_id", tenantId!).is("deleted_at", null).order("name").limit(2000),
        dbUntyped.from("client_waitlist").select("id, person_name, status").in("status", ["waiting", "offered"]).order("person_name").limit(2000),
      ]);
      if (ce) throw ce;
      if (we) throw we;
      return {
        clients: (cs ?? []) as { id: string; name: string }[],
        waitlist: (ws ?? []) as { id: string; person_name: string }[],
      };
    },
  });

  const { data: events = [] } = useQuery({
    queryKey: ["referral-events", historyOf?.id],
    enabled: !!historyOf,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("client_referral_events").select("*").eq("referral_id", historyOf!.id).order("created_at");
      if (error) throw error;
      const list = (data ?? []) as { id: string; kind: string; note: string | null; contact_method: ContactMethod | null; contacted_at: string | null;
        decline_reason: DeclineReason | null; client_id: string | null; waitlist_id: string | null; created_by: string | null; created_at: string; backdated?: boolean }[];
      const ids = [...new Set(list.map((x) => x.created_by).filter(Boolean))] as string[];
      const names: Record<string, string> = {};
      if (ids.length) {
        const { data: ps, error: pe } = await supabase.from("profiles").select("id, full_name").in("id", ids);
        if (pe) throw pe;
        for (const p of ps ?? []) names[p.id] = p.full_name ?? "Staff";
      }
      return list.map((x) => ({ ...x, who: x.created_by ? names[x.created_by] ?? "Staff" : "Web form" }));
    },
  });

  const shown = useMemo(() => sortReferrals(rows.filter((r) => view === "all"
    || (view === "waiting" ? r.status === "new" : view === "contacted" ? r.status === "contacted" : r.status !== "new" && r.status !== "contacted"))),
  [rows, view]);
  const waitingCount = rows.filter((r) => r.status === "new").length;
  const overdueCount = rows.filter((r) => r.status === "new" && r.due_on < today).length;

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["referrals"] }); qc.invalidateQueries({ queryKey: ["referral-events"] });
    qc.invalidateQueries({ queryKey: ["referral-report"] });
  };

  const save = useMutation({
    mutationFn: async (f: Form) => {
      const fields: Record<string, unknown> = {
        referrer_name: f.referrer_name || null, referrer_org: f.referrer_org || null, referrer_phone: f.referrer_phone || null,
        referrer_email: f.referrer_email || null, person_name: f.person_name, person_phone: f.person_phone || null,
        person_email: f.person_email || null, contact_preferences: f.contact_preferences || null, funding: f.funding,
        services: f.services, suburb: f.suburb || null, postcode: f.postcode || null, notes: f.notes || null,
      };
      if (!f.id) { fields.source = f.source; fields.received_at = f.received_at ? new Date(f.received_at).toISOString() : null; }
      const { error } = await dbRpc("referral_save", { _id: f.id, _fields: fields });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Referral saved"); setForm(null); },
    onError: (e) => reportSaveError(e, { entity: "referral", verb: "save" }),
    onSettled: invalidate,
  });
  const recordContact = useMutation({
    mutationFn: async (c: { r: Referral; at: string; method: ContactMethod | ""; note: string }) => {
      const { error } = await dbRpc("referral_record_contact", {
        _id: c.r.id, _contacted_at: c.at ? new Date(c.at).toISOString() : null, _method: c.method || null, _note: c.note,
      });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Contact recorded"); setContact(null); },
    onError: (e) => reportSaveError(e, { entity: "contact", verb: "record" }),
    onSettled: invalidate,
  });
  const decide = useMutation({
    mutationFn: async (d: Decision) => {
      const [kind, id] = d.link.split(":");
      const { error } = await dbRpc("referral_decide", {
        _id: d.r.id, _outcome: d.outcome, _decline_reason: d.outcome === "declined" ? d.reason || null : null, _note: d.note || null,
        _client_id: d.outcome === "accepted" && kind === "client" ? id : null,
        _waitlist_id: d.outcome === "accepted" && kind === "waitlist" ? id : null,
      });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Referral updated"); setDeciding(null); },
    onError: (e) => reportSaveError(e, { entity: "referral", verb: "update" }),
    onSettled: invalidate,
  });
  const reopen = useMutation({
    mutationFn: async (v: { r: Referral; note: string }) => {
      const { error } = await dbRpc("referral_reopen", { _id: v.r.id, _note: v.note });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Referral reopened"); setReopening(null); },
    onError: (e) => reportSaveError(e, { entity: "referral", verb: "reopen" }),
    onSettled: invalidate,
  });

  const formProblems = form ? referralProblems(form, new Date()) : [];
  const decisionReady = !!deciding && (deciding.outcome === "accepted" ? !!deciding.link
    : deciding.outcome === "declined" ? !!deciding.reason && (deciding.reason !== "other" || deciding.note.trim().length >= 3)
    : deciding.note.trim().length >= 3);
  const t = report?.totals;

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        Contact a referred person, or decline the referral, within 3 business days of it arriving. Keep to how they asked to be contacted.
      </p>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-3 pb-2">
          <CardTitle className="text-base">First contact within 3 business days</CardTitle>
          <div className="space-y-1">
            <Label htmlFor="rf-period">Period</Label>
            <Select value={period} onValueChange={(v) => setPeriod(v as Period)}>
              <SelectTrigger id="rf-period" className="w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="this_month">This month</SelectItem>
                <SelectItem value="last_month">Last month</SelectItem>
                <SelectItem value="last_90">Last 90 days</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          {reportFailed ? <p role="alert" className="text-sm text-destructive">The report could not be loaded. Try again shortly.</p>
            : !t ? <div className="flex justify-center py-4" role="status" aria-label="Loading the report"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : (
            <div className="space-y-3">
              <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4" aria-label="Referral totals">
                <div><dt className="text-muted-foreground">Received</dt><dd className="text-lg font-semibold">{t.received}</dd></div>
                <div><dt className="text-muted-foreground">Answered on time</dt><dd className="text-lg font-semibold">{pct(t.on_time_rate)}</dd></div>
                <div><dt className="text-muted-foreground">Late or missed</dt><dd className="text-lg font-semibold">{t.contacted_late + t.declined_late + t.open_overdue + t.withdrawn_after_due}</dd></div>
                <div><dt className="text-muted-foreground">Median business days to answer</dt><dd className="text-lg font-semibold">{t.median_business_days ?? "-"}</dd></div>
              </dl>
              <p className="text-xs text-muted-foreground">
                Contacted on time {t.contacted_on_time}, late {t.contacted_late}; declined on time {t.declined_on_time}, late {t.declined_late};
                withdrawn before the due day {t.withdrawn_before_contact}, after it with no contact {t.withdrawn_after_due}; waiting {t.open_in_time},
                overdue {t.open_overdue}. Rejected in the Submissions Inbox (not counted): {t.rejected_in_inbox}. The median counts business
                days from arrival to the first contact or decline.
              </p>
              {report!.by_source.length > 0 && (
                <Table aria-label="By who referred">
                  <TableHeader><TableRow><TableHead>Referred by</TableHead><TableHead>Received</TableHead><TableHead>On time</TableHead><TableHead>Overdue now</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {report!.by_source.map((s) => (
                      <TableRow key={s.source}><TableCell>{SOURCE_LABEL[s.source] ?? s.source}</TableCell><TableCell>{s.received}</TableCell>
                        <TableCell>{pct(s.on_time_rate)}</TableCell><TableCell>{s.open_overdue}</TableCell></TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor="rf-view">Show</Label>
          <Select value={view} onValueChange={(v) => setView(v as View)}>
            <SelectTrigger id="rf-view" className="w-52"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="waiting">{listFailed ? "Awaiting first contact" : `Awaiting first contact (${waitingCount})`}</SelectItem>
              <SelectItem value="contacted">Contacted, not decided</SelectItem>
              <SelectItem value="decided">Accepted, declined or withdrawn</SelectItem>
              <SelectItem value="all">All referrals</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {overdueCount > 0 && <Badge variant="destructive">{overdueCount} overdue</Badge>}
        {canWrite && <Button onClick={() => setForm(blank())}><Plus className="mr-2 h-4 w-4" />Log a referral</Button>}
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Referrals ({shown.length})</CardTitle></CardHeader>
        <CardContent>
          {list?.truncated && <p className="mb-2 text-xs text-muted-foreground">Showing the first {LIST_MAX_ROWS.toLocaleString("en-AU")} open referrals.</p>}
          {isLoading ? <div className="flex justify-center py-8" role="status" aria-label="Loading referrals"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
            : listFailed ? <p role="alert" className="text-sm text-destructive">The referrals could not be loaded. Try again shortly.</p>
            : shown.length === 0 ? <p className="text-sm text-muted-foreground">No referrals here.</p> : (
            <Table aria-label="Referrals">
              <TableHeader>
                <TableRow>
                  <TableHead>Person</TableHead><TableHead>Referred by</TableHead><TableHead>Arrived</TableHead>
                  <TableHead>First contact</TableHead><TableHead>Status</TableHead><TableHead className="w-0" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((r) => {
                  const timer = timerState(r, today);
                  const open = r.status === "new" || r.status === "contacted";
                  return (
                    <TableRow key={r.id}>
                      <TableCell>
                        <div className="font-medium">{r.person_name}</div>
                        <div className="text-xs text-muted-foreground">{[r.person_phone, r.person_email].filter(Boolean).join(" · ") || "No contact details for the person"}</div>
                        {r.contact_preferences && <div className="text-xs">Contact: {r.contact_preferences}</div>}
                      </TableCell>
                      <TableCell className="text-sm">
                        {SOURCE_LABEL[r.source]}
                        <div className="text-xs text-muted-foreground">{[r.referrer_name, r.referrer_org].filter(Boolean).join(", ")}</div>
                        {r.source === "web_form" && <Link to="/admin/submissions" className="text-xs underline">In the Submissions Inbox</Link>}
                        {r.client_id && r.status !== "accepted" && <div className="text-xs text-muted-foreground">Client record linked</div>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm">{fmtDay(r.received_on)}</TableCell>
                      <TableCell className="whitespace-nowrap text-sm">
                        <Badge variant="outline" className={TONE_CLASS[timer.tone]}>{timer.label}</Badge>
                        {r.first_contact_at && <div className="text-xs text-muted-foreground">{fmtStamp(r.first_contact_at)}{r.first_contact_method ? ` · ${CONTACT_METHOD_LABEL[r.first_contact_method]}` : ""}</div>}
                      </TableCell>
                      <TableCell className="text-sm">
                        {REFERRAL_STATUS_LABEL[r.status]}
                        {r.decline_reason && <div className="text-xs text-muted-foreground">{DECLINE_REASON_LABEL[r.decline_reason].replace(" (say why)", "")}</div>}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap justify-end gap-1">
                          <Button size="sm" variant="ghost" onClick={() => setHistoryOf(r)} aria-label={`History of ${r.person_name}`}><History className="h-4 w-4" /></Button>
                          {canWrite && open && <>
                            <Button size="sm" variant="ghost" aria-label={`Edit the referral of ${r.person_name}`} onClick={() => setForm(toForm(r))}>Edit</Button>
                            <Button size="sm" variant="ghost" aria-label={`${r.status === "new" ? "Record the first contact with" : "Record a contact with"} ${r.person_name}`}
                              onClick={() => setContact({ r, at: nowLocal(), method: "", note: "" })}>
                              {r.status === "new" ? "First contact" : "Contact"}
                            </Button>
                            {r.status === "contacted" && <Button size="sm" variant="ghost" aria-label={`Accept the referral of ${r.person_name}`}
                              onClick={() => setDeciding({ r, outcome: "accepted", reason: "", note: "", link: r.client_id ? `client:${r.client_id}` : "" })}>Accept</Button>}
                            <Button size="sm" variant="ghost" aria-label={`Decline the referral of ${r.person_name}`}
                              onClick={() => setDeciding({ r, outcome: "declined", reason: "", note: "", link: "" })}>Decline</Button>
                            <Button size="sm" variant="ghost" aria-label={`Record withdrawal of the referral of ${r.person_name}`}
                              onClick={() => setDeciding({ r, outcome: "withdrawn", reason: "", note: "", link: "" })}>Record withdrawal</Button>
                          </>}
                          {canWrite && !open && <Button size="sm" variant="ghost" aria-label={`Reopen the referral of ${r.person_name}`} onClick={() => setReopening({ r, note: "" })}>Reopen</Button>}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* log or edit */}
      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{form?.id ? "Referral" : "Log a referral"}</DialogTitle>
            <DialogDescription>
              {form?.id ? "Who referred the person and when it arrived stay as logged." : "A referral that came by phone, email or letter. The first contact is due 3 business days after the day it arrived."}
            </DialogDescription>
          </DialogHeader>
          {form && (
            <div className="grid gap-3 sm:grid-cols-2">
              {!form.id && <>
                <div className="space-y-1"><Label htmlFor="rf-source">Referred by</Label>
                  <Select value={form.source} onValueChange={(v) => setForm({ ...form, source: v as ReferralSource })}>
                    <SelectTrigger id="rf-source"><SelectValue placeholder="Choose who referred" /></SelectTrigger>
                    <SelectContent>{LOGGED_SOURCES.map((s) => <SelectItem key={s} value={s}>{SOURCE_LABEL[s]}</SelectItem>)}</SelectContent>
                  </Select></div>
                <div className="space-y-1"><Label htmlFor="rf-received">Arrived</Label>
                  <Input id="rf-received" type="datetime-local" max={nowLocal()} value={form.received_at} onChange={(e) => setForm({ ...form, received_at: e.target.value })} /></div>
              </>}
              <div className="space-y-1"><Label htmlFor="rf-ref-name">Referrer's name</Label>
                <Input id="rf-ref-name" value={form.referrer_name} maxLength={200} onChange={(e) => setForm({ ...form, referrer_name: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="rf-ref-org">Referrer's organisation</Label>
                <Input id="rf-ref-org" value={form.referrer_org} maxLength={200} onChange={(e) => setForm({ ...form, referrer_org: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="rf-ref-phone">Referrer's phone</Label>
                <Input id="rf-ref-phone" value={form.referrer_phone} maxLength={40} onChange={(e) => setForm({ ...form, referrer_phone: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="rf-ref-email">Referrer's email</Label>
                <Input id="rf-ref-email" type="email" value={form.referrer_email} maxLength={200} onChange={(e) => setForm({ ...form, referrer_email: e.target.value })} /></div>
              <div className="space-y-1 sm:col-span-2"><Label htmlFor="rf-name">Person referred</Label>
                <Input id="rf-name" value={form.person_name} maxLength={200} onChange={(e) => setForm({ ...form, person_name: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="rf-phone">Their phone</Label>
                <Input id="rf-phone" value={form.person_phone} maxLength={40} onChange={(e) => setForm({ ...form, person_phone: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="rf-email">Their email</Label>
                <Input id="rf-email" type="email" value={form.person_email} maxLength={200} onChange={(e) => setForm({ ...form, person_email: e.target.value })} /></div>
              <div className="space-y-1 sm:col-span-2"><Label htmlFor="rf-prefs">How they want to be contacted</Label>
                <Textarea id="rf-prefs" value={form.contact_preferences} maxLength={1000} placeholder="e.g. Text first; calls after 3pm; through their sister"
                  onChange={(e) => setForm({ ...form, contact_preferences: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="rf-suburb">Suburb</Label>
                <Input id="rf-suburb" value={form.suburb} maxLength={100} onChange={(e) => setForm({ ...form, suburb: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="rf-postcode">Postcode</Label>
                <Input id="rf-postcode" value={form.postcode} inputMode="numeric" maxLength={4} onChange={(e) => setForm({ ...form, postcode: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="rf-funding">Funding</Label>
                <Select value={form.funding} onValueChange={(v) => setForm({ ...form, funding: v as Funding })}>
                  <SelectTrigger id="rf-funding"><SelectValue /></SelectTrigger>
                  <SelectContent>{FUNDING.map((f) => <SelectItem key={f} value={f}>{FUNDING_LABEL[f]}</SelectItem>)}</SelectContent>
                </Select></div>
              <fieldset className="space-y-1 sm:col-span-2"><legend className="text-sm font-medium">Services asked about</legend>
                <div className="flex flex-wrap gap-3">
                  {WAITLIST_SERVICES.map((s) => (
                    <label key={s} className="flex items-center gap-2 text-sm">
                      <Checkbox checked={form.services.includes(s)}
                        onCheckedChange={(c) => setForm({ ...form, services: c ? [...form.services, s] : form.services.filter((x) => x !== s) })} />
                      {SERVICE_LABEL[s]}
                    </label>
                  ))}
                </div></fieldset>
              <div className="space-y-1 sm:col-span-2"><Label htmlFor="rf-notes">Notes</Label>
                <Textarea id="rf-notes" value={form.notes} maxLength={4000} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
              {formProblems.length > 0 && <p aria-live="polite" className="text-sm text-destructive sm:col-span-2">{formProblems.join(" ")}</p>}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
            <Button disabled={!form || formProblems.length > 0 || save.isPending} onClick={() => form && save.mutate(form)}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* contact */}
      <Dialog open={!!contact} onOpenChange={(o) => !o && setContact(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{contact?.r.status === "new" ? "Record the first contact" : "Record a contact"}</DialogTitle>
            <DialogDescription>
              {contact && (contact.r.status === "new" ? `${contact.r.person_name}: first contact due ${fmtDay(contact.r.due_on)}.` : contact.r.person_name)}
              {contact?.r.contact_preferences && ` They asked: ${contact.r.contact_preferences}`}
            </DialogDescription>
          </DialogHeader>
          {contact && (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1"><Label htmlFor="rf-c-at">When</Label>
                  <Input id="rf-c-at" type="datetime-local" max={nowLocal()} value={contact.at} onChange={(e) => setContact({ ...contact, at: e.target.value })} /></div>
                <div className="space-y-1"><Label htmlFor="rf-c-method">How</Label>
                  <Select value={contact.method} onValueChange={(v) => setContact({ ...contact, method: v as ContactMethod })}>
                    <SelectTrigger id="rf-c-method"><SelectValue placeholder="Choose how" /></SelectTrigger>
                    <SelectContent>{CONTACT_METHODS.map((m) => <SelectItem key={m} value={m}>{CONTACT_METHOD_LABEL[m]}</SelectItem>)}</SelectContent>
                  </Select></div>
              </div>
              <div className="space-y-1"><Label htmlFor="rf-c-note">What happened</Label>
                <Textarea id="rf-c-note" value={contact.note} maxLength={2000} placeholder="e.g. Spoke with her, booked a meet-and-greet for Tuesday"
                  onChange={(e) => setContact({ ...contact, note: e.target.value })} /></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setContact(null)}>Cancel</Button>
            <Button disabled={!contact || !contact.method || contact.note.trim().length < 3 || recordContact.isPending}
              onClick={() => contact && recordContact.mutate(contact)}>Record</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* accept, decline, withdrawn */}
      <Dialog open={!!deciding} onOpenChange={(o) => !o && setDeciding(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{deciding?.outcome === "accepted" ? "Accept the referral" : deciding?.outcome === "declined" ? "Decline the referral" : "Referral withdrawn"}</DialogTitle>
            <DialogDescription>
              {deciding?.outcome === "accepted" && "Link the client record or waitlist entry the person became (add the client first under Clients if needed)."}
              {deciding?.outcome === "declined" && "Tell the person or the referrer, and say why. A decline before any contact still answers the referral."}
              {deciding?.outcome === "withdrawn" && "The person or the referrer withdrew it. Say who and how."}
            </DialogDescription>
          </DialogHeader>
          {deciding && (
            <div className="space-y-3">
              {deciding.outcome === "accepted" && targetsFailed && (
                <p role="alert" className="text-sm text-destructive">The clients and waitlist could not be loaded. Try again shortly.</p>
              )}
              {deciding.outcome === "accepted" && (
                <div className="space-y-1"><Label htmlFor="rf-d-link">Became</Label>
                  <Select value={deciding.link} onValueChange={(v) => setDeciding({ ...deciding, link: v })}>
                    <SelectTrigger id="rf-d-link"><SelectValue placeholder="Choose the client or waitlist entry" /></SelectTrigger>
                    <SelectContent>
                      {(targets?.clients ?? []).map((c) => <SelectItem key={c.id} value={`client:${c.id}`}>Client: {c.name}</SelectItem>)}
                      {(targets?.waitlist ?? []).map((w) => <SelectItem key={w.id} value={`waitlist:${w.id}`}>Waitlist: {w.person_name}</SelectItem>)}
                    </SelectContent>
                  </Select></div>
              )}
              {deciding.outcome === "declined" && (
                <div className="space-y-1"><Label htmlFor="rf-d-reason">Why</Label>
                  <Select value={deciding.reason} onValueChange={(v) => setDeciding({ ...deciding, reason: v as DeclineReason })}>
                    <SelectTrigger id="rf-d-reason"><SelectValue placeholder="Choose a reason" /></SelectTrigger>
                    <SelectContent>{STAFF_DECLINE_REASONS.map((x) => <SelectItem key={x} value={x}>{DECLINE_REASON_LABEL[x]}</SelectItem>)}</SelectContent>
                  </Select></div>
              )}
              <div className="space-y-1">
                <Label htmlFor="rf-d-note">{deciding.outcome === "withdrawn" || deciding.reason === "other" ? "Note" : "Note (optional)"}</Label>
                <Input id="rf-d-note" value={deciding.note} maxLength={2000} onChange={(e) => setDeciding({ ...deciding, note: e.target.value })} /></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeciding(null)}>Cancel</Button>
            <Button disabled={!decisionReady || decide.isPending} onClick={() => deciding && decide.mutate(deciding)}>
              {deciding?.outcome === "accepted" ? "Accept" : deciding?.outcome === "declined" ? "Decline" : "Record"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* reopen */}
      <Dialog open={!!reopening} onOpenChange={(o) => !o && setReopening(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Reopen</DialogTitle><DialogDescription>{reopening?.r.person_name}: the referral keeps its original due day.</DialogDescription></DialogHeader>
          {reopening && (
            <div className="space-y-1"><Label htmlFor="rf-o-note">Why</Label>
              <Input id="rf-o-note" value={reopening.note} maxLength={2000} onChange={(e) => setReopening({ ...reopening, note: e.target.value })} /></div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setReopening(null)}>Cancel</Button>
            <Button disabled={!reopening || reopening.note.trim().length < 3 || reopen.isPending} onClick={() => reopening && reopen.mutate(reopening)}>Reopen</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* history */}
      <Dialog open={!!historyOf} onOpenChange={(o) => !o && setHistoryOf(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{historyOf?.person_name}</DialogTitle>
            <DialogDescription>{historyOf && `${SOURCE_LABEL[historyOf.source]} · arrived ${fmtDay(historyOf.received_on)} · first contact due ${fmtDay(historyOf.due_on)} · ${timerState(historyOf, today).label}`}</DialogDescription></DialogHeader>
          {historyOf?.contact_preferences && <p className="text-sm">Contact: {historyOf.contact_preferences}</p>}
          {historyOf?.notes && <p className="whitespace-pre-line text-sm">{historyOf.notes}</p>}
          <ul className="space-y-2 text-sm">
            {events.map((x) => (
              <li key={x.id}><span className="font-medium">{REFERRAL_EVENT_LABEL[x.kind] ?? x.kind}</span>
                <span className="text-muted-foreground"> · {x.who} · {fmtStamp(x.contacted_at ?? x.created_at)}</span>
                {x.contact_method && <span className="text-muted-foreground"> · {CONTACT_METHOD_LABEL[x.contact_method]}</span>}
                {x.backdated && <span className="text-muted-foreground italic"> � backdated</span>}
                {x.decline_reason && <div className="text-muted-foreground">{DECLINE_REASON_LABEL[x.decline_reason].replace(" (say why)", "")}</div>}
                {(x.kind === "accepted" || x.kind === "linked") && (x.client_id ? <div className="text-muted-foreground">Linked to a client record</div> : x.waitlist_id ? <div className="text-muted-foreground">Linked to a waitlist entry</div> : null)}
                {x.note && <div>{x.note}</div>}</li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  );
}
