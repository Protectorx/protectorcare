// Plan Manager — NDIA claiming sections (Desktop design: claims, submission queue, rejections,
// remittance). The firm claims under its own NDIS registration; see use-pm-ndia.ts for the RPCs.
import { useMemo, useRef, useState } from "react";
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
import { batchesFromClaims, claimableInvoiceIds, rejectionStats, type PmNdiaClaim } from "@/lib/pm-ndia";
import {
  useCancelClaim, useDraftClaims, useExportClaims, useImportOutcomes, usePmNdiaClaims, usePmPayees, usePmReviews, usePriceCap,
  type ClaimLineInput, type PmPayee, type PmReview,
} from "@/hooks/use-pm-ndia";

const aud = (n: number | null | undefined) =>
  n == null ? "—" : Number(n).toLocaleString("en-AU", { style: "currency", currency: "AUD" });
const day = (iso: string | null) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "—");
const today = () => new Date().toISOString().slice(0, 10);

function Loading() {
  return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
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
  unit_price: 0, geography: "national", gst_code: "P2",
});

function CapHint({ line }: { line: ClaimLineInput }) {
  const cap = usePriceCap(line.support_item_number, line.delivered_from, line.geography);
  if (!line.support_item_number.trim()) return null;
  if (cap.isLoading) return <span className="text-[11px] text-muted-foreground">Checking price limit…</span>;
  if (cap.data == null) return <span className="text-[11px] text-muted-foreground">No price limit (quotable) or item not in the catalogue for that date.</span>;
  const over = line.unit_price > Number(cap.data);
  return (
    <span className={over ? "text-[11px] font-semibold text-sidebar-primary" : "text-[11px] text-muted-foreground"}>
      Price limit {aud(Number(cap.data))} {over ? "— this line is over the limit" : "✓"}
    </span>
  );
}

export function DraftClaimDialog({ review, onClose }: { review: PmReview | null; onClose: () => void }) {
  const draft = useDraftClaims();
  const [lines, setLines] = useState<ClaimLineInput[]>([blankLine()]);
  const [unitMode, setUnitMode] = useState<Array<"hours" | "quantity">>(["hours"]);
  const set = (i: number, patch: Partial<ClaimLineInput>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const lineTotal = (l: ClaimLineInput) => Math.round((l.hours ?? l.quantity ?? 0) * l.unit_price * 100) / 100;
  const sum = lines.reduce((s, l) => s + lineTotal(l), 0);
  const limit = Number(review?.invoice_total ?? 0);
  const complete = lines.every((l) => l.support_item_number.trim() && l.delivered_from && l.unit_price > 0 && ((l.hours ?? 0) > 0) !== ((l.quantity ?? 0) > 0));

  const submit = () => {
    if (!review) return;
    draft.mutate({ invoiceId: review.invoice_id, lines }, { onSuccess: () => { setLines([blankLine()]); setUnitMode(["hours"]); onClose(); } });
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
        <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
          {lines.map((l, i) => (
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
              <div className="grid gap-2 sm:grid-cols-5">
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
          <Button disabled={!complete || sum > limit + 0.01 || draft.isPending} onClick={submit}>{draft.isPending ? "Drafting…" : "Draft claim lines"}</Button>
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

// ── NDIA claims ───────────────────────────────────────────────────────────────────────────────────
export function PmNdiaClaimsSection({ entityId, canAct }: { entityId: string | null; canAct: boolean }) {
  const claims = usePmNdiaClaims(entityId);
  const reviews = usePmReviews();
  const payees = usePmPayees(entityId);
  const exportClaims = useExportClaims(entityId);
  const [drafting, setDrafting] = useState<PmReview | null>(null);
  const [closing, setClosing] = useState<PmNdiaClaim | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const payeeBy = useMemo(() => new Map((payees.data ?? []).map((p) => [p.invoice_id, p])), [payees.data]);
  const approved = (reviews.data ?? []).filter((r) => r.decision === "approved");
  const claimable = new Set(claimableInvoiceIds(approved.map((r) => r.invoice_id), claims.data ?? []));
  const ready = approved.filter((r) => claimable.has(r.invoice_id) && !payeeBy.get(r.invoice_id)?.must_bill_via_prtcas);
  const drafts = (claims.data ?? []).filter((c) => c.status === "draft");
  const selected = drafts.filter((d) => picked.has(d.id)).map((d) => d.id);

  if (!entityId) return <p className="text-sm text-muted-foreground">NDIA claiming is managed by your firm’s administrators.</p>;
  if (claims.isLoading || reviews.isLoading) return <Loading />;

  return (
    <div>
      <SubHead>Ready to claim</SubHead>
      {ready.length === 0 ? <p className="text-sm text-muted-foreground">No approved invoices waiting for a claim.</p> : (
        <Table>
          <TableHeader><TableRow><TableHead>Invoice</TableHead><TableHead>Participant</TableHead><TableHead>Payee</TableHead><TableHead className="text-right">Total</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>
            {ready.map((r) => (
              <TableRow key={r.invoice_id}>
                <TableCell className="text-[13px] font-semibold">{r.invoice_number ?? "Invoice"}</TableCell>
                <TableCell className="text-[13px]">{r.participant_name ?? "—"}</TableCell>
                <TableCell><PayeeTag payee={payeeBy.get(r.invoice_id)} /></TableCell>
                <TableCell className="text-right text-[13px] tabular-nums">{aud(r.invoice_total)}</TableCell>
                <TableCell className="text-right">
                  {canAct && <Button variant="outline" className="h-[34px] px-2.5 text-xs" onClick={() => setDrafting(r)}>Draft claim</Button>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <SubHead>Drafts — validated, not yet sent</SubHead>
      {drafts.length === 0 ? <p className="text-sm text-muted-foreground">No draft lines.</p> : (
        <>
          <Table>
            <TableHeader><TableRow>
              <TableHead className="w-8" />
              <TableHead>Reference</TableHead><TableHead>Participant</TableHead><TableHead>Item</TableHead><TableHead>Delivered</TableHead>
              <TableHead className="text-right">Unit / limit</TableHead><TableHead className="text-right">Total</TableHead><TableHead />
            </TableRow></TableHeader>
            <TableBody>
              {drafts.map((c) => (
                <TableRow key={c.id}>
                  <TableCell>
                    {canAct && <Checkbox aria-label={`Select ${c.claim_reference}`} checked={picked.has(c.id)}
                      onCheckedChange={(v) => setPicked((s) => { const n = new Set(s); if (v) n.add(c.id); else n.delete(c.id); return n; })} />}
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
          {canAct && (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button className="min-h-[42px]" disabled={selected.length === 0 || exportClaims.isPending}
                onClick={() => exportClaims.mutate(selected, { onSuccess: () => setPicked(new Set()) })}>
                {exportClaims.isPending ? "Exporting…" : `Export ${selected.length || ""} for NDIA upload`}
              </Button>
              <Button variant="ghost" className="h-9 text-xs" onClick={() => setPicked(new Set(drafts.map((d) => d.id)))}>Select all</Button>
              <p className="text-xs text-muted-foreground">Downloads the NDIA bulk payment request file under your firm’s registration. Upload it in the myplace provider portal.</p>
            </div>
          )}
        </>
      )}

      <DraftClaimDialog review={drafting} onClose={() => setDrafting(null)} />
      <CloseLineDialog claim={closing} onClose={() => setClosing(null)} />
    </div>
  );
}

// ── Submission queue ──────────────────────────────────────────────────────────────────────────────
export function PmSubmissionsSection({ entityId, canAct }: { entityId: string | null; canAct: boolean }) {
  const claims = usePmNdiaClaims(entityId);
  const importOutcomes = useImportOutcomes(entityId);
  const fileRef = useRef<HTMLInputElement>(null);
  const batches = batchesFromClaims(claims.data ?? []);

  if (!entityId) return <p className="text-sm text-muted-foreground">NDIA claiming is managed by your firm’s administrators.</p>;
  if (claims.isLoading) return <Loading />;

  return (
    <div className="space-y-4">
      {canAct && (
        <div className="flex flex-wrap items-center gap-3">
          <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) importOutcomes.mutate(f); e.target.value = ""; }} />
          <Button className="min-h-[42px]" disabled={importOutcomes.isPending} onClick={() => fileRef.current?.click()}>
            {importOutcomes.isPending ? "Importing…" : "Import NDIA results"}
          </Button>
          <p className="text-xs text-muted-foreground">The payment results file from myplace — each line is matched on its claim reference.</p>
        </div>
      )}
      {batches.length === 0 ? <p className="text-sm text-muted-foreground">Nothing exported yet. Export drafts under NDIA claims.</p> : (
        <div className="flex flex-col gap-3">
          {batches.map((b) => {
            const tag = b.awaiting === b.lines ? { t: "Awaiting NDIA results", tone: "outline" as const }
              : b.awaiting > 0 ? { t: `Partial — ${b.awaiting} awaiting`, tone: "outline" as const }
              : b.rejected > 0 ? { t: `${b.rejected} rejected`, tone: "accent" as const }
              : { t: "All paid", tone: "neutral" as const };
            return (
              <WorkspaceCard
                key={b.batch_number}
                kicker={`${b.batch_number} · ${b.lines} line${b.lines === 1 ? "" : "s"} · ${aud(b.total)}`}
                title={b.awaiting === b.lines ? "Exported — waiting for the NDIA" : `${b.paid} paid · ${b.rejected} rejected${b.awaiting ? ` · ${b.awaiting} awaiting` : ""}`}
                meta={`Exported ${day(b.exported_at)}${b.paidAmount ? ` · NDIA paid ${aud(b.paidAmount)}` : ""}`}
                tag={tag.t}
                tone={tag.tone}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Rejections ────────────────────────────────────────────────────────────────────────────────────
export function PmRejectionsSection({ entityId, canAct }: { entityId: string | null; canAct: boolean }) {
  const claims = usePmNdiaClaims(entityId);
  const reviews = usePmReviews();
  const [drafting, setDrafting] = useState<PmReview | null>(null);
  const [closing, setClosing] = useState<PmNdiaClaim | null>(null);

  if (!entityId) return <p className="text-sm text-muted-foreground">NDIA claiming is managed by your firm’s administrators.</p>;
  if (claims.isLoading) return <Loading />;

  const all = claims.data ?? [];
  const stats = rejectionStats(all);
  const rejected = all.filter((c) => c.status === "rejected");
  const claimable = new Set(claimableInvoiceIds([...new Set(rejected.map((c) => c.invoice_id))], all));
  const reviewBy = new Map((reviews.data ?? []).map((r) => [r.invoice_id, r]));

  return (
    <div>
      <div className="mb-5 grid grid-cols-2 gap-3.5 lg:grid-cols-3">
        {[
          { k: "Rejection rate", v: stats.rate30d == null ? "—" : `${(stats.rate30d * 100).toFixed(1)}%`, sub: "results in the last 30 days" },
          { k: "Open rejections", v: String(stats.open), sub: `${claimable.size} invoice${claimable.size === 1 ? "" : "s"} ready to re-claim` },
          { k: "Recovered", v: aud(stats.recovered), sub: "paid on a later claim" },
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
              const review = reviewBy.get(c.invoice_id);
              return (
                <TableRow key={c.id}>
                  <TableCell>{c.reject_code ? <Tag tone="accent">{c.reject_code}</Tag> : "—"}</TableCell>
                  <TableCell className="text-[13px]">{cause.label}{c.reject_reason ? <div className="text-xs text-muted-foreground">{c.reject_reason}</div> : null}</TableCell>
                  <TableCell className="text-[13px]">{c.claim_reference} · {aud(c.total)}<div className="text-xs text-muted-foreground">{c.participant_name}</div></TableCell>
                  <TableCell className="text-[13px]">{cause.suggestedAction}</TableCell>
                  <TableCell className="space-x-1.5 whitespace-nowrap text-right">
                    {canAct && <Button variant="outline" className="h-[34px] px-2.5 text-xs" onClick={() => setClosing(c)}>Close</Button>}
                    {canAct && review && claimable.has(c.invoice_id) && (
                      <Button className="h-[34px] px-2.5 text-xs" onClick={() => setDrafting(review)}>Fix & re-claim</Button>
                    )}
                  </TableCell>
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
export function PmRemittanceSection({ entityId }: { entityId: string | null }) {
  const claims = usePmNdiaClaims(entityId);
  const payees = usePmPayees(entityId);
  if (!entityId) return <p className="text-sm text-muted-foreground">Remittances are managed by your firm’s administrators.</p>;
  if (claims.isLoading) return <Loading />;
  const payeeBy = new Map((payees.data ?? []).map((p) => [p.invoice_id, p]));
  const paid = (claims.data ?? []).filter((c) => c.status === "paid" || c.status === "partial");

  return (
    <div>
      {paid.length === 0 ? <p className="text-sm text-muted-foreground">No NDIA payments recorded yet. Import results under Submission queue.</p> : (
        <Table>
          <TableHeader><TableRow><TableHead>Claim</TableHead><TableHead className="text-right">Claimed</TableHead><TableHead className="text-right">NDIA paid</TableHead><TableHead>Match</TableHead><TableHead>Pay</TableHead></TableRow></TableHeader>
          <TableBody>
            {paid.map((c) => {
              const short = Number(c.payment_amount ?? 0) < Number(c.total) - 0.005;
              return (
                <TableRow key={c.id}>
                  <TableCell className="text-[13px]">{c.claim_reference} · {c.invoice_number}<div className="text-xs text-muted-foreground">{c.participant_name} · {day(c.outcome_at)}</div></TableCell>
                  <TableCell className="text-right text-[13px] tabular-nums">{aud(c.total)}</TableCell>
                  <TableCell className="text-right text-[13px] tabular-nums">{aud(c.payment_amount)}</TableCell>
                  <TableCell>{short ? <Tag tone="accent">Short {aud(Number(c.total) - Number(c.payment_amount ?? 0))}</Tag> : <Tag tone="neutral">Matched</Tag>}</TableCell>
                  <TableCell><PayeeTag payee={payeeBy.get(c.invoice_id)} /></TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <p className="mt-2 text-[11px] text-muted-foreground">
        Pay providers from Payments. For supports delivered by a PRTCAS subcontractor you pay PRTCAS, which keeps its fee and pays the subcontractor; independent providers are paid in full.
      </p>
    </div>
  );
}
