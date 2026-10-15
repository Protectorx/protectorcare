import { Fragment, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Loader2, RefreshCw, Inbox, Sparkles, FileCheck2, Check, X } from "lucide-react";
import { toast } from "sonner";
import { recordAiFeedback } from "@/lib/ai-learning";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable } from "@/components/admin/design";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { parseAmountToCents, paymentErrorMessage, paidToast, validatePayment } from "@/lib/public-sales";

const CLAIM_TYPES = new Set(["reimbursement", "provider_invoice", "plan_review"]);

/**
 * Staff-facing inbox for public form-engine submissions (P1). Managers+ read via RLS
 * (form_submissions_staff_read) and advance the lifecycle through the
 * form_submission_transition RPC. Reimbursement/invoice approvals flow to
 * 'queued_for_payment'; finance (company admin) then records the payment made — amount, date and
 * reference — through form_submission_mark_paid, which marks it paid, audit-logs it and notifies the
 * submitter. 'paid' is final. Money moves outside the platform (bank transfer); this records it.
 */

interface Payment { amount_cents: number; paid_on: string; reference: string; notify_email: string; notify_in_app: boolean; }

interface Reimbursement { claimable_amount_cents: number | null; status: string | null; receipt_number: string | null; }
interface Submission {
  id: string;
  form_type: string;
  status: string;
  submitted_by_email: string | null;
  payload: Record<string, unknown>;
  submitted_at: string;
  reimbursements?: Reimbursement[] | null;
  source_article_slug?: string | null;
  submission_payments?: Payment[] | Payment | null;
}

function paymentOf(sub: Submission): Payment | null {
  const p = sub.submission_payments;
  return Array.isArray(p) ? (p[0] ?? null) : (p ?? null);
}
const sydneyToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date());
const sydneyDate = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date(iso));

const TYPE_LABEL: Record<string, string> = {
  enquiry: "Enquiry",
  reimbursement: "Reimbursement",
  provider_invoice: "Provider invoice",
  provider_registration: "Provider nomination",
  privacy_complaint: "Privacy complaint",
  incident: "Incident",
  plan_review: "Plan review",
  whistleblower: "Whistleblower",
  participant_referral: "Participant referral",
  job_application: "Job application",
  ndis_intake: "NDIS intake",
};

const STATUS_STYLE: Record<string, string> = {
  received: "bg-info/15 text-info",
  in_review: "bg-warning/15 text-warning-emphasis",
  approved: "bg-success/15 text-success",
  queued_for_payment: "bg-primary/15 text-primary",
  paid: "bg-success/15 text-success",
  rejected: "bg-destructive/15 text-destructive",
  closed: "bg-muted text-muted-foreground",
};

const FILTERS = ["all", "received", "in_review", "approved", "queued_for_payment", "paid", "rejected", "closed"];

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
function fmtMoney(cents: number | null | undefined): string {
  if (cents == null) return "—";
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(cents / 100);
}

function nextActions(sub: Submission): { label: string; status: string; variant?: "default" | "outline" | "destructive" }[] {
  const isMoney = sub.form_type === "reimbursement" || sub.form_type === "provider_invoice";
  switch (sub.status) {
    case "received":
      return [{ label: "Start review", status: "in_review", variant: "outline" }, { label: "Reject", status: "rejected", variant: "destructive" }];
    case "in_review":
      return [{ label: "Approve", status: "approved" }, { label: "Reject", status: "rejected", variant: "destructive" }];
    case "approved":
      return isMoney
        ? [{ label: "Queue for payment", status: "queued_for_payment" }, { label: "Close", status: "closed", variant: "outline" }]
        : [{ label: "Close", status: "closed", variant: "outline" }];
    case "queued_for_payment":
      return []; // paid only through the payment form (amount, date, reference)
    case "paid":
      return []; // final
    default:
      return [{ label: "Reopen", status: "in_review", variant: "outline" }];
  }
}

interface Feedback {
  id: string; submission_type: string; name: string | null; email: string | null; phone: string | null;
  involvement: string | null; is_confidential: boolean | null; body: string; status: string | null; created_at: string; resolved_at: string | null;
}
const FB_TYPE_LABEL: Record<string, string> = { compliment: "Compliment", feedback: "Feedback", complaint: "Complaint" };
const FB_TYPE_STYLE: Record<string, string> = {
  compliment: "bg-success/15 text-success",
  feedback: "bg-info/15 text-info",
  complaint: "bg-warning/15 text-warning-emphasis",
};
function feedbackActions(status: string | null): { label: string; status: string; variant?: "default" | "outline" }[] {
  switch (status ?? "new") {
    case "new": return [{ label: "Start review", status: "in_review", variant: "outline" }];
    case "in_review": return [{ label: "Resolve", status: "resolved" }, { label: "Close", status: "closed", variant: "outline" }];
    default: return [{ label: "Reopen", status: "in_review", variant: "outline" }];
  }
}

export default function SubmissionsInbox() {
  const qc = useQueryClient();
  const [filter, setFilter] = useState("all");
  const [view, setView] = useState<"submissions" | "feedback">("submissions");

  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ["form-submissions"],
    queryFn: async (): Promise<Submission[]> => {
      // Cast: the reimbursements↔form_submissions relationship (migration
      // 20260719120000) post-dates the generated Supabase types.
      const { data, error } = await (supabase as unknown as {
        from: (t: string) => {
          select: (s: string) => {
            order: (c: string, o: { ascending: boolean }) => {
              limit: (n: number) => Promise<{ data: Submission[] | null; error: unknown }>;
            };
          };
        };
      })
        .from("form_submissions")
        .select("id, form_type, status, submitted_by_email, payload, submitted_at, source_article_slug, reimbursements(claimable_amount_cents, status, receipt_number), submission_payments(amount_cents, paid_on, reference, notify_email, notify_in_app)")
        .order("submitted_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return (data ?? []) as Submission[];
    },
  });

  const transition = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      // Cast: RPC added in migration 20260719120000, post-dates generated types.
      const { error } = await (supabase.rpc as unknown as (
        fn: string, args: Record<string, unknown>,
      ) => Promise<{ error: unknown }>)("form_submission_transition", { _submission_id: id, _new_status: status });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Submission updated"); qc.invalidateQueries({ queryKey: ["form-submissions"] }); },
    onError: (e: unknown) => {
      const m = (e as { message?: string })?.message ?? "";
      toast.error(["forbidden", "already_paid", "use_mark_paid", "not_payable"].includes(m) ? paymentErrorMessage(m) : "Couldn't update the submission.");
    },
  });

  // ── Payment step: queued_for_payment → paid (finance records amount, date, reference) ──
  const [payFor, setPayFor] = useState<string | null>(null);
  const [pay, setPay] = useState({ amount: "", paidOn: sydneyToday(), reference: "", note: "" });
  const [payError, setPayError] = useState<string | null>(null);
  const startPay = (sub: Submission) => {
    const reimb = sub.reimbursements?.[0];
    const fromForm = typeof sub.payload?.amount === "string" ? String(sub.payload.amount).replace(/[^0-9.]/g, "") : "";
    setPay({ amount: reimb?.claimable_amount_cents ? (reimb.claimable_amount_cents / 100).toFixed(2) : fromForm, paidOn: sydneyToday(), reference: "", note: "" });
    setPayError(null);
    setPayFor(sub.id);
  };
  const markPaid = useMutation({
    mutationFn: async (sub: Submission) => {
      const invalid = validatePayment(pay, sydneyToday(), sydneyDate(sub.submitted_at));
      if (invalid) throw new Error(invalid);
      const { data, error } = await (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: Record<string, unknown> | null; error: { message: string } | null }>)(
        "form_submission_mark_paid",
        { _submission_id: sub.id, _amount_cents: parseAmountToCents(pay.amount), _paid_on: pay.paidOn, _reference: pay.reference.trim(), _note: pay.note.trim() || null });
      if (error) throw new Error(paymentErrorMessage(error.message));
      if (!data?.ok) throw new Error(paymentErrorMessage(null));
      return data as { notify_email?: string; notify_in_app?: boolean; email_to?: string | null };
    },
    onSuccess: (r) => {
      const t = paidToast(r);
      if (t.tone === "success") toast.success(t.text); else toast.warning(t.text);
      setPayFor(null);
      qc.invalidateQueries({ queryKey: ["form-submissions"] });
    },
    onError: (e: Error) => setPayError(e.message),
  });

  const { data: feedback, isLoading: fbLoading, isError: fbError } = useQuery({
    queryKey: ["feedback-submissions"],
    queryFn: async (): Promise<Feedback[]> => {
      const { data, error } = await (supabase as any)
        .from("feedback_submissions")
        .select("id, submission_type, name, email, phone, involvement, is_confidential, body, status, created_at, resolved_at")
        .order("created_at", { ascending: false }).limit(200);
      if (error) throw error;
      return (data ?? []) as Feedback[];
    },
    enabled: view === "feedback",
  });

  const resolveFeedback = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      const { error } = await (supabase.rpc as any)("feedback_submission_resolve", { _id: id, _status: status });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Feedback updated"); qc.invalidateQueries({ queryKey: ["feedback-submissions"] }); },
    onError: (e: unknown) => toast.error((e as Error)?.message === "forbidden" ? "You don't have permission to do that." : "Couldn't update."),
  });

  // ── AI claim-check + PRTCAS training loop ──
  const [aiResults, setAiResults] = useState<Record<string, any>>({});
  const [checking, setChecking] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const runCheck = async (id: string) => {
    setChecking(id);
    try {
      const { data, error } = await supabase.functions.invoke("check-claim", { body: { submission_id: id } });
      if (error) throw error;
      setAiResults((p) => ({ ...p, [id]: data }));
    } catch { toast.error("Couldn't run the AI check."); } finally { setChecking(null); }
  };

  // Staged: upload_scans + release_quarantined_upload land with migration 20260726160000. The generated
  // Supabase types include them after a post-apply regen; until then, reach them via a minimal typed shim.
  const sb = supabase as unknown as {
    from(t: "upload_scans"): { select(c: string): { eq(c: string, v: string): { eq(c: string, v: string): { maybeSingle(): Promise<{ data: { scan_status: string } | null }> } } } };
    rpc(fn: "release_quarantined_upload", args: { _bucket: string; _path: string }): Promise<{ error: { message: string } | null }>;
  };

  // Attachments are quarantined until they clear malware scanning. Open only 'clean' files, and force
  // them to DOWNLOAD (never render inline in a trusted context). A non-clean file is blocked here.
  const openAttachment = async (path: string) => {
    const { data: scan } = await sb.from("upload_scans").select("scan_status").eq("bucket", "intake-uploads").eq("path", path).maybeSingle();
    const status = scan?.scan_status ?? "unscanned";
    if (status !== "clean") {
      toast.error(status === "infected"
        ? "This file was flagged by malware scanning and is blocked."
        : "This file hasn't cleared malware scanning yet. An admin can release it after manual review.");
      return;
    }
    const { data: signed, error } = await supabase.storage.from("intake-uploads").createSignedUrl(path, 600, { download: true });
    if (error || !signed?.signedUrl) { toast.error("Couldn't open the attachment."); return; }
    window.open(signed.signedUrl, "_blank", "noopener");
  };
  // Manual-release compensating control — the RPC enforces platform_admin / company_admin-in-tenant.
  const releaseAttachment = async (path: string) => {
    const { error } = await sb.rpc("release_quarantined_upload", { _bucket: "intake-uploads", _path: path });
    if (error) { toast.error(/forbidden/i.test(error.message) ? "Only an admin can release a quarantined file." : "Couldn't release the file."); return; }
    toast.success("File released after manual review — you can open it now.");
  };

  // A claim verdict trains the flow (approve/reject/auto_approved) AND advances the submission status.
  const claimVerdict = async (sub: Submission, verdict: "approved" | "rejected" | "auto_approved") => {
    const r = aiResults[sub.id];
    const flow = r?.flow ?? `claim_${sub.form_type}`;
    const notes = verdict === "rejected" ? (r?.issues?.join(" ") || "reviewer rejected").slice(0, 500) : null;
    await recordAiFeedback(flow, verdict, { confidence: r?.confidence ?? null, notes, refId: sub.id });
    transition.mutate({ id: sub.id, status: verdict === "rejected" ? "rejected" : "approved" });
  };

  const rows = useMemo(
    () => (data ?? []).filter((s) => filter === "all" || s.status === filter),
    [data, filter],
  );

  return (
    <div>
      <ModuleHeader
        title="Form Submissions"
        description="Submissions from public and portal forms — enquiries, referrals, reimbursements, invoices, incidents. Approve reimbursements and invoices to queue them for payment, then record the payment once it's made."
        actions={
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} /> Refresh
          </Button>
        }
      />

      <div className="mt-5 inline-flex rounded-lg border border-border p-0.5 text-sm">
        <button onClick={() => setView("submissions")} className={`rounded-md px-3 py-1 font-medium transition ${view === "submissions" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>Submissions</button>
        <button onClick={() => setView("feedback")} className={`rounded-md px-3 py-1 font-medium transition ${view === "feedback" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>Feedback &amp; complaints</button>
      </div>

      {view === "feedback" ? (
        fbLoading ? (
          <div className="mt-16 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
        ) : fbError ? (
          <div role="alert" className="mt-10 rounded-lg border border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive">Couldn't load feedback. You may not have permission, or there was a network error — this is a loading error, not an empty list.</div>
        ) : (feedback ?? []).length === 0 ? (
          <div className="mt-10 flex flex-col items-center rounded-lg border border-border bg-secondary/30 p-12 text-center">
            <Inbox className="h-8 w-8 text-muted-foreground" /><p className="mt-3 text-sm text-muted-foreground">No feedback or complaints yet.</p>
          </div>
        ) : (
          <ul className="mt-6 space-y-4">
            {(feedback ?? []).map((f) => (
              <li key={f.id} className="rounded-lg border border-border bg-card p-5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${FB_TYPE_STYLE[f.submission_type] ?? "bg-primary/10 text-primary"}`}>{FB_TYPE_LABEL[f.submission_type] ?? f.submission_type}</span>
                  <span className={`rounded-md px-2 py-0.5 text-xs font-medium capitalize ${STATUS_STYLE[f.status ?? "received"] ?? "bg-info/15 text-info"}`}>{(f.status ?? "new").replace(/_/g, " ")}</span>
                  {f.is_confidential && <span className="rounded-md bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning-emphasis">Confidential</span>}
                  {f.involvement && <span className="rounded-md bg-secondary px-2 py-0.5 text-xs capitalize">{f.involvement.replace(/_/g, " ")}</span>}
                  <span className="ml-auto text-xs text-muted-foreground">{fmtDate(f.created_at)}</span>
                </div>
                {(f.name || f.email || f.phone) && !f.is_confidential && (
                  <p className="mt-3 text-sm text-muted-foreground">From: <span className="font-medium text-foreground">{f.name || "—"}</span>{f.email && <> · <a href={`mailto:${f.email}`} className="text-primary hover:underline">{f.email}</a></>}{f.phone && <> · {f.phone}</>}</p>
                )}
                {f.is_confidential && (f.name || f.email) && <p className="mt-3 text-xs italic text-muted-foreground">Contact details withheld (marked confidential) — reveal only with a legitimate need.</p>}
                <p className="mt-3 whitespace-pre-wrap break-words text-sm">{f.body}</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  {feedbackActions(f.status).map((a) => (
                    <Button key={a.status} size="sm" variant={a.variant ?? "default"} disabled={resolveFeedback.isPending} onClick={() => resolveFeedback.mutate({ id: f.id, status: a.status })}>{a.label}</Button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )
      ) : (<>
      <div className="mt-6 flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`rounded-full px-3 py-1 text-xs font-medium capitalize transition ${filter === f ? "bg-primary text-primary-foreground" : "bg-secondary text-secondary-foreground hover:bg-secondary/70"}`}
          >
            {f.replace(/_/g, " ")}
          </button>
        ))}
      </div>

      {isLoading ? (
        <div className="mt-16 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
      ) : isError ? (
        <div className="mt-10 rounded-lg border border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive">Couldn't load submissions. You may not have permission, or there was a network error.</div>
      ) : rows.length === 0 ? (
        <div className="mt-10 flex flex-col items-center rounded-lg border border-border bg-secondary/30 p-12 text-center">
          <Inbox className="h-8 w-8 text-muted-foreground" />
          <p className="mt-3 text-sm text-muted-foreground">No submissions{filter !== "all" ? ` with status "${filter.replace(/_/g, " ")}"` : ""} yet.</p>
        </div>
      ) : (
        <div className="mt-6">
        <DesignTable cols={["Form", "From", "Received", "Status", ""]}>
          {rows.map((sub) => {
            const reimb = sub.reimbursements?.[0];
            // plan_file is a storage path (rendered as the attachment button above, not raw text).
            const payloadEntries = Object.entries(sub.payload || {}).filter(([k, v]) => k !== "plan_file" && v != null && String(v).trim() !== "");
            const open = openId === sub.id;
            const fresh = sub.status === "received" || sub.status === "new";
            return (
              <Fragment key={sub.id}>
              <tr>
                <td className="font-semibold">{TYPE_LABEL[sub.form_type] ?? sub.form_type}</td>
                <td>{sub.submitted_by_email ?? "Anonymous"}</td>
                <td className="whitespace-nowrap">{fmtDate(sub.submitted_at)}</td>
                <td><Tag tone={fresh ? "accent" : "neutral"}>{fresh ? "New" : sub.status.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())}</Tag></td>
                <td className="text-right"><Button size="sm" variant="outline" onClick={() => setOpenId(open ? null : sub.id)}>{open ? "Close" : "Open"}</Button></td>
              </tr>
              {open && (
              <tr><td colSpan={5} className="bg-muted/30">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <span className="rounded-md bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary">{TYPE_LABEL[sub.form_type] ?? sub.form_type}</span>
                  <span className={`rounded-md px-2 py-0.5 text-xs font-medium capitalize ${STATUS_STYLE[sub.status] ?? "bg-muted text-muted-foreground"}`}>{sub.status.replace(/_/g, " ")}</span>
                  {reimb && <span className="rounded-md bg-secondary px-2 py-0.5 text-xs font-medium">{fmtMoney(reimb.claimable_amount_cents)}</span>}
                  <span className="ml-auto text-xs text-muted-foreground">{fmtDate(sub.submitted_at)}</span>
                </div>

                {sub.source_article_slug && (
                  <p className="mt-2 text-xs text-muted-foreground">Came from Knowledge Hub article <a className="text-primary hover:underline" href={`/knowledge/${sub.source_article_slug}`} target="_blank" rel="noreferrer">/{sub.source_article_slug}</a></p>
                )}

                {sub.submitted_by_email && (
                  <p className="mt-3 text-sm"><span className="text-muted-foreground">From:</span>{" "}
                    <a href={`mailto:${sub.submitted_by_email}`} className="font-medium text-primary hover:underline">{sub.submitted_by_email}</a>
                  </p>
                )}

                {typeof sub.payload?.plan_file === "string" && sub.payload.plan_file && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => openAttachment(String(sub.payload.plan_file))}>
                      Download attached NDIS plan{sub.payload.plan_file_name ? ` — ${String(sub.payload.plan_file_name)}` : ""}
                    </Button>
                    <Button size="sm" variant="ghost" className="text-xs text-muted-foreground" onClick={() => releaseAttachment(String(sub.payload.plan_file))}>Release (manual review)</Button>
                  </div>
                )}

                {payloadEntries.length > 0 && (
                  <dl className="mt-3 grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
                    {payloadEntries.map(([k, v]) => (
                      <div key={k} className="flex flex-col">
                        <dt className="text-xs uppercase tracking-wide text-muted-foreground">{k.replace(/_/g, " ")}</dt>
                        <dd className="break-words">{String(v)}</dd>
                      </div>
                    ))}
                  </dl>
                )}

                {CLAIM_TYPES.has(sub.form_type) && typeof sub.payload?.claim_file === "string" && sub.payload.claim_file && (
                  <div className="mt-4 rounded-lg border border-border bg-secondary/20 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" variant="outline" onClick={() => openAttachment(String(sub.payload.claim_file))}><FileCheck2 className="h-3.5 w-3.5 mr-1" /> Download document</Button>
                      <Button size="sm" variant="ghost" className="text-xs text-muted-foreground" onClick={() => releaseAttachment(String(sub.payload.claim_file))}>Release (manual review)</Button>
                      <Button size="sm" onClick={() => runCheck(sub.id)} disabled={checking === sub.id}>
                        {checking === sub.id ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 mr-1" />} Check document
                      </Button>
                      {aiResults[sub.id]?.auto_approve_eligible && <span className="rounded-md bg-success/15 px-2 py-0.5 text-xs font-medium text-success">Document checks passed</span>}
                    </div>
                    {aiResults[sub.id] && (() => {
                      const r = aiResults[sub.id];
                      if (r.available === false) return <p className="mt-2 text-xs text-muted-foreground">AI document reading isn't configured yet — please review manually.</p>;
                      if (!r.extracted) return <p className="mt-2 text-xs text-muted-foreground">{r.issues?.[0] ?? "Couldn't read the document automatically — review manually."}</p>;
                      return (
                        <div className="mt-3 text-sm">
                          {Array.isArray(r.checks) && r.checks.length > 0 && (
                            <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-3">
                              {r.checks.map((c: { field: string; claimed: string | null; extracted: string | null; match: boolean }) => (
                                <div key={c.field} className="flex flex-col">
                                  <dt className="flex items-center gap-1 text-xs uppercase tracking-wide text-muted-foreground">
                                    {c.match ? <Check className="h-3 w-3 text-success" /> : <X className="h-3 w-3 text-destructive" />} {c.field}
                                  </dt>
                                  <dd className="text-xs">claim {c.claimed ?? "—"} · doc {c.extracted ?? "—"}</dd>
                                </div>
                              ))}
                            </dl>
                          )}
                          {typeof r.confidence === "number" && <p className="mt-2 text-xs text-muted-foreground">Reader confidence {Math.round(r.confidence * 100)}% · recommendation: <span className="font-medium capitalize text-foreground">{r.recommendation}</span></p>}
                          {Array.isArray(r.issues) && r.issues.length > 0 && <ul className="mt-2 space-y-0.5 text-xs text-warning-emphasis">{r.issues.map((i: string, k: number) => <li key={k}>• {i}</li>)}</ul>}
                          <div className="mt-3 flex flex-wrap gap-2">
                            {r.auto_approve_eligible && <Button size="sm" disabled={transition.isPending} onClick={() => claimVerdict(sub, "auto_approved")}>Approve — checks passed</Button>}
                            <Button size="sm" variant={r.auto_approve_eligible ? "outline" : "default"} disabled={transition.isPending} onClick={() => claimVerdict(sub, "approved")}>Approve</Button>
                            <Button size="sm" variant="destructive" disabled={transition.isPending} onClick={() => claimVerdict(sub, "rejected")}>Reject</Button>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {(() => {
                  const p = paymentOf(sub);
                  if (!p) return null;
                  return (
                    <div className="mt-4 rounded-lg border border-success/30 bg-success/5 p-3 text-sm">
                      <p className="font-medium">Paid {fmtMoney(p.amount_cents)} on {new Date(`${p.paid_on}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })} · ref {p.reference}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {p.notify_email === "queued" ? "Confirmation email queued to the submitter." : p.notify_email === "failed" ? "The confirmation email couldn't be queued." : "No email on file — the submitter wasn't emailed."}
                        {p.notify_in_app ? " Notified in the app." : ""}
                      </p>
                    </div>
                  );
                })()}

                {sub.status === "queued_for_payment" && (payFor === sub.id ? (
                  <form className="mt-4 rounded-lg border border-border bg-card p-3" onSubmit={(e) => { e.preventDefault(); markPaid.mutate(sub); }}>
                    <p className="text-sm font-semibold">Record payment</p>
                    <p className="text-xs text-muted-foreground">Record the payment once it has been made (e.g. by bank transfer). The submitter is notified.</p>
                    <div className="mt-3 grid gap-3 sm:grid-cols-3">
                      <div className="space-y-1"><Label htmlFor={`pay-amt-${sub.id}`} className="text-xs">Amount paid (AUD)</Label>
                        <Input id={`pay-amt-${sub.id}`} inputMode="decimal" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} placeholder="265.68" /></div>
                      <div className="space-y-1"><Label htmlFor={`pay-date-${sub.id}`} className="text-xs">Payment date</Label>
                        <Input id={`pay-date-${sub.id}`} type="date" max={sydneyToday()} value={pay.paidOn} onChange={(e) => setPay({ ...pay, paidOn: e.target.value })} /></div>
                      <div className="space-y-1"><Label htmlFor={`pay-ref-${sub.id}`} className="text-xs">Payment reference</Label>
                        <Input id={`pay-ref-${sub.id}`} maxLength={120} value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} placeholder="Bank transfer reference" /></div>
                    </div>
                    <div className="mt-3 space-y-1"><Label htmlFor={`pay-note-${sub.id}`} className="text-xs">Internal note (optional)</Label>
                      <Input id={`pay-note-${sub.id}`} maxLength={1000} value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} /></div>
                    {payError && <p role="alert" className="mt-2 text-sm text-destructive">{payError}</p>}
                    <div className="mt-3 flex gap-2">
                      <Button type="submit" size="sm" disabled={markPaid.isPending}>{markPaid.isPending && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Mark paid</Button>
                      <Button type="button" size="sm" variant="outline" onClick={() => setPayFor(null)}>Cancel</Button>
                    </div>
                  </form>
                ) : (
                  <div className="mt-4"><Button size="sm" onClick={() => startPay(sub)}>Record payment…</Button></div>
                ))}

                <div className="mt-4 flex flex-wrap gap-2">
                  {(sub.form_type === "ndis_intake" || sub.form_type === "participant_referral") && sub.status !== "closed" && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={transition.isPending}
                      onClick={async () => {
                        const { error } = await (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ error: { message: string } | null }>)(
                          "convert_submission_to_client", { _submission_id: sub.id });
                        if (error) { toast.error(/authoris/i.test(error.message) ? "You don't have permission to do that." : "Couldn't convert this intake to a participant."); return; }
                        toast.success("Participant created from this intake. Add their NDIS plan details in Client Management.");
                        qc.invalidateQueries({ queryKey: ["form-submissions"] });
                        qc.invalidateQueries({ queryKey: ["clients"] });
                      }}
                    >
                      Convert to participant
                    </Button>
                  )}
                  {nextActions(sub).map((a) => (
                    <Button
                      key={a.status}
                      size="sm"
                      variant={a.variant ?? "default"}
                      disabled={transition.isPending}
                      onClick={() => transition.mutate({ id: sub.id, status: a.status })}
                    >
                      {a.label}
                    </Button>
                  ))}
                </div>
              </td></tr>
              )}
              </Fragment>
            );
          })}
        </DesignTable>
        </div>
      )}
      </>)}
    </div>
  );
}
