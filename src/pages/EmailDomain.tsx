import { useEffect, useState } from "react";
import { Helmet } from "react-helmet-async";
import { toast } from "sonner";
import { AlertTriangle, Clock, Loader2, Mail, PauseCircle, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import DnsRecordsTable from "@/components/email-domain/DnsRecordsTable";
import {
  PLATFORM_SENDER_ADDRESS, SENDER_REASON_TEXT, claimExpiryText, describeSender, domainRejection, fromNameRejection,
  localPartRejection, normaliseDomain, replyToRejection, type ResolvedSender,
} from "@/lib/email-domain";
import {
  useAddEmailDomain, useCheckEmailDomain, useEmailDomainConfig, useRemoveEmailDomain, useSetEmailSender,
  useTenantEmailDomain, type EmailStats, type TenantEmailDomainRow,
} from "@/hooks/use-email-domain";

const pct = (v: number | null | undefined, digits = 2) => (v == null ? "—" : `${(v * 100).toFixed(digits)}%`);
const when = (v: string | null | undefined) => (v ? new Date(v).toLocaleString("en-AU") : "never");

const STATUS_BADGE: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  verified: { label: "Verified", variant: "default" },
  pending: { label: "Waiting for DNS", variant: "secondary" },
  failed: { label: "Verification failed", variant: "destructive" },
};

function SenderLine({ title, sender, platformFrom }: { title: string; sender: ResolvedSender; platformFrom: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-md border p-3" data-testid={`sender-${sender.category ?? title}`}>
      <span className="text-xs uppercase tracking-wide text-muted-foreground">{title}</span>
      <span className="font-mono text-sm break-all">{describeSender(sender, platformFrom)}</span>
      <span className="text-xs text-muted-foreground">{SENDER_REASON_TEXT[sender.reason] ?? sender.reason}</span>
    </div>
  );
}

function StatsCard({ stats, guard, guardSince, heldCount }: {
  stats: EmailStats; guard?: EmailStats; guardSince?: string | null; heldCount: number;
}) {
  // The guard judges activity since the last review when one falls in the window.
  const judged = guardSince && guard ? guard : stats;
  const lowVolume = judged.sent < judged.min_sends;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Deliverability (last {stats.window_days} days)</CardTitle>
        <CardDescription>
          Counted from your organisation's email — whichever address it went from. Hard bounces and complaints come
          from Amazon SES feedback.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div><dt className="text-xs text-muted-foreground">Sent</dt><dd className="text-lg font-semibold">{stats.sent}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Hard bounces</dt><dd className="text-lg font-semibold">{stats.hard_bounces}</dd></div>
          <div>
            <dt className="text-xs text-muted-foreground">Bounce rate (limit {pct(stats.bounce_rate_threshold, 0)})</dt>
            <dd className="text-lg font-semibold">{pct(stats.bounce_rate)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Complaint rate (limit {pct(stats.complaint_rate_threshold, 1)})</dt>
            <dd className="text-lg font-semibold">{pct(stats.complaint_rate, 3)} <span className="text-xs font-normal text-muted-foreground">({stats.complaints})</span></dd>
          </div>
        </dl>
        <p className="text-xs text-muted-foreground">
          {guardSince && `Since the review on ${new Date(guardSince).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" })}, only email sent after it counts towards automatic pausing. `}
          {lowVolume
            ? `Automatic pausing applies from ${judged.min_sends} emails (${judged.sent} so far).`
            : "Above either limit, campaign / CRM email from your domain pauses automatically for a review."}
          {heldCount > 0 && ` ${heldCount} email${heldCount === 1 ? " is" : "s are"} held until the review finishes.`}
        </p>
      </CardContent>
    </Card>
  );
}

function SenderSettings({ domain }: { domain: TenantEmailDomainRow }) {
  const save = useSetEmailSender();
  const [name, setName] = useState(domain.from_name ?? "");
  const [local, setLocal] = useState(domain.from_local_part);
  const [replyTo, setReplyTo] = useState(domain.reply_to ?? "");
  useEffect(() => {
    setName(domain.from_name ?? ""); setLocal(domain.from_local_part); setReplyTo(domain.reply_to ?? "");
  }, [domain.from_name, domain.from_local_part, domain.reply_to]);
  const err = localPartRejection(local) ?? fromNameRejection(name) ?? replyToRejection(replyTo);
  return (
    <form
      className="grid gap-3 sm:grid-cols-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (err) return;
        save.mutate({ from_name: name, from_local_part: local, reply_to: replyTo }, {
          onSuccess: () => toast.success("Sender saved"),
          onError: (e) => toast.error((e as Error).message),
        });
      }}
    >
      <div className="space-y-1">
        <Label htmlFor="ed-name">From name</Label>
        <Input id="ed-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Care Team" />
      </div>
      <div className="space-y-1">
        <Label htmlFor="ed-local">From address</Label>
        <div className="flex items-center gap-1">
          <Input id="ed-local" value={local} onChange={(e) => setLocal(e.target.value)} className="max-w-[10rem]" />
          <span className="text-sm text-muted-foreground break-all">@{domain.domain}</span>
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="ed-reply">Reply-to (optional)</Label>
        <Input id="ed-reply" value={replyTo} onChange={(e) => setReplyTo(e.target.value)} placeholder="office@example.com.au" />
      </div>
      {err && <p className="text-sm text-destructive sm:col-span-3">{err}</p>}
      <div className="sm:col-span-3">
        <Button type="submit" size="sm" disabled={!!err || save.isPending}>
          {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save sender
        </Button>
      </div>
    </form>
  );
}

function AddDomainForm({ disabledReason }: { disabledReason: string | null }) {
  const add = useAddEmailDomain();
  const [domain, setDomain] = useState("");
  const [name, setName] = useState("");
  const [local, setLocal] = useState("hello");
  const [replyTo, setReplyTo] = useState("");
  const [touched, setTouched] = useState(false);
  const domainErr = domainRejection(domain);
  const err = domainErr ?? localPartRejection(local) ?? fromNameRejection(name) ?? replyToRejection(replyTo);
  const d = normaliseDomain(domain);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (err || disabledReason) return;
        add.mutate({ domain: d, from_name: name, from_local_part: local, reply_to: replyTo }, {
          onSuccess: (r) => {
            toast.success(`${d} added — publish the DNS records below, then check status`);
            if (r?.warning) toast.warning(r.warning);
          },
          onError: (e) => toast.error((e as Error).message),
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="ed-domain">Domain</Label>
          <Input id="ed-domain" value={domain} onChange={(e) => setDomain(e.target.value)} onBlur={() => setTouched(true)}
                 placeholder="yourcare.com.au" aria-invalid={touched && !!domainErr} />
          {touched && domainErr && <p className="text-sm text-destructive">{domainErr}</p>}
        </div>
        <div className="space-y-1">
          <Label htmlFor="ed-add-name">From name</Label>
          <Input id="ed-add-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Care Team (defaults to your organisation name)" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="ed-add-local">From address</Label>
          <div className="flex items-center gap-1">
            <Input id="ed-add-local" value={local} onChange={(e) => setLocal(e.target.value)} className="max-w-[10rem]" />
            <span className="text-sm text-muted-foreground break-all">@{d || "yourdomain"}</span>
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="ed-add-reply">Reply-to (optional)</Label>
          <Input id="ed-add-reply" value={replyTo} onChange={(e) => setReplyTo(e.target.value)} />
        </div>
      </div>
      {touched && err && err !== domainErr && <p className="text-sm text-destructive">{err}</p>}
      <p className="text-xs text-muted-foreground">
        Bounces will use <span className="font-mono">mail.{d || "yourdomain"}</span> as the MAIL FROM domain. You need access to
        the domain's DNS to finish setup.
      </p>
      <Button type="submit" disabled={!!disabledReason || add.isPending}>
        {add.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Add domain
      </Button>
      {disabledReason && <p className="text-sm text-muted-foreground">{disabledReason}</p>}
    </form>
  );
}

function RemoveDomain({ domain, disabled }: { domain: string; disabled: boolean }) {
  const remove = useRemoveEmailDomain();
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setTyped(""); }}>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={disabled}><Trash2 className="mr-1 h-4 w-4" />Remove domain</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {domain}?</AlertDialogTitle>
          <AlertDialogDescription>
            The domain is deleted from Amazon SES and your email goes from the platform address
            ({PLATFORM_SENDER_ADDRESS}) straight away. Any email held for review is discarded. Type the domain to confirm.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={domain} aria-label="Type the domain to confirm" />
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={normaliseDomain(typed) !== domain || remove.isPending}
            onClick={() => remove.mutate(typed, {
              onSuccess: (r) => {
                toast.success(`${domain} removed`);
                if (r?.warning) toast.warning(r.warning);
                setOpen(false);
              },
              onError: (e) => toast.error((e as Error).message),
            })}
          >
            {remove.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Remove
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Settings → Email domain. A company admin connects their own domain so the organisation's email
 * comes from it. Everything shown is what the server reports: SES not configured is said plainly,
 * a failed load is an error (never "no domain"), and the From line is the server's own decision.
 */
export default function EmailDomain() {
  const config = useEmailDomainConfig();
  const state = useTenantEmailDomain();
  const check = useCheckEmailDomain();

  const sesReady = config.data?.ses_configured === true;
  const feedbackReady = config.data?.feedback_configured === true;
  const notClaimant = state.data && state.data.can_claim !== true;
  const addBlocked = notClaimant
    ? "Only a company admin of this organisation can add an email domain (platform admins cannot add one on an organisation's behalf)."
    : config.isLoading
    ? "Checking the email configuration…"
    : config.error
    ? "The email configuration could not be checked, so a domain cannot be added right now."
    : !sesReady
    ? "Amazon SES is not configured for this platform, so a domain cannot be added or verified yet."
    : !feedbackReady
    ? "Bounce and complaint tracking (Amazon SNS) is not configured, so a domain cannot be added yet."
    : null;

  const d = state.data?.domain ?? null;
  const tenantName = state.data?.tenant_name ?? "Your organisation";
  const platformFrom = `${tenantName} <${PLATFORM_SENDER_ADDRESS}>`;

  return (
    <div className="space-y-4">
      <Helmet><title>Email domain — ProtectorCare</title></Helmet>
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight"><Mail className="h-6 w-6" />Email domain</h1>
        <p className="text-sm text-muted-foreground">
          Send your organisation's email — messages, invoices, statements and notices — from your own domain.
          Sign-in and account email always comes from the platform.
        </p>
      </div>

      {config.error && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Could not check the email configuration</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {(config.error as Error).message}
            <Button size="sm" variant="outline" onClick={() => config.refetch()}>Try again</Button>
          </AlertDescription>
        </Alert>
      )}
      {config.data && !sesReady && (
        <Alert variant="destructive" data-testid="ses-not-configured">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Amazon SES is not configured</AlertTitle>
          <AlertDescription>
            The platform's Amazon SES credentials are not set, so domains cannot be added or verified and no email is
            being delivered. This is a platform setting — contact ProtectorCare support.
          </AlertDescription>
        </Alert>
      )}
      {config.data && sesReady && !feedbackReady && (
        <Alert data-testid="feedback-not-configured">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Bounce and complaint tracking is not configured</AlertTitle>
          <AlertDescription>
            Without it the bounce and complaint rates below cannot be measured. This is a platform setting.
          </AlertDescription>
        </Alert>
      )}

      {state.isLoading && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</p>}
      {state.error && (
        <Alert variant="destructive" data-testid="domain-load-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>The email domain could not be loaded</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {(state.error as Error).message}
            <Button size="sm" variant="outline" onClick={() => state.refetch()}>Try again</Button>
          </AlertDescription>
        </Alert>
      )}

      {state.data && (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Which address your email comes from</CardTitle>
              <CardDescription>Decided when each email is sent — this is what goes out right now.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2">
              <SenderLine title="Invoices, statements, payslips and notices" sender={state.data.sender_transactional} platformFrom={platformFrom} />
              <SenderLine title="Messages, campaigns and workflow email" sender={state.data.sender_crm} platformFrom={platformFrom} />
            </CardContent>
          </Card>

          {d?.paused_at && (
            <Alert variant="destructive" data-testid="domain-paused">
              <PauseCircle className="h-4 w-4" />
              <AlertTitle>Sending from {d.domain} is paused for a deliverability review</AlertTitle>
              <AlertDescription className="space-y-1">
                <p>{d.paused_reason}</p>
                <p>
                  Messages, campaigns and workflow email are held — not sent — until a platform admin finishes the review.
                  Invoices, statements and other one-to-one email still go out from {PLATFORM_SENDER_ADDRESS}.
                  {state.data.held_count > 0 && ` ${state.data.held_count} held so far.`}
                </p>
              </AlertDescription>
            </Alert>
          )}

          {!d && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Add your domain</CardTitle>
                <CardDescription>
                  One domain per organisation. Free email providers (Gmail, Outlook, Yahoo, iCloud) cannot be used.
                  The domain must verify within 7 days of being added, or the claim expires and is removed.
                </CardDescription>
              </CardHeader>
              <CardContent><AddDomainForm disabledReason={addBlocked} /></CardContent>
            </Card>
          )}

          {d && (
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
                <div>
                  <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                    {d.domain}
                    <Badge variant={STATUS_BADGE[d.status]?.variant ?? "outline"} data-testid="domain-status">
                      {STATUS_BADGE[d.status]?.label ?? d.status}
                    </Badge>
                    {d.paused_at && <Badge variant="destructive">Paused</Badge>}
                  </CardTitle>
                  <CardDescription>
                    Last checked {when(d.last_checked_at)}{d.verified_at && ` · verified ${when(d.verified_at)}`}.
                    {d.status === "pending" && " Pending domains are re-checked automatically every 30 minutes."}
                  </CardDescription>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm" variant="outline" disabled={!sesReady || check.isPending}
                    title={!sesReady ? "Amazon SES is not configured" : undefined}
                    onClick={() => check.mutate(undefined, {
                      onSuccess: (r) => toast.success(`Status: ${r?.result?.status ?? "checked"}`),
                      onError: (e) => toast.error((e as Error).message),
                    })}
                  >
                    {check.isPending ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1 h-4 w-4" />}
                    Check status
                  </Button>
                  <RemoveDomain domain={d.domain} disabled={!sesReady} />
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {!d.ever_verified && d.claim_expires_at && (
                  <Alert data-testid="claim-expiry">
                    <Clock className="h-4 w-4" />
                    <AlertTitle>{claimExpiryText(d.claim_expires_at)}</AlertTitle>
                    <AlertDescription>
                      {d.domain} must verify by {new Date(d.claim_expires_at).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" })}
                      {" "}(7 days after it was added). If it has not, the claim expires: it is removed from Amazon SES and your
                      email keeps going from the platform address. Company admins are notified a day before. A company admin
                      can add it again afterwards.
                    </AlertDescription>
                  </Alert>
                )}
                {d.setup_error && (
                  <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertDescription>{d.setup_error}</AlertDescription></Alert>
                )}
                {d.status === "verified" && d.mail_from_status !== "SUCCESS" && (
                  <Alert>
                    <ShieldCheck className="h-4 w-4" />
                    <AlertDescription>
                      Email is being signed for {d.domain}. The MAIL FROM records (mail.{d.domain}) are not verified yet,
                      so bounces use Amazon's address until they are — publish the MX and SPF records below.
                    </AlertDescription>
                  </Alert>
                )}
                <div>
                  <h3 className="mb-2 text-sm font-medium">DNS records to add at your DNS provider</h3>
                  <DnsRecordsTable
                    domain={d.domain} mailFromDomain={d.mail_from_domain} dkimTokens={d.dkim_tokens}
                    region={config.data?.region ?? "ap-southeast-2"}
                    dkimStatus={d.dkim_status} mailFromStatus={d.mail_from_status}
                  />
                  {!config.data && (
                    <p className="mt-1 text-xs text-muted-foreground">The MX value assumes the ap-southeast-2 (Sydney) region until the configuration loads.</p>
                  )}
                </div>
                <div>
                  <h3 className="mb-2 text-sm font-medium">Sender</h3>
                  <SenderSettings domain={d} />
                </div>
              </CardContent>
            </Card>
          )}

          <StatsCard stats={state.data.stats} guard={state.data.guard_stats} guardSince={state.data.guard_since} heldCount={state.data.held_count} />

          {state.data.history.length > 0 && (
            <Card>
              <CardHeader><CardTitle className="text-base">Previous domains</CardTitle></CardHeader>
              <CardContent>
                <ul className="space-y-1 text-sm">
                  {state.data.history.map((h) => (
                    <li key={`${h.domain}-${h.created_at}`}>
                      <span className="font-mono">{h.domain}</span>{" "}
                      <span className="text-muted-foreground">
                        added {when(h.created_at)}, {h.expired_at ? `expired unverified ${when(h.expired_at)}` : `removed ${when(h.removed_at)}`}
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
