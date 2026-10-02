import { useState } from "react";
import { Helmet } from "react-helmet-async";
import { toast } from "sonner";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  usePauseEmailDomain, usePlatformEmailDomains, usePlatformRemoveEmailDomain, useReleaseEmailDomainForTransfer,
  useResumeEmailDomain, type PlatformDomainRow,
} from "@/hooks/use-email-domain";
import { claimExpiryText, domainRejection, normaliseDomain } from "@/lib/email-domain";

const pct = (v: number | null | undefined, digits = 2) => (v == null ? "—" : `${(v * 100).toFixed(digits)}%`);

function PauseDialog({ row, onClose }: { row: PlatformDomainRow; onClose: () => void }) {
  const pause = usePauseEmailDomain();
  const [reason, setReason] = useState("");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Pause {row.domain}</DialogTitle>
          <DialogDescription>
            {row.tenant_name}'s campaign / CRM email will be held; invoices and other one-to-one email go from the
            platform address until you resume.
          </DialogDescription>
        </DialogHeader>
        <Label htmlFor="pause-reason">Reason</Label>
        <Textarea id="pause-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            variant="destructive" disabled={!reason.trim() || pause.isPending}
            onClick={() => pause.mutate({ domainId: row.domain_id, reason }, {
              onSuccess: () => { toast.success(`${row.domain} paused`); onClose(); },
              onError: (e) => toast.error((e as Error).message),
            })}
          >
            {pause.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Pause
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ResumeDialog({ row, onClose }: { row: PlatformDomainRow; onClose: () => void }) {
  const resume = useResumeEmailDomain();
  const [note, setNote] = useState("");
  const [release, setRelease] = useState<"release" | "discard" | null>(row.held_count > 0 ? null : "discard");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Resume {row.domain}</DialogTitle>
          <DialogDescription>{row.paused_reason}</DialogDescription>
        </DialogHeader>
        <Label htmlFor="resume-note">What was reviewed</Label>
        <Textarea id="resume-note" value={note} onChange={(e) => setNote(e.target.value)}
                  placeholder="e.g. Tenant removed the bounced contact list imported on 28 Sep." />
        {row.held_count > 0 && (
          <fieldset className="space-y-1 text-sm">
            <legend className="font-medium">{row.held_count} held email{row.held_count === 1 ? "" : "s"}</legend>
            <label className="flex items-center gap-2">
              <input type="radio" name="held" checked={release === "release"} onChange={() => setRelease("release")} />
              Send them now (re-queued)
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="held" checked={release === "discard"} onChange={() => setRelease("discard")} />
              Discard them (recorded as not sent)
            </label>
          </fieldset>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={!note.trim() || release === null || resume.isPending}
            onClick={() => resume.mutate({ domainId: row.domain_id, note, releaseHeld: release === "release" }, {
              onSuccess: (r) => {
                const extra = r ? (r.held_released ? `, ${r.held_released} released` : r.held_discarded ? `, ${r.held_discarded} discarded` : "") : "";
                toast.success(`${row.domain} resumed${extra}`);
                onClose();
              },
              onError: (e) => toast.error((e as Error).message),
            })}
          >
            {resume.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Resume
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RemoveDialog({ row, onClose }: { row: PlatformDomainRow; onClose: () => void }) {
  const remove = usePlatformRemoveEmailDomain();
  const [typed, setTyped] = useState("");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove {row.domain} from {row.tenant_name}</DialogTitle>
          <DialogDescription>
            Deletes the domain from Amazon SES and frees it for another organisation (for example, one that claimed a
            domain it does not own). {row.tenant_name}'s email goes from the platform address straight away and any
            held email is discarded. Type the domain to confirm.
          </DialogDescription>
        </DialogHeader>
        <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={row.domain} aria-label="Type the domain to confirm" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            variant="destructive" disabled={normaliseDomain(typed) !== row.domain || remove.isPending}
            onClick={() => remove.mutate({ domainId: row.domain_id, confirmDomain: typed }, {
              onSuccess: (r) => {
                toast.success(`${row.domain} removed`);
                if (r?.warning) toast.warning(r.warning);
                onClose();
              },
              onError: (e) => toast.error((e as Error).message),
            })}
          >
            {remove.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Remove
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReleaseDialog({ onClose }: { onClose: () => void }) {
  const release = useReleaseEmailDomainForTransfer();
  const [domain, setDomain] = useState("");
  const [note, setNote] = useState("");
  const invalid = domain.trim() ? domainRejection(domain) : null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Release a domain for a new owner</DialogTitle>
          <DialogDescription>
            A domain another organisation once verified cannot be added by anyone else, because its DNS may still carry
            that organisation's DKIM records. Once you have confirmed who owns it now, release it here. The history is kept.
          </DialogDescription>
        </DialogHeader>
        <Label htmlFor="release-domain">Domain</Label>
        <Input id="release-domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.com.au" />
        {invalid && <p className="text-xs text-destructive">{invalid}</p>}
        <Label htmlFor="release-note">How the new owner was confirmed</Label>
        <Textarea id="release-note" value={note} onChange={(e) => setNote(e.target.value)} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={!domain.trim() || !!invalid || !note.trim() || release.isPending}
            onClick={() => release.mutate({ domain: normaliseDomain(domain), note }, {
              onSuccess: () => { toast.success(`${normaliseDomain(domain)} released`); onClose(); },
              onError: (e) => toast.error((e as Error).message),
            })}
          >
            {release.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Release
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Platform admin: every tenant's active sending domain, its status, 7-day rates and pause state. */
export default function TenantEmailDomains() {
  const list = usePlatformEmailDomains();
  const [pausing, setPausing] = useState<PlatformDomainRow | null>(null);
  const [resuming, setResuming] = useState<PlatformDomainRow | null>(null);
  const [removing, setRemoving] = useState<PlatformDomainRow | null>(null);
  const [releasing, setReleasing] = useState(false);

  return (
    <div className="space-y-4">
      <Helmet><title>Tenant email domains — ProtectorCare</title></Helmet>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Tenant email domains</h1>
        <p className="text-sm text-muted-foreground">
          Sending domains tenants have connected, with 7-day hard-bounce and complaint rates. A domain over the limits
          pauses automatically; only a platform admin resumes it. A claim that has not verified within 7 days of being
          added expires and is removed automatically; only the tenant's own company admins can add a domain.
        </p>
        <Button size="sm" variant="outline" className="mt-2" onClick={() => setReleasing(true)}>Release a domain for a new owner</Button>
      </div>
      {list.isLoading && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</p>}
      {list.error && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Could not load tenant email domains</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {(list.error as Error).message}
            <Button size="sm" variant="outline" onClick={() => list.refetch()}>Try again</Button>
          </AlertDescription>
        </Alert>
      )}
      {list.data && list.data.length === 0 && (
        <p className="text-sm text-muted-foreground">No tenant has connected a sending domain.</p>
      )}
      {list.data && list.data.length > 0 && (
        <Card>
          <CardContent className="overflow-x-auto p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tenant</TableHead>
                  <TableHead>Domain</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Sent (7d)</TableHead>
                  <TableHead className="text-right">Bounce</TableHead>
                  <TableHead className="text-right">Complaint</TableHead>
                  <TableHead className="text-right">Held</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.data.map((r) => (
                  <TableRow key={r.domain_id}>
                    <TableCell>{r.tenant_name}</TableCell>
                    <TableCell className="font-mono text-xs">{r.domain}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        <Badge variant={r.status === "verified" ? "default" : r.status === "failed" ? "destructive" : "secondary"}>{r.status}</Badge>
                        {r.paused_at && <Badge variant="destructive" title={r.paused_reason ?? undefined}>{r.paused_auto ? "auto-paused" : "paused"}</Badge>}
                      </div>
                      <div className="text-xs text-muted-foreground">DKIM {r.dkim_status.toLowerCase()} · MAIL FROM {r.mail_from_status.toLowerCase()}</div>
                      {r.claim_expires_at && (
                        <div className="text-xs font-medium text-muted-foreground" data-testid="admin-claim-expiry">
                          Unverified claim · {claimExpiryText(r.claim_expires_at)}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">{r.sent_7d}</TableCell>
                    <TableCell className="text-right">{pct(r.bounce_rate)} <span className="text-xs text-muted-foreground">({r.hard_bounces_7d})</span></TableCell>
                    <TableCell className="text-right">{pct(r.complaint_rate, 3)} <span className="text-xs text-muted-foreground">({r.complaints_7d})</span></TableCell>
                    <TableCell className="text-right">{r.held_count}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        {r.paused_at
                          ? <Button size="sm" onClick={() => setResuming(r)}>Review &amp; resume</Button>
                          : <Button size="sm" variant="outline" onClick={() => setPausing(r)}>Pause</Button>}
                        <Button size="sm" variant="ghost" onClick={() => setRemoving(r)}>Remove</Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
      {pausing && <PauseDialog row={pausing} onClose={() => setPausing(null)} />}
      {resuming && <ResumeDialog row={resuming} onClose={() => setResuming(null)} />}
      {removing && <RemoveDialog row={removing} onClose={() => setRemoving(null)} />}
      {releasing && <ReleaseDialog onClose={() => setReleasing(false)} />}
    </div>
  );
}
