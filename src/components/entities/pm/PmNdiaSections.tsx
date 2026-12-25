// Plan Manager — NDIA claiming sections (Desktop design: claims, submission queue, rejections,
// remittance). The firm claims under its own NDIS registration; see use-pm-ndia.ts for the RPCs.
import { orgToday } from "@/lib/org-date";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { Tag, WorkspaceCard } from "@/components/workspace/primitives";
import { mapRejection } from "@/lib/claim-rejection-map";
import { batchesFromClaims, claimableInvoiceIds, openRejections, rejectionStats, type PmNdiaClaim } from "@/lib/pm-ndia";
import {
  useCancelClaim, useDraftClaims, useExportClaims, useImportOutcomes, usePmNdiaClaims, usePmPayees, usePmReviews, usePriceCap,
  type ClaimLineInput, type PmPayee, type PmReview,
} from "@/hooks/use-pm-ndia";
import {
  useAlertCoordinator, usePmClaimsBoard, useReexportBatch, useRemittanceExceptions, useResolveRemittanceException, type RemittanceException,
} from "@/hooks/use-pm-design";
import PmPaymentRunPanel from "@/components/entities/PmPaymentRunPanel";
import { useAlertedClaims, useInvoiceLines } from "@/hooks/use-pm-gaps";
import { claimLinesFromInvoice } from "@/lib/pm-intake-lines";
import { PmRemittanceAdviceDialog } from "./PmRemittanceAdvice";

const aud = (n: number | null | undefined) =>
  n == null ? "—" : Number(n).toLocaleString("en-AU", { style: "currency", currency: "AUD" });
const day = (iso: string | null) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "—");
const today = () => orgToday();

function Loading() {
  return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
}
/** A failed read is an error, never an empty list. */
function LoadError({ what, errors }: { what: string; errors: Array<unknown> }) {
  const e = errors.find(Boolean) as Error | undefined;
  return <p className="py-8 text-center text-sm text-destructive">Couldn’t load {what}{e?.message ? `: ${e.message}` : "."}</p>;
}
function SubHead({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-2 mt-6 text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground first:mt-0">{children}</h2>;
}

/** Who the firm pays for an invoice — PRTCAS for subcontractor deliveries (PRTCAS keeps its fee and
 *  pays the subcontractor), otherwise the provider in full. */
function PayeeTag({ payee }: { payee: PmPayee | undefined }) {
  if (!payee) return <span className="text-xs text-muted-foreground">—</span>;
  if (payee.must_bill_via_prtcas) return <Tag tone="accent">PRTCAS subcontractor — must bill through PRTCAS</Tag>;
  return payee.via_prtcas_subcontractor
    ? <Tag tone="outline">Pay {payee.payee_name ?? "PRTCAS"} — PRTCAS subcontractor</Tag>
    : <Tag tone="neutral">Pay {payee.payee_name ?? "provider"} in full</Tag>;
}

// ── Draft claim dialog ─────────────────────────────────────────────────────────────────────────────
const blankLine = (): ClaimLineInput => ({
  support_item_number: "", delivered_from: today(), delivered_to: today(), hours: null, quantity: null,
  unit_price: 0, geography: "national", gst_code: "P2", provider_registered: false,
});

export function CapHint({ line }: { line: ClaimLineInput }) {
  const cap = usePriceCap(line.support_item_number, line.delivered_from, line.geography, line.provider_registered);
  if (!line.support_item_number.trim()) return null;
  if (cap.isLoading) return <span className="text-[11px] text-muted-foreground">Checking price limit…</span>;
  if (cap.isError) return <span className="text-[11px] text-destructive">Couldn’t check the price limit. The claim is still checked when you draft it.</span>;
  if (cap.data?.basis === "registered_only") {
    return (
      <span className="text-[11px] font-semibold text-sidebar-primary">
        Only a provider registered with the NDIS Commission for registration group {cap.data.registration_group} can claim this support.
      </span>
    );
  }
  if (cap.data?.cap == null) return <span className="text-[11px] text-muted-foreground">No price limit (quotable) or item not in the catalogue for that date.</span>;
  const limit = Number(cap.data.cap);
  const over = line.unit_price > limit;
  const unregistered = cap.data.basis === "unregistered";
  return (
    <span className={over ? "text-[11px] font-semibold text-sidebar-primary" : "text-[11px] text-muted-foreground"}>
      Price limit {aud(limit)}
      {unregistered && ` for a provider not registered for group ${cap.data.registration_group} (registered: ${aud(cap.data.registered_cap)})`}
      {over ? " — this line is over the limit" : " ✓"}
    </span>
  );
}

export function DraftClaimDialog({ review, onClose }: { review: PmReview | null; onClose: () => void }) {
  const draft = useDraftClaims();
  const [lines, setLines] = useState<ClaimLineInput[]>([blankLine()]);
  const [unitMode, setUnitMode] = useState<Array<"hours" | "quantity">>(["hours"]);
  // Start from the invoice's own lines (entered at intake, or billed from shifts) rather than re-keying.
  const invoiceLines = useInvoiceLines(review?.invoice_id ?? null);
  const [seededFor, setSeededFor] = useState<string | null>(null);
  useEffect(() => {
    if (!review || seededFor === review.invoice_id) return;
    // A different invoice whose lines couldn't be read must not keep the previous invoice's lines.
    if (invoiceLines.error) { setSeededFor(review.invoice_id); setLines([blankLine()]); setUnitMode(["hours"]); return; }
    if (!invoiceLines.data) return;
    setSeededFor(review.invoice_id);
    if (invoiceLines.data.length === 0) { setLines([blankLine()]); setUnitMode(["hours"]); return; }
    const seeded = claimLinesFromInvoice(invoiceLines.data, today());
    setLines(seeded);
    setUnitMode(seeded.map((l) => (l.hours != null ? "hours" : "quantity")));
  }, [review, seededFor, invoiceLines.data, invoiceLines.error]);
  // Lines on screen belong to this invoice (never the previous one's while this one's load).
  const ready = !!review && seededFor === review.invoice_id;
  const set = (i: number, patch: Partial<ClaimLineInput>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const lineTotal = (l: ClaimLineInput) => Math.round((l.hours ?? l.quantity ?? 0) * l.unit_price * 100) / 100;
  const sum = lines.reduce((s, l) => s + lineTotal(l), 0);
  const limit = Number(review?.invoice_total ?? 0);
  const complete = lines.every((l) => l.support_item_number.trim() && l.delivered_from && l.unit_price > 0 && ((l.hours ?? 0) > 0) !== ((l.quantity ?? 0) > 0));

  const submit = () => {
    if (!review) return;
    draft.mutate({ invoiceId: review.invoice_id, lines }, { onSuccess: () => { setLines([blankLine()]); setUnitMode(["hours"]); setSeededFor(null); onClose(); } });
  };

  return (
    <Dialog open={!!review} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Claim from the NDIA — {review?.invoice_number ?? "invoice"}</DialogTitle>
          <DialogDescription>
            {review?.participant_name} · {review?.provider_name} · invoice {aud(review?.invoice_total)}. One line per support item and delivery period, exactly as the NDIA will see it.
          </DialogDescription>
        </DialogHeader>
        {invoiceLines.error ? (
          <p className="text-xs text-destructive">Couldn’t load the invoice’s lines ({(invoiceLines.error as Error).message}) — enter them below.</p>
        ) : invoiceLines.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading the invoice’s lines…</p>
        ) : (invoiceLines.data?.length ?? 0) > 0 ? (
          <p className="text-xs text-muted-foreground">
            Started from the invoice’s {invoiceLines.data!.length} line{invoiceLines.data!.length === 1 ? "" : "s"} — check each one before drafting.
            {invoiceLines.data!.some((l) => Number(l.tax_rate ?? 0) > 0) && " The provider charged GST on some lines: they start as P1 at the provider’s GST-exclusive rate — check the GST code and price for each."}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          From 1 January 2027 a provider that is not registered with the NDIS Commission for a support’s registration group
          has lower price limits for some supports. Check the NDIS Provider Register and mark a line “Registered for this
          support” only when the provider holds that group.
        </p>
        <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
          {ready && lines.map((l, i) => (
            <div key={i} className="space-y-2 bg-card p-3">
              <div className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr_auto]">
                <div className="space-y-1">
                  <Label className="text-xs">Support item</Label>
                  <Input placeholder="01_011_0107_1_1" value={l.support_item_number} onChange={(e) => set(i, { support_item_number: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">From</Label>
                  <Input type="date" value={l.delivered_from} onChange={(e) => set(i, { delivered_from: e.target.value, delivered_to: l.delivered_to < e.target.value ? e.target.value : l.delivered_to })} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">To</Label>
                  <Input type="date" min={l.delivered_from} value={l.delivered_to} onChange={(e) => set(i, { delivered_to: e.target.value })} />
                </div>
                <Button variant="ghost" size="icon" className="self-end" aria-label="Remove line" disabled={lines.length === 1}
                  onClick={() => { setLines((ls) => ls.filter((_, j) => j !== i)); setUnitMode((m) => m.filter((_, j) => j !== i)); }}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
                <div className="space-y-1">
                  <Label className="text-xs">Measured in</Label>
                  <Select value={unitMode[i] ?? "hours"} onValueChange={(v) => { setUnitMode((m) => m.map((x, j) => (j === i ? (v as "hours" | "quantity") : x))); set(i, { hours: null, quantity: null }); }}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="hours">Hours</SelectItem><SelectItem value="quantity">Quantity</SelectItem></SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">{(unitMode[i] ?? "hours") === "hours" ? "Hours" : "Quantity"}</Label>
                  <Input type="number" min={0} step={0.25}
                    value={((unitMode[i] ?? "hours") === "hours" ? l.hours : l.quantity) ?? ""}
                    onChange={(e) => { const v = e.target.value === "" ? null : Number(e.target.value); set(i, (unitMode[i] ?? "hours") === "hours" ? { hours: v, quantity: null } : { quantity: v, hours: null }); }} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Unit price</Label>
                  <Input type="number" min={0} step={0.01} value={l.unit_price || ""} onChange={(e) => set(i, { unit_price: Number(e.target.value) })} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Location</Label>
                  <Select value={l.geography} onValueChange={(v) => set(i, { geography: v as ClaimLineInput["geography"] })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="national">National</SelectItem>
                      <SelectItem value="remote">Remote</SelectItem>
                      <SelectItem value="very_remote">Very remote</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Provider</Label>
                  <Select value={l.provider_registered ? "registered" : "unregistered"}
                    onValueChange={(v) => set(i, { provider_registered: v === "registered" })}>
                    <SelectTrigger aria-label="Provider registration for this support"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unregistered">Not registered</SelectItem>
                      <SelectItem value="registered">Registered for this support</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">GST</Label>
                  <Select value={l.gst_code} onValueChange={(v) => set(i, { gst_code: v as ClaimLineInput["gst_code"] })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="P2">P2 — GST free</SelectItem>
                      <SelectItem value="P1">P1 — taxable</SelectItem>
                      <SelectItem value="P5">P5 — out of scope</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <CapHint line={l} />
                <span className="text-xs tabular-nums">Line {aud(lineTotal(l))}</span>
              </div>
            </div>
          ))}
          <Button variant="outline" className="h-9" onClick={() => { setLines((ls) => [...ls, blankLine()]); setUnitMode((m) => [...m, "hours"]); }}>
            <Plus className="mr-1 h-4 w-4" /> Add line
          </Button>
        </div>
        <p className={sum > limit + 0.01 ? "text-sm font-semibold text-sidebar-primary" : "text-sm text-muted-foreground"}>
          Claiming {aud(sum)} of {aud(limit)}{sum > limit + 0.01 ? " — more than the invoice" : ""}
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!ready || !complete || sum > limit + 0.01 || draft.isPending} onClick={submit}>{draft.isPending ? "Drafting…" : "Draft claim lines"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CloseLineDialog({ claim, onClose }: { claim: PmNdiaClaim | null; onClose: () => void }) {
  const cancel = useCancelClaim();
  const [reason, setReason] = useState("");
  return (
    <Dialog open={!!claim} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Close {claim?.claim_reference}</DialogTitle>
          <DialogDescription>{claim?.status === "draft" ? "The draft is withdrawn and never sent to the NDIA." : "The rejected line won’t be re-claimed. The invoice can be claimed again with new lines."}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <Label htmlFor="close-reason">Reason</Label>
          <Textarea id="close-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!reason.trim() || cancel.isPending} onClick={() => claim && cancel.mutate({ claimId: claim.id, reason }, { onSuccess: () => { setReason(""); onClose(); } })}>Close line</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Submission queue ──────────────────────────────────────────────────────────────────────────────
// Design: "PRODA / B2B API batches with automatic retry". Live B2B lodgement needs Services Australia
// vendor registration, so a batch is the NDIA bulk payment request file: drafted lines are exported,
// uploaded by the firm in myplace, and the NDIA's results are imported back. "Retry" re-downloads the
// lines of a batch that are still waiting for a result.
export function PmSubmissionsSection({ entityId, canAct }: { entityId: string | null; canAct: boolean }) {
  const claims = usePmNdiaClaims(entityId);
  const exportClaims = useExportClaims(entityId);
  const importOutcomes = useImportOutcomes(entityId);
  const reexport = useReexportBatch(entityId);
  const fileRef = useRef<HTMLInputElement>(null);
  const [closing, setClosing] = useState<PmNdiaClaim | null>(null);
  const [picked, setPicked] = useState<Set<string> | null>(null);

  if (!entityId) return <p className="text-sm text-muted-foreground">NDIA claiming is managed by your firm’s administrators.</p>;
  if (claims.isLoading) return <Loading />;
  if (claims.error) return <LoadError what="your NDIA claims" errors={[claims.error]} />;

  const all = claims.data ?? [];
  const drafts = all.filter((c) => c.status === "draft");
  const batches = batchesFromClaims(all);
  // Every draft is selected until the user narrows it.
  const chosen = picked ?? new Set(drafts.map((d) => d.id));
  const selected = drafts.filter((d) => chosen.has(d.id));
  const selTotal = selected.reduce((t, c) => t + Number(c.total), 0);

  return (
    <div className="space-y-3">
      {drafts.length > 0 && (
        <WorkspaceCard
          kicker={`Drafts · ${drafts.length} line item${drafts.length === 1 ? "" : "s"} · ${aud(drafts.reduce((t, c) => t + Number(c.total), 0))}`}
          title="Validated — ready for the next NDIA upload"
          meta="Checked against the NDIS price limits when drafted. Export the bulk payment request file and upload it in the myplace provider portal."
          tag="Queued"
          tone="neutral"
          actions={canAct ? (
            <Button className="min-h-[42px]" disabled={selected.length === 0 || exportClaims.isPending}
              onClick={() => exportClaims.mutate(selected.map((d) => d.id), { onSuccess: () => setPicked(null) })}>
              {exportClaims.isPending ? "Exporting…" : `Export ${selected.length} · ${aud(selTotal)}`}
            </Button>
          ) : null}
        />
      )}
      {drafts.length > 0 && (
        <Table>
          <TableHeader><TableRow>
            <TableHead className="w-8" /><TableHead>Reference</TableHead><TableHead>Participant</TableHead><TableHead>Item</TableHead>
            <TableHead>Delivered</TableHead><TableHead className="text-right">Unit / limit</TableHead><TableHead className="text-right">Total</TableHead><TableHead />
          </TableRow></TableHeader>
          <TableBody>
            {drafts.map((c) => (
              <TableRow key={c.id}>
                <TableCell>
                  {canAct && <Checkbox aria-label={`Include ${c.claim_reference}`} checked={chosen.has(c.id)}
                    onCheckedChange={(v) => { const n = new Set(chosen); if (v) n.add(c.id); else n.delete(c.id); setPicked(n); }} />}
                </TableCell>
                <TableCell className="text-[13px] font-semibold">{c.claim_reference}</TableCell>
                <TableCell className="text-[13px]">{c.participant_name}</TableCell>
                <TableCell className="text-[13px]">{c.support_item_number}</TableCell>
                <TableCell className="text-[13px]">{day(c.delivered_from)}{c.delivered_to !== c.delivered_from ? ` – ${day(c.delivered_to)}` : ""} · {c.hours != null ? `${Number(c.hours)} h` : `× ${Number(c.quantity)}`}</TableCell>
                <TableCell className="text-right text-[13px] tabular-nums">{aud(c.unit_price)} / {c.price_cap != null ? aud(c.price_cap) : "quotable"}</TableCell>
                <TableCell className="text-right text-[13px] tabular-nums">{aud(c.total)}</TableCell>
                <TableCell className="text-right">{canAct && <Button variant="ghost" className="h-8 px-2 text-xs" onClick={() => setClosing(c)}>Withdraw</Button>}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {batches.length === 0 && drafts.length === 0 && (
        <p className="text-sm text-muted-foreground">Nothing queued. Approved invoices get a <b>Draft claim</b> button on the Claims board.</p>
      )}
      {batches.map((b) => {
        const tag = b.awaiting === b.lines ? { t: "Awaiting results", tone: "outline" as const }
          : b.awaiting > 0 ? { t: "Partial", tone: "outline" as const }
          : b.rejected > 0 ? { t: `${b.rejected} rejected`, tone: "accent" as const }
          : { t: "Paid", tone: "neutral" as const };
        return (
          <WorkspaceCard
            key={b.batch_number}
            kicker={`${b.batch_number} · ${b.lines} line item${b.lines === 1 ? "" : "s"} · ${aud(b.total)}`}
            title={b.awaiting === b.lines ? `Exported ${day(b.exported_at)} · awaiting NDIA results` : `Exported ${day(b.exported_at)} · ${b.paid} accepted · ${b.rejected} rejected`}
            meta={b.awaiting > 0
              ? `${b.awaiting} line${b.awaiting === 1 ? "" : "s"} waiting for a result. If the upload failed in myplace, download the file again and re-upload.`
              : `NDIA paid ${aud(b.paidAmount)}${b.rejected ? " · rejected lines are under Rejections" : ""}`}
            tag={tag.t}
            tone={tag.tone}
            actions={canAct && b.awaiting > 0 ? (
              <Button variant="outline" className="min-h-[42px]" disabled={reexport.isPending} onClick={() => reexport.mutate(b.batch_number)}>Retry — download again</Button>
            ) : null}
          />
        );
      })}

      {canAct && (
        <div className="flex flex-wrap items-center gap-3 pt-2">
          <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) importOutcomes.mutate(f); e.target.value = ""; }} />
          <Button variant="outline" className="min-h-[42px]" disabled={importOutcomes.isPending} onClick={() => fileRef.current?.click()}>
            {importOutcomes.isPending ? "Importing…" : "Import NDIA results"}
          </Button>
          <p className="text-xs text-muted-foreground">The payment results file from myplace — each line is matched on its claim reference.</p>
        </div>
      )}
      <CloseLineDialog claim={closing} onClose={() => setClosing(null)} />
    </div>
  );
}

// ── Rejections ────────────────────────────────────────────────────────────────────────────────────
const MYPLACE_URL = "https://proda.humanservices.gov.au/";

export function PmRejectionsSection({ entityId, canAct }: { entityId: string | null; canAct: boolean }) {
  const claims = usePmNdiaClaims(entityId);
  const reviews = usePmReviews();
  const cancel = useCancelClaim();
  const alert = useAlertCoordinator();
  const alertedQ = useAlertedClaims(entityId);
  const [drafting, setDrafting] = useState<PmReview | null>(null);
  const [closing, setClosing] = useState<PmNdiaClaim | null>(null);
  // Coordinators already alerted — from the claim's own event log, plus any alerted just now.
  const [alertedNow, setAlerted] = useState<Set<string>>(new Set());
  const alerted = new Set([...(alertedQ.data ?? []).map((a) => a.claim_id), ...alertedNow]);

  if (!entityId) return <p className="text-sm text-muted-foreground">NDIA claiming is managed by your firm’s administrators.</p>;
  if (claims.isLoading || reviews.isLoading || alertedQ.isLoading) return <Loading />;
  if (claims.error || reviews.error || alertedQ.error) return <LoadError what="rejections" errors={[claims.error, reviews.error, alertedQ.error]} />;

  const all = claims.data ?? [];
  const stats = rejectionStats(all);
  // A line already re-claimed is history, not an open rejection.
  const rejected = openRejections(all);
  const claimable = new Set(claimableInvoiceIds([...new Set(rejected.map((c) => c.invoice_id))], all));
  const reviewBy = new Map((reviews.data ?? []).map((r) => [r.invoice_id, r]));

  const action = (c: PmNdiaClaim) => {
    if (!canAct) return null;
    const cause = mapRejection({ rejectCode: c.reject_code, rejectReason: c.reject_reason, supportItemNumber: c.support_item_number });
    const btn = "h-[34px] px-2.5 text-xs";
    if (cause.key === "duplicate_claim") {
      return <Button variant="outline" className={btn} disabled={cancel.isPending}
        onClick={() => cancel.mutate({ claimId: c.id, reason: "Duplicate claim — the original line is already paid" })}>Void</Button>;
    }
    if (cause.key === "no_funds") {
      return alerted.has(c.id)
        ? <Button variant="outline" className={btn} disabled>Coordinator alerted ✓</Button>
        : <Button variant="outline" className={btn} disabled={alert.isPending}
            onClick={() => alert.mutate(c.id, { onSuccess: () => setAlerted((s) => new Set(s).add(c.id)) })}>Alert coordinator</Button>;
    }
    if (cause.key === "service_booking_missing") {
      return <Button variant="outline" className={btn} asChild><a href={MYPLACE_URL} target="_blank" rel="noopener noreferrer">Open myplace</a></Button>;
    }
    const review = reviewBy.get(c.invoice_id);
    if (review && claimable.has(c.invoice_id)) return <Button variant="outline" className={btn} onClick={() => setDrafting(review)}>Fix & re-claim</Button>;
    return <Button variant="outline" className={btn} onClick={() => setClosing(c)}>Close</Button>;
  };

  return (
    <div>
      <div className="mb-5 grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        {[
          { k: "Rejection rate", v: stats.rate30d == null ? "—" : `${(stats.rate30d * 100).toFixed(1)}%`, sub: "last 30 days" },
          { k: "Open rejections", v: String(stats.open), sub: `${claimable.size} ready to re-claim` },
          { k: "Avg fix time", v: stats.avgFixDays == null ? "—" : `${stats.avgFixDays} d`, sub: "from rejection to re-claim" },
          { k: "Recovered", v: aud(stats.recovered), sub: "this quarter" },
        ].map((s) => (
          <div key={s.k} className="bg-card p-3.5">
            <div className="text-[10px] uppercase tracking-[0.1em] text-primary">{s.k}</div>
            <div className="mt-1 text-[26px] font-bold leading-tight tabular-nums">{s.v}</div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">{s.sub}</div>
          </div>
        ))}
      </div>
      {rejected.length === 0 ? <p className="text-sm text-muted-foreground">No open rejections.</p> : (
        <Table>
          <TableHeader><TableRow><TableHead>Code</TableHead><TableHead>Meaning</TableHead><TableHead>Claim</TableHead><TableHead>Fix</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>
            {rejected.map((c) => {
              const cause = mapRejection({ rejectCode: c.reject_code, rejectReason: c.reject_reason, supportItemNumber: c.support_item_number });
              return (
                <TableRow key={c.id}>
                  <TableCell><Tag tone="accent">{c.reject_code ?? "—"}</Tag></TableCell>
                  <TableCell className="text-[13px]">{c.reject_reason ?? cause.label}</TableCell>
                  <TableCell className="text-[13px]">{c.invoice_number ?? c.claim_reference} · {aud(c.total)}<div className="text-xs text-muted-foreground">{c.participant_name} · {c.claim_reference}</div></TableCell>
                  <TableCell className="text-[13px]">{cause.suggestedAction}</TableCell>
                  <TableCell className="whitespace-nowrap text-right">{action(c)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <p className="mt-2 text-[11px] text-muted-foreground">Re-claiming opens once every line of the invoice is rejected or closed, so the same support is never claimed twice.</p>
      <DraftClaimDialog review={drafting} onClose={() => setDrafting(null)} />
      <CloseLineDialog claim={closing} onClose={() => setClosing(null)} />
    </div>
  );
}

// ── Remittance ────────────────────────────────────────────────────────────────────────────────────
export function PmRemittanceSection({ entityId, canAct }: { entityId: string | null; canAct: boolean }) {
  const claims = usePmNdiaClaims(entityId);
  const payees = usePmPayees(entityId);
  const board = usePmClaimsBoard(entityId);
  const exceptions = useRemittanceExceptions(entityId);
  const resolve = useResolveRemittanceException();
  const [investigating, setInvestigating] = useState<RemittanceException | null>(null);
  const [note, setNote] = useState("");
  const [payFor, setPayFor] = useState<{ id: string; n: number } | null>(null);
  const [receiptFor, setReceiptFor] = useState<string | null>(null);
  const payRef = useRef<HTMLDivElement>(null);

  if (!entityId) return <p className="text-sm text-muted-foreground">Remittances are managed by your firm’s administrators.</p>;
  // The board says whether the provider is paid yet — wait for it rather than guess "Provider paid".
  if (claims.isLoading || exceptions.isLoading || board.isLoading || payees.isLoading) return <Loading />;
  if (claims.error || exceptions.error || board.error || payees.error) {
    return <LoadError what="remittances" errors={[claims.error, exceptions.error, board.error, payees.error]} />;
  }
  const payeeBy = new Map((payees.data ?? []).map((p) => [p.invoice_id, p]));
  const invBy = new Map((board.data ?? []).map((i) => [i.invoice_id, i]));
  const paid = (claims.data ?? []).filter((c) => c.status === "paid" || c.status === "partial");
  const open = (exceptions.data ?? []);

  const pay = (invoiceId: string) => {
    setPayFor({ id: invoiceId, n: Date.now() });
    toast.info("Ticked in the provider payment run below — create the run to pay it");
    requestAnimationFrame(() => payRef.current?.scrollIntoView({ behavior: "smooth" }));
  };

  return (
    <div>
      {paid.length === 0 && open.length === 0 ? <p className="text-sm text-muted-foreground">No NDIA payments recorded yet. Import results under Submission queue.</p> : (
        <Table>
          <TableHeader><TableRow><TableHead>Remittance line</TableHead><TableHead>Claim</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Match</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>
            {paid.map((c) => {
              const short = Number(c.payment_amount ?? 0) < Number(c.total) - 0.005;
              const inv = invBy.get(c.invoice_id);
              // Not on the board = settled (NDIA paid and the provider paid).
              const providerPaid = !inv || inv.invoice_paid;
              const payee = payeeBy.get(c.invoice_id);
              return (
                <TableRow key={c.id}>
                  <TableCell className="text-[13px]">{c.batch_number ?? "—"} · {day(c.outcome_at)}<div className="text-xs text-muted-foreground">{c.claim_reference}</div></TableCell>
                  <TableCell className="text-[13px]">{c.invoice_number ?? "Invoice"} · {c.participant_name}</TableCell>
                  <TableCell className="text-right text-[13px] tabular-nums">{aud(c.payment_amount)}</TableCell>
                  <TableCell>
                    {providerPaid ? <Tag tone="neutral">Provider paid</Tag>
                      : short ? <Tag tone="accent">Short {aud(Number(c.total) - Number(c.payment_amount ?? 0))}</Tag>
                      : <Tag tone="neutral">Matched</Tag>}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {canAct && providerPaid && <Button variant="outline" className="h-[34px] px-2.5 text-xs" onClick={() => setReceiptFor(c.invoice_id)}>Receipt</Button>}
                    {canAct && !providerPaid && (inv?.payment_run
                      ? <span className="text-xs text-muted-foreground">In {inv.payment_run}</span>
                      : payee?.must_bill_via_prtcas ? <PayeeTag payee={payee} />
                      : <Button variant="outline" className="h-[34px] px-2.5 text-xs" onClick={() => pay(c.invoice_id)}>Pay provider</Button>)}
                  </TableCell>
                </TableRow>
              );
            })}
            {open.map((x) => (
              <TableRow key={x.id}>
                <TableCell className="text-[13px]">NDIA results file · {day(x.imported_at)}<div className="text-xs text-muted-foreground">{x.claim_reference ?? "no reference"}</div></TableCell>
                <TableCell className="text-[13px]">{x.resolved_at ? x.resolution : "Unreferenced line — matches no claim"}</TableCell>
                <TableCell className="text-right text-[13px] tabular-nums">{x.amount != null ? aud(x.amount) : "—"}</TableCell>
                <TableCell>{x.resolved_at ? <Tag tone="neutral">Resolved</Tag> : <Tag tone="accent">Unmatched</Tag>}</TableCell>
                <TableCell className="text-right">
                  {canAct && !x.resolved_at && <Button variant="outline" className="h-[34px] px-2.5 text-xs" onClick={() => { setInvestigating(x); setNote(""); }}>Investigate</Button>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <p className="mt-2 text-[11px] text-muted-foreground">
        For supports delivered by a PRTCAS subcontractor you pay PRTCAS, which keeps its fee and pays the subcontractor; independent providers are paid in full.
      </p>

      {canAct && (
        <div ref={payRef} className="mt-6">
          <SubHead>Provider payments</SubHead>
          <PmPaymentRunPanel entityId={entityId} preselect={payFor} />
        </div>
      )}

      <PmRemittanceAdviceDialog invoiceId={receiptFor} onClose={() => setReceiptFor(null)} />
      <Dialog open={!!investigating} onOpenChange={(o) => { if (!o) setInvestigating(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Unmatched remittance line</DialogTitle>
            <DialogDescription>
              {investigating?.claim_reference ? `Reference ${investigating.claim_reference}` : "No claim reference"}
              {investigating?.amount != null ? ` · ${aud(investigating.amount)}` : ""}
              {investigating?.status ? ` · ${investigating.status}` : ""}
              {investigating?.reject_reason ? ` · ${investigating.reject_reason}` : ""}. It matched none of your exported claims. Record what you found — it stays with the line.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="remit-note">What you found</Label>
            <Textarea id="remit-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setInvestigating(null)}>Cancel</Button>
            <Button disabled={!note.trim() || resolve.isPending}
              onClick={() => investigating && resolve.mutate({ id: investigating.id, resolution: note }, { onSuccess: () => setInvestigating(null) })}>
              Mark resolved
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
