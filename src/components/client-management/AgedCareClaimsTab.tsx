import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { ClaimingGateBanner, useCanClaimDirectly } from "@/components/registration/ClaimingGate";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/EmptyState";
import { toast } from "sonner";
import {
  Plus, FileDown, Upload, Send, ClipboardCheck, CheckCircle2,
  AlertTriangle, AlertCircle, FileText, Loader2,
} from "lucide-react";
import {
  validateBatch, generateSahClaimCsv, parseSahPaymentOutcomes,
  type SahClaimRow, type RowValidationResult, type SahCapMap, type SahPriceCap,
} from "@/lib/agedcare-bulk-claim";

// ── Support at Home (aged-care) bulk-claim manager — the analogue of NDISClaimsManager.
//    Flow: build (from delivered service_records) → validate (fail-closed against loaded SaH
//    price caps) → export (DRAFT CSV) → mark submitted (STAGED, no live lodgement) → reconcile
//    (upload the payment outcome). All write actions are admin-gated. Currency is en-AU.
//    The claim engine (validation / CSV / outcome parsing) lives in agedcare-bulk-claim.ts and
//    is consumed as-is — nothing is re-implemented here.

const fmtAud = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const money = (n: unknown) => fmtAud.format(Number(n) || 0);
const round2 = (n: number) => Math.round(n * 100) / 100;

// ISO date (YYYY-MM-DD or timestamp) → DD/MM/YYYY, as the SaH engine expects.
function toDdMmYyyy(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = String(iso).split("T")[0];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

// Contribution percent may be stored as a fraction (0.15) or a percentage (15). Normalise to a
// fraction so participant_contribution = total * fraction is always correct.
function normalisePct(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n > 1 ? n / 100 : n;
}

const STATUS_ORDER = ["draft", "validated", "exported", "submitted", "paid", "rejected", "cancelled"] as const;
const statusVariant: Record<string, string> = {
  draft: "secondary", validated: "default", exported: "default",
  submitted: "default", paid: "default", rejected: "destructive", cancelled: "outline",
};

export function AgedCareClaimsTab() {
  const { tenant, user, hasRole } = useAuth();
  const tenantId = tenant?.id;
  // Registration gate: unregistered aged-care providers claim through their umbrella, not directly.
  const { canClaim: canClaimAged } = useCanClaimDirectly("aged_care");
  const isAdmin = hasRole("company_admin") || hasRole("platform_admin") || hasRole("manager");
  const qc = useQueryClient();
  const today = new Date().toISOString().split("T")[0];

  const [busy, setBusy] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>("all");

  // Build dialog
  const [buildOpen, setBuildOpen] = useState(false);
  const [selectedRecords, setSelectedRecords] = useState<string[]>([]);

  // Validate dialog
  const [validateOpen, setValidateOpen] = useState(false);
  const [validateRows, setValidateRows] = useState<Array<SahClaimRow & { _claimId: string }>>([]);
  const [validateResults, setValidateResults] = useState<RowValidationResult[]>([]);

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ["aged-care-claims"] });
    qc.invalidateQueries({ queryKey: ["sah-claimable-service-records"] });
  };

  // ── Data ─────────────────────────────────────────────────────────────────────
  // Existing aged-care claims (join client for name + masked aged-care id).
  const { data: claims = [], isLoading: claimsLoading } = useQuery({
    queryKey: ["aged-care-claims", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("aged_care_claims")
        .select("*, clients:client_id(name, aged_care_number_mask)")
        .eq("tenant_id", tenantId!)
        .order("created_at", { ascending: false })
        .limit(500);
      if (error) throw error;
      return (data ?? []) as any[];
    },
    enabled: !!tenantId,
  });

  // Current-effective, active SaH price caps → SahCapMap keyed by lowercased service_code.
  const { data: priceGuide = [] } = useQuery({
    queryKey: ["sah-price-guide", tenantId, today],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("sah_price_guide")
        .select("service_code, service_name, service_category, unit, price_cap, effective_from, effective_to, is_active")
        .eq("tenant_id", tenantId!).eq("is_active", true)
        .lte("effective_from", today)
        .or(`effective_to.is.null,effective_to.gte.${today}`)
        .order("effective_from", { ascending: false });
      if (error) throw error;
      return (data ?? []) as any[];
    },
    enabled: !!tenantId,
  });

  // Current-effective, active participant contribution rates (optional).
  const { data: contributionRates = [] } = useQuery({
    queryKey: ["sah-contribution-rates", tenantId, today],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("sah_contribution_rates")
        .select("service_category, means_test_class, contribution_percent, effective_from, effective_to, is_active")
        .eq("tenant_id", tenantId!).eq("is_active", true)
        .lte("effective_from", today)
        .or(`effective_to.is.null,effective_to.gte.${today}`)
        .order("effective_from", { ascending: false });
      if (error) throw error;
      return (data ?? []) as any[];
    },
    enabled: !!tenantId,
  });

  // Delivered aged-care services eligible to claim (approved | invoiced).
  const { data: claimableRecords = [] } = useQuery({
    queryKey: ["sah-claimable-service-records", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("service_records")
        .select("id, client_id, service_date, service_type, hours, rate, total, package_level, status, clients:client_id(name)")
        .eq("tenant_id", tenantId!)
        .in("status", ["approved", "invoiced"])
        .order("service_date", { ascending: false })
        .limit(500);
      if (error) throw error;
      return (data ?? []) as any[];
    },
    enabled: !!tenantId,
  });

  // ── Derived lookups ────────────────────────────────────────────────────────────
  const capMap: SahCapMap = useMemo(() => {
    const m = new Map<string, SahPriceCap>();
    for (const p of priceGuide) {
      const key = String(p.service_code ?? "").trim().toLowerCase();
      if (key && !m.has(key)) m.set(key, { priceCap: Number(p.price_cap), unit: String(p.unit ?? "") });
    }
    return m;
  }, [priceGuide]);

  const contribByCategory = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of contributionRates) {
      const key = String(r.service_category ?? "").trim().toLowerCase();
      if (key && !m.has(key)) m.set(key, normalisePct(r.contribution_percent));
    }
    return m;
  }, [contributionRates]);

  // Match a service_type to a loaded price-guide row by service_code first, then service_category.
  const matchPriceItem = (serviceType: string): any | null => {
    const st = String(serviceType ?? "").trim().toLowerCase();
    if (!st) return null;
    return priceGuide.find((p: any) => String(p.service_code ?? "").trim().toLowerCase() === st)
      || priceGuide.find((p: any) => String(p.service_category ?? "").trim().toLowerCase() === st)
      || null;
  };

  // Service records already claimed (any non-cancelled claim) must not be re-offered.
  const claimedRecordIds = useMemo(
    () => new Set(claims.filter((c: any) => c.status !== "cancelled" && c.service_record_id).map((c: any) => c.service_record_id)),
    [claims],
  );
  const unclaimedRecords = useMemo(
    () => claimableRecords.filter((r: any) => !claimedRecordIds.has(r.id)),
    [claimableRecords, claimedRecordIds],
  );

  // Map a persisted claim → a SahClaimRow (dates as DD/MM/YYYY) for validate / export.
  const claimToRow = (c: any): SahClaimRow & { _claimId: string } => ({
    _claimId: c.id,
    claimReference: c.claim_reference || `SAH-${String(c.id).replace(/-/g, "").slice(0, 8).toUpperCase()}`,
    agedCareId: c.clients?.aged_care_number_mask || "",
    participantName: c.clients?.name || "",
    serviceCode: c.service_code || "",
    serviceCategory: c.service_category || "",
    serviceDateFrom: toDdMmYyyy(c.service_date_from),
    serviceDateTo: toDdMmYyyy(c.service_date_to),
    quantity: c.quantity == null ? null : Number(c.quantity),
    unit: c.unit || "",
    unitPrice: Number(c.unit_price) || 0,
    participantContribution: Number(c.participant_contribution) || 0,
    subsidyAmount: Number(c.subsidy_amount) || 0,
    total: Number(c.total) || 0,
  });

  // Best-effort claim-event log (never blocks the main flow).
  const logEvent = async (e: {
    claimId?: string | null; claimReference?: string | null;
    fromStatus?: string | null; toStatus?: string | null;
    eventType: string; detail?: Record<string, unknown> | null;
  }) => {
    if (!tenantId) return;
    try {
      await dbUntyped.from("aged_care_claim_events").insert({
        tenant_id: tenantId,
        claim_id: e.claimId ?? null,
        claim_reference: e.claimReference ?? null,
        from_status: e.fromStatus ?? null,
        to_status: e.toStatus ?? null,
        event_type: e.eventType,
        detail: e.detail ?? null,
        created_by: user?.id ?? null,
      });
    } catch { /* event logging is best-effort */ }
  };

  // ── Mutations ────────────────────────────────────────────────────────────────
  // 1. Build draft claims from the selected service_records.
  const buildMut = useMutation({
    mutationFn: async () => {
      if (!tenantId || !user) throw new Error("No tenant");
      const chosen = unclaimedRecords.filter((r: any) => selectedRecords.includes(r.id));
      if (chosen.length === 0) throw new Error("Select at least one service record");
      let created = 0, skipped = 0, noCap = 0;
      for (const sr of chosen) {
        const item = matchPriceItem(sr.service_type);
        const serviceCode = item?.service_code || sr.service_type;
        const serviceCategory = item?.service_category || sr.service_type;
        const unit = item?.unit || "hour";
        const cap = item ? Number(item.price_cap) : null;
        if (cap == null) noCap++;
        const quantity = Number(sr.hours) || 0;
        const rate = Number(sr.rate) || 0;
        const unitPrice = cap != null ? Math.min(rate, cap) : rate;
        const total = round2(quantity * unitPrice);
        const pct = contribByCategory.get(String(serviceCategory).trim().toLowerCase()) ?? 0;
        const participantContribution = round2(total * pct);
        const subsidyAmount = round2(total - participantContribution);
        const claimReference = `SAH-${String(sr.id).replace(/-/g, "").slice(0, 8).toUpperCase()}`;

        const { data: inserted, error } = await dbUntyped.from("aged_care_claims").insert({
          tenant_id: tenantId,
          client_id: sr.client_id,
          claim_reference: claimReference,
          service_record_id: sr.id,
          service_code: serviceCode,
          service_category: serviceCategory,
          service_date_from: sr.service_date,
          service_date_to: sr.service_date,
          quantity,
          unit,
          unit_price: unitPrice,
          participant_contribution: participantContribution,
          subsidy_amount: subsidyAmount,
          total,
          status: "draft",
          created_by: user.id,
        }).select("id").single();

        if (error) {
          // UNIQUE(service_record_id) WHERE status<>cancelled — already claimed. Skip gracefully.
          const code = String((error as any).code || "");
          if (code === "23505" || /duplicate key|unique/i.test((error as any).message || "")) { skipped++; continue; }
          throw error;
        }
        created++;
        await logEvent({
          claimId: (inserted as any)?.id, claimReference, toStatus: "draft", eventType: "built",
          detail: { service_record_id: sr.id, service_type: sr.service_type, matched_price_cap: cap != null },
        });
      }
      return { created, skipped, noCap };
    },
    onSuccess: ({ created, skipped, noCap }) => {
      invalidateAll();
      setBuildOpen(false);
      setSelectedRecords([]);
      const bits = [`${created} draft claim(s) built`];
      if (skipped) bits.push(`${skipped} already claimed (skipped)`);
      if (noCap) bits.push(`${noCap} with no loaded SaH cap (will fail validation)`);
      toast.success(bits.join(" · "));
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not build claims"),
  });

  // 2. Validate → flip the VALID drafts to 'validated'. Invalid drafts stay draft (surfaced).
  const openValidate = () => {
    const drafts = claims.filter((c: any) => c.status === "draft");
    if (drafts.length === 0) { toast.info("No draft claims to validate"); return; }
    const rows = drafts.map(claimToRow);
    const { results } = validateBatch(rows, capMap);
    setValidateRows(rows);
    setValidateResults(results);
    setValidateOpen(true);
  };

  const confirmValidateMut = useMutation({
    mutationFn: async () => {
      if (!tenantId || !user) throw new Error("No tenant");
      const validRows = validateResults.filter((r) => r.valid).map((r) => validateRows[r.index]).filter(Boolean);
      const validIds = validRows.map((r) => r._claimId);
      if (validIds.length === 0) throw new Error("No valid draft claims to validate");
      const { error } = await dbUntyped.from("aged_care_claims")
        .update({ status: "validated", updated_at: new Date().toISOString() })
        .in("id", validIds).eq("tenant_id", tenantId);
      if (error) throw error;
      for (const r of validRows) {
        await logEvent({ claimId: r._claimId, claimReference: r.claimReference, fromStatus: "draft", toStatus: "validated", eventType: "validated" });
      }
      return validIds.length;
    },
    onSuccess: (n) => { invalidateAll(); setValidateOpen(false); toast.success(`${n} claim(s) validated`); },
    onError: (e: any) => toast.error(e?.message ?? "Validation failed"),
  });

  // 3. Export → generate the DRAFT SaH CSV for validated claims, assign a batch id, flip to 'exported'.
  const exportMut = useMutation({
    mutationFn: async () => {
      if (!tenantId || !user) throw new Error("No tenant");
      const validated = claims.filter((c: any) => c.status === "validated");
      if (validated.length === 0) throw new Error("No validated claims to export");
      const rows = validated.map(claimToRow);
      // Fail-closed re-check: never export a row that no longer validates (e.g. price guide changed).
      const { results } = validateBatch(rows, capMap);
      const validRows = results.filter((r) => r.valid).map((r) => rows[r.index]).filter(Boolean);
      if (validRows.length === 0) throw new Error("No validated claims pass re-validation — reload the SaH price guide");

      const batchId = crypto.randomUUID();
      const csv = generateSahClaimCsv(validRows);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `sah-bulk-claim-${today}.csv`;
      a.click();
      URL.revokeObjectURL(url);

      const validIds = validRows.map((r) => r._claimId);
      const { error } = await dbUntyped.from("aged_care_claims")
        .update({ status: "exported", claim_batch_id: batchId, payment_status: "pending", updated_at: new Date().toISOString() })
        .in("id", validIds).eq("tenant_id", tenantId);
      if (error) throw error;
      for (const r of validRows) {
        await logEvent({ claimId: r._claimId, claimReference: r.claimReference, fromStatus: "validated", toStatus: "exported", eventType: "exported", detail: { batch_id: batchId } });
      }
      return { count: validRows.length };
    },
    onSuccess: ({ count }) => { invalidateAll(); toast.success(`Exported ${count} claim line(s) to SaH bulk CSV (DRAFT format)`); },
    onError: (e: any) => toast.error(e?.message ?? "Export failed"),
  });

  // 4. Mark submitted (STAGED) — no live lodgement to Services Australia.
  const submitStagedMut = useMutation({
    mutationFn: async () => {
      if (!tenantId || !user) throw new Error("No tenant");
      const exported = claims.filter((c: any) => c.status === "exported");
      if (exported.length === 0) throw new Error("No exported claims to mark submitted");
      const ids = exported.map((c: any) => c.id);
      const { error } = await dbUntyped.from("aged_care_claims")
        .update({ status: "submitted", submitted_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .in("id", ids).eq("tenant_id", tenantId);
      if (error) throw error;
      for (const c of exported) {
        await logEvent({ claimId: c.id, claimReference: c.claim_reference, fromStatus: "exported", toStatus: "submitted", eventType: "submitted_staged", detail: { staged: true } });
      }
      return ids.length;
    },
    onSuccess: (n) => { invalidateAll(); toast.success(`${n} claim(s) marked submitted (staged — not lodged to Services Australia)`); },
    onError: (e: any) => toast.error(e?.message ?? "Could not mark submitted"),
  });

  // 5. Reconcile — parse the payment outcome CSV and match on claim_reference.
  const importOutcomes = async (file: File) => {
    if (!tenantId || !user) return;
    setBusy(true);
    try {
      const text = await file.text();
      const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim() !== "");
      if (lines.length < 2) throw new Error("Outcome file has no data rows");
      const headers = lines[0].split(",").map((h) => h.trim());
      const raw = lines.slice(1).map((line) => {
        const cells = line.split(",");
        const obj: Record<string, unknown> = {};
        headers.forEach((h, i) => { obj[h] = (cells[i] ?? "").trim(); });
        return obj;
      });
      const outcomes = parseSahPaymentOutcomes(raw);
      if (outcomes.length === 0) throw new Error("No claim references found in the outcome file");
      let updated = 0, notFound = 0;
      for (const o of outcomes) {
        const { data: found } = await dbUntyped.from("aged_care_claims")
          .select("id, status")
          .eq("tenant_id", tenantId).eq("claim_reference", o.claimReference).maybeSingle();
        if (!(found as any)?.id) { notFound++; continue; }
        const newStatus = o.paymentStatus === "rejected" ? "rejected"
          : o.paymentStatus === "paid" ? "paid"
          : (found as any).status;
        await dbUntyped.from("aged_care_claims").update({
          payment_status: o.paymentStatus || null,
          payment_amount: o.paidAmount ?? null,
          reject_code: o.rejectCode ?? null,
          reject_reason: o.rejectReason ?? null,
          reconciled_at: new Date().toISOString(),
          status: newStatus,
          updated_at: new Date().toISOString(),
        }).eq("id", (found as any).id).eq("tenant_id", tenantId);
        await logEvent({
          claimId: (found as any).id, claimReference: o.claimReference, toStatus: newStatus,
          eventType: "payment_outcome",
          detail: { amount: o.paidAmount, rejectCode: o.rejectCode, rejectReason: o.rejectReason },
        });
        updated++;
      }
      invalidateAll();
      toast.success(`Reconciled ${updated} outcome(s)${notFound ? ` · ${notFound} reference(s) not found` : ""}`);
    } catch (e: any) {
      toast.error(e?.message ?? "Outcome import failed");
    } finally {
      setBusy(false);
    }
  };

  // ── Derived UI state ──────────────────────────────────────────────────────────
  const draftCount = claims.filter((c: any) => c.status === "draft").length;
  const validatedCount = claims.filter((c: any) => c.status === "validated").length;
  const exportedCount = claims.filter((c: any) => c.status === "exported").length;

  const sumBy = (s: string) => claims.filter((c: any) => c.status === s).reduce((t: number, c: any) => t + (Number(c.total) || 0), 0);
  const kpis = [
    { label: "Draft", status: "draft" },
    { label: "Validated", status: "validated" },
    { label: "Exported", status: "exported" },
    { label: "Submitted", status: "submitted" },
    { label: "Paid", status: "paid" },
  ].map((k) => ({ ...k, value: money(sumBy(k.status)), count: claims.filter((c: any) => c.status === k.status).length }));

  const filteredClaims = statusFilter === "all" ? claims : claims.filter((c: any) => c.status === statusFilter);

  const validCount = validateResults.filter((r) => r.valid).length;
  const batchError = validateResults.find((r) => r.index === -1);

  const toggleRecord = (id: string) => setSelectedRecords((s) => s.includes(id) ? s.filter((x) => x !== id) : [...s, id]);
  const allSelected = unclaimedRecords.length > 0 && selectedRecords.length === unclaimedRecords.length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2"><FileText className="h-5 w-5 text-primary" /> Support at Home Claims</h2>
          <p className="text-sm text-muted-foreground">Build, validate, export and reconcile aged-care (Support at Home) subsidy claims.</p>
        </div>
      </div>

      {/* Registration gate: an unregistered provider can't claim Support at Home directly. */}
      <ClaimingGateBanner program="aged_care" />

      {/* Honest staging banner — mirrors how NDIS treats PRODA. */}
      <div className="flex items-start gap-2 rounded-lg border border-warning/15 bg-warning/15 p-3 text-sm">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-emphasis" />
        <span>
          <strong>Staged, not lodged.</strong> Support at Home claiming goes through the <strong>Aged Care Provider
          Portal (ACPP)</strong> — an invoice is entered (manually or by CSV), then held for a Services Australia
          delegate to approve before it is payable. "Mark submitted" only records intent locally. Services Australia
          has stated the bulk-claim <strong>CSV column format will be published later</strong>, so the exported layout
          is a <strong>DRAFT</strong> to be mapped to the official spec (and ACPP access set up) before live lodgement.
          See <span className="font-mono">docs/agedcare-sah-claiming.md</span>.
        </span>
      </div>

      {/* Fail-closed notice: no caps loaded → every claim validates as invalid. */}
      {priceGuide.length === 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/15 bg-destructive/15 p-3 text-sm">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <span>No current Support at Home price caps are loaded for this organisation. Claims can be built, but they will all
            validate as invalid (fail-closed) until an admin loads the SaH price guide. Prices are never assumed.</span>
        </div>
      )}

      {/* KPI cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {kpis.map((k) => (
          <Card key={k.status}>
            <CardContent className="pt-4">
              <p className="text-sm text-muted-foreground">{k.label}</p>
              <p className="text-xl font-bold">{k.value}</p>
              <p className="text-xs text-muted-foreground">{k.count} claim(s)</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Actions (admin only) */}
      {isAdmin && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => { setSelectedRecords([]); setBuildOpen(true); }} disabled={busy || unclaimedRecords.length === 0 || !canClaimAged}>
            <Plus className="h-4 w-4 mr-1" /> Build claims ({unclaimedRecords.length})
          </Button>
          <Button size="sm" variant="outline" onClick={openValidate} disabled={busy || draftCount === 0}>
            <ClipboardCheck className="h-4 w-4 mr-1" /> Validate drafts ({draftCount})
          </Button>
          <Button size="sm" variant="outline" onClick={() => exportMut.mutate()} disabled={busy || exportMut.isPending || validatedCount === 0}>
            <FileDown className="h-4 w-4 mr-1" /> Export CSV ({validatedCount})
          </Button>
          <Button size="sm" variant="outline" onClick={() => submitStagedMut.mutate()} disabled={busy || submitStagedMut.isPending || exportedCount === 0}>
            <Send className="h-4 w-4 mr-1" /> Mark submitted (staged) ({exportedCount})
          </Button>
          <Button size="sm" variant="outline" asChild disabled={busy}>
            <label className="cursor-pointer">
              <Upload className="h-4 w-4 mr-1" /> Import outcome
              <input type="file" accept=".csv" className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) importOutcomes(f); e.currentTarget.value = ""; }} />
            </label>
          </Button>
        </div>
      )}

      {/* Status filter chips */}
      <div className="flex flex-wrap gap-1.5">
        {["all", ...STATUS_ORDER].map((s) => {
          const count = s === "all" ? claims.length : claims.filter((c: any) => c.status === s).length;
          return (
            <button
              key={s}
              onClick={() => setStatusFilter(s)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                statusFilter === s ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground hover:bg-secondary/50"
              }`}
            >
              {s === "all" ? "All" : s} ({count})
            </button>
          );
        })}
      </div>

      {/* Claims table */}
      {claimsLoading ? (
        <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
      ) : claims.length === 0 ? (
        <EmptyState icon={FileText} title="No Support at Home claims yet" description="Build draft claims from delivered aged-care service records to get started." />
      ) : (
        <Card className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Participant</TableHead>
                <TableHead>Reference</TableHead>
                <TableHead>Service</TableHead>
                <TableHead>Dates</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead className="text-right">Unit</TableHead>
                <TableHead className="text-right">Contribution</TableHead>
                <TableHead className="text-right">Subsidy</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Payment</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredClaims.map((c: any) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium whitespace-nowrap">{c.clients?.name || "—"}</TableCell>
                  <TableCell className="font-mono text-xs">{c.claim_reference || "—"}</TableCell>
                  <TableCell className="text-xs">
                    <div className="font-mono">{c.service_code || "—"}</div>
                    <div className="text-muted-foreground">{c.service_category || ""}</div>
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap">
                    {toDdMmYyyy(c.service_date_from)}{c.service_date_to && c.service_date_to !== c.service_date_from ? ` – ${toDdMmYyyy(c.service_date_to)}` : ""}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{c.quantity ?? "—"}{c.unit ? ` ${c.unit}` : ""}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(c.unit_price)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(c.participant_contribution)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(c.subsidy_amount)}</TableCell>
                  <TableCell className="text-right tabular-nums font-semibold">{money(c.total)}</TableCell>
                  <TableCell><Badge variant={(statusVariant[c.status] as any) || "secondary"}>{c.status}</Badge></TableCell>
                  <TableCell className="text-xs">
                    {c.status === "rejected" && (c.reject_code || c.reject_reason)
                      ? <span className="text-destructive">{c.reject_code || ""}{c.reject_reason ? ` ${c.reject_reason}` : ""}</span>
                      : c.payment_status
                        ? <span className="text-muted-foreground">{c.payment_status}{c.payment_amount != null ? ` · ${money(c.payment_amount)}` : ""}</span>
                        : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      {/* Build dialog — choose delivered service records to turn into draft claims. */}
      <Dialog open={buildOpen} onOpenChange={setBuildOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader><DialogTitle>Build Support at Home claims</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            Approved / invoiced aged-care service records not yet claimed. Pricing is derived from the loaded SaH
            price guide (unit price is capped at the SaH price cap); records with no matching cap are still built but
            will fail validation until a cap is loaded.
          </p>
          {unclaimedRecords.length === 0 ? (
            <div className="p-6 text-center text-sm text-muted-foreground">No unclaimed service records to build from.</div>
          ) : (
            <>
              <div className="max-h-[50vh] overflow-auto rounded border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-8">
                        <Checkbox checked={allSelected} onCheckedChange={() => setSelectedRecords(allSelected ? [] : unclaimedRecords.map((r: any) => r.id))} />
                      </TableHead>
                      <TableHead>Participant</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead>Service type</TableHead>
                      <TableHead className="text-right">Hours</TableHead>
                      <TableHead className="text-right">Rate</TableHead>
                      <TableHead>SaH cap</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {unclaimedRecords.map((r: any) => {
                      const item = matchPriceItem(r.service_type);
                      return (
                        <TableRow key={r.id} className={selectedRecords.includes(r.id) ? "bg-secondary/40" : ""}>
                          <TableCell><Checkbox checked={selectedRecords.includes(r.id)} onCheckedChange={() => toggleRecord(r.id)} /></TableCell>
                          <TableCell className="font-medium">{r.clients?.name || "—"}</TableCell>
                          <TableCell className="text-xs whitespace-nowrap">{r.service_date}</TableCell>
                          <TableCell className="text-xs">{r.service_type}</TableCell>
                          <TableCell className="text-right tabular-nums">{r.hours}</TableCell>
                          <TableCell className="text-right tabular-nums">{money(r.rate)}</TableCell>
                          <TableCell className="text-xs">
                            {item
                              ? <span className="text-success">{money(item.price_cap)} <span className="text-muted-foreground">/{item.unit}</span></span>
                              : <span className="flex items-center gap-1 text-warning-emphasis"><AlertTriangle className="h-3 w-3" /> no cap</span>}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm text-muted-foreground">{selectedRecords.length} selected</span>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => setBuildOpen(false)}>Cancel</Button>
                  <Button onClick={() => buildMut.mutate()} disabled={buildMut.isPending || selectedRecords.length === 0}>
                    {buildMut.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Plus className="h-4 w-4 mr-1" />}
                    Build {selectedRecords.length} claim(s)
                  </Button>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Validate dialog — per-row results; invalid rows stay draft and are shown, never hidden. */}
      <Dialog open={validateOpen} onOpenChange={setValidateOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader><DialogTitle>Validate draft claims</DialogTitle></DialogHeader>
          {batchError ? (
            <div className="rounded border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
              {batchError.errors.map((e, i) => <div key={i}>{e.field}: {e.message}</div>)}
            </div>
          ) : (
            <>
              <div className="flex items-center gap-3 text-sm">
                <span className="flex items-center gap-1 text-success"><CheckCircle2 className="h-4 w-4" /> {validCount} valid</span>
                {validateResults.length - validCount > 0 && (
                  <span className="flex items-center gap-1 text-destructive"><AlertTriangle className="h-4 w-4" /> {validateResults.length - validCount} with errors</span>
                )}
                <span className="text-muted-foreground ml-auto">Only valid drafts are marked validated.</span>
              </div>
              <div className="max-h-[50vh] overflow-auto rounded border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Ref</TableHead>
                      <TableHead>Participant</TableHead>
                      <TableHead>Service</TableHead>
                      <TableHead className="text-right">Unit</TableHead>
                      <TableHead>Result</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {validateResults.filter((r) => r.index >= 0).map((r) => {
                      const row = validateRows[r.index];
                      return (
                        <TableRow key={r.index} className={r.valid ? "" : "bg-destructive/5"}>
                          <TableCell className="font-mono text-xs">{row?.claimReference}</TableCell>
                          <TableCell className="text-xs">{row?.participantName || "—"}</TableCell>
                          <TableCell className="font-mono text-xs">{row?.serviceCode || "—"}</TableCell>
                          <TableCell className="text-right text-xs">{money(row?.unitPrice)}</TableCell>
                          <TableCell>
                            {r.valid ? <Badge variant="default">valid</Badge> : (
                              <div className="text-xs text-destructive">
                                {r.errors.map((e, i) => <div key={i}>{e.field}: {e.message}</div>)}
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setValidateOpen(false)}>Cancel</Button>
                <Button onClick={() => confirmValidateMut.mutate()} disabled={confirmValidateMut.isPending || validCount === 0}>
                  {confirmValidateMut.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <ClipboardCheck className="h-4 w-4 mr-1" />}
                  Mark {validCount} validated
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
