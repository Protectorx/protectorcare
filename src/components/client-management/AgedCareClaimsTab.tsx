import { orgToday } from "@/lib/org-date";
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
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
  validateBatch, generateSahClaimCsv, parseSahPaymentOutcomes, sahCheckFromRecheck,
  summariseSentContributionErrors, sahProblemMessage,
  type SahClaimRow, type RowValidationResult, type SahCapMap, type SahPriceCap, type SahRecheckRow,
  type SahServerCheck,
} from "@/lib/agedcare-bulk-claim";

// ── Support at Home (aged-care) bulk-claim manager — the analogue of NDISClaimsManager.
//    Flow: build (from delivered service_records) → validate (fail-closed against loaded SaH
//    price caps) → export (DRAFT CSV) → mark submitted (STAGED, no live lodgement) → reconcile
//    (upload the payment outcome). All write actions are admin-gated. Currency is en-AU.
//    The claim engine (validation / CSV / outcome parsing) lives in agedcare-bulk-claim.ts and
//    is consumed as-is — nothing is re-implemented here.
//    PRICING IS SERVER-SIDE, AT THE SERVICE DATE: build asks sah_quote_service_records, validate and
//    export ask sah_recheck_claims, and "Update drafts" calls sah_reprice_draft_claims. The cap, the
//    contribution category (personal care is Clinical, no contribution, from 1 Oct 2026) and the
//    client's own means-test rate are those in force on the day the service was delivered.

// One row of sah_quote_service_records.
interface SahQuote {
  service_record_id: string;
  client_id: string | null;
  service_date: string | null;
  service_code: string | null;
  service_type: string | null;
  contribution_category: string | null;
  unit: string | null;
  price_cap: number | string | null;
  unit_price: number | string | null;
  quantity: number | string | null;
  total: number | string | null;
  contribution_percent: number | string | null;
  participant_contribution: number | string | null;
  subsidy_amount: number | string | null;
  problem: string | null;
}
const numOrNull = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

// The claim file row for an exported claim, from the figures the server returned.
function exportRowToClaimRow(r: SahExportRow): SahClaimRow {
  const ddmm = (iso: string | null) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
    return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
  };
  return {
    claimReference: r.claim_reference || `SAH-${String(r.claim_id).replace(/-/g, "").slice(0, 8).toUpperCase()}`,
    agedCareId: r.aged_care_id || "",
    participantName: "",
    serviceCode: r.service_code || "",
    serviceCategory: r.service_category || "",
    serviceDateFrom: ddmm(r.service_date_from),
    serviceDateTo: ddmm(r.service_date_to),
    quantity: numOrNull(r.quantity),
    unit: r.unit || "",
    unitPrice: numOrNull(r.unit_price) ?? 0,
    participantContribution: numOrNull(r.participant_contribution),
    subsidyAmount: numOrNull(r.subsidy_amount) ?? 0,
    total: numOrNull(r.total) ?? 0,
  };
}

// One row of sah_export_validated_claims.
interface SahExportRow {
  claim_id: string;
  outcome: "exported" | "returned_to_draft" | "not_validated";
  reason: string | null;
  batch_id: string | null;
  claim_reference: string | null;
  aged_care_id: string | null;
  service_code: string | null;
  service_category: string | null;
  service_date_from: string | null;
  service_date_to: string | null;
  quantity: number | string | null;
  unit: string | null;
  unit_price: number | string | null;
  participant_contribution: number | string | null;
  subsidy_amount: number | string | null;
  total: number | string | null;
}

async function recheckClaims(ids: string[]): Promise<Map<string, SahRecheckRow>> {
  const out = new Map<string, SahRecheckRow>();
  if (ids.length === 0) return out;
  const { data, error } = await dbRpc<SahRecheckRow[]>("sah_recheck_claims", { _claim_ids: ids });
  if (error) throw new Error(error.message);
  for (const r of data ?? []) out.set(r.claim_id, r);
  return out;
}

const fmtAud = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const money = (n: unknown) => fmtAud.format(Number(n) || 0);

// ISO date (YYYY-MM-DD or timestamp) → DD/MM/YYYY, as the SaH engine expects.
function toDdMmYyyy(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = String(iso).split("T")[0];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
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
  const today = orgToday();

  const [busy, setBusy] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>("all");

  // Build dialog
  const [buildOpen, setBuildOpen] = useState(false);
  const [selectedRecords, setSelectedRecords] = useState<string[]>([]);

  // Validate dialog
  const [validateOpen, setValidateOpen] = useState(false);
  const [validateRows, setValidateRows] = useState<Array<SahClaimRow & { _claimId: string }>>([]);
  const [validateResults, setValidateResults] = useState<RowValidationResult[]>([]);
  const [validateLoading, setValidateLoading] = useState(false);

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ["aged-care-claims"] });
    qc.invalidateQueries({ queryKey: ["sah-claimable-service-records"] });
    qc.invalidateQueries({ queryKey: ["sah-sent-claims-recheck"] });
    qc.invalidateQueries({ queryKey: ["sah-build-quotes"] });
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

  // What each claimable record would be claimed at, priced on the server at its service date
  // (shown in the build dialog; the build itself asks again so it never uses a stale quote).
  const { data: buildQuoteRows = [] } = useQuery({
    queryKey: ["sah-build-quotes", tenantId, claimableRecords.map((r: any) => r.id).join(",")],
    queryFn: async () => {
      const ids = claimableRecords.map((r: any) => r.id as string);
      if (ids.length === 0) return [] as SahQuote[];
      const { data, error } = await dbRpc<SahQuote[]>("sah_quote_service_records", { _service_record_ids: ids });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: !!tenantId && isAdmin && buildOpen,
  });
  const buildQuotes = useMemo(() => new Map(buildQuoteRows.map((q) => [q.service_record_id, q])), [buildQuoteRows]);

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
    participantContribution: numOrNull(c.participant_contribution),
    subsidyAmount: Number(c.subsidy_amount) || 0,
    total: Number(c.total) || 0,
  });

  // Claims already sent whose contribution differs from the rules on their service date (e.g.
  // personal care delivered from 1 Oct 2026 charged at the Independence rate). Admins only: the
  // recheck reveals the participant's contribution rate.
  const sentClaimIds = useMemo(
    () => claims.filter((c: any) => ["exported", "submitted", "paid"].includes(c.status)).map((c: any) => c.id as string),
    [claims],
  );
  const { data: sentRecheck = [] } = useQuery({
    queryKey: ["sah-sent-claims-recheck", tenantId, sentClaimIds.join(",")],
    queryFn: async () => Array.from((await recheckClaims(sentClaimIds)).values()),
    enabled: !!tenantId && isAdmin && sentClaimIds.length > 0,
  });
  const sentErrors = useMemo(() => summariseSentContributionErrors(sentRecheck), [sentRecheck]);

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
      // Every line is priced on the server at its SERVICE DATE (cap, contribution category, the
      // client's own means-test rate). A line it cannot price gets no contribution (null), so it
      // fails validation instead of being claimed with a contribution of 0.
      const { data: quoteRows, error: quoteError } = await dbRpc<SahQuote[]>("sah_quote_service_records", {
        _service_record_ids: chosen.map((r: any) => r.id),
      });
      if (quoteError) throw new Error(quoteError.message);
      const quotes = new Map((quoteRows ?? []).map((q) => [q.service_record_id, q]));
      // Every selected record must have come back priced before anything is written (no partial build).
      if (chosen.some((sr: any) => !quotes.has(sr.id))) {
        throw new Error("A selected service record could not be priced (reload and try again)");
      }
      let created = 0, skipped = 0, noCap = 0, unpriced = 0;
      for (const sr of chosen) {
        const q = quotes.get(sr.id)!;
        if (q.problem === "no_price_cap") noCap++;
        else if (q.problem) unpriced++;
        const claimReference = `SAH-${String(sr.id).replace(/-/g, "").slice(0, 8).toUpperCase()}`;

        const { data: inserted, error } = await dbUntyped.from("aged_care_claims").insert({
          tenant_id: tenantId,
          client_id: q.client_id ?? sr.client_id,
          claim_reference: claimReference,
          service_record_id: sr.id,
          service_code: q.service_code || sr.service_type,
          service_category: q.contribution_category,
          sah_service_type: q.service_type,
          service_date_from: q.service_date ?? sr.service_date,
          service_date_to: q.service_date ?? sr.service_date,
          quantity: numOrNull(q.quantity) ?? 0,
          unit: q.unit || "Hour",
          unit_price: numOrNull(q.unit_price) ?? 0,
          contribution_percent: numOrNull(q.contribution_percent),
          participant_contribution: numOrNull(q.participant_contribution),
          subsidy_amount: numOrNull(q.subsidy_amount),
          total: numOrNull(q.total) ?? 0,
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
          detail: {
            service_record_id: sr.id, service_type: sr.service_type, matched_price_cap: q.price_cap != null,
            contribution_category: q.contribution_category, contribution_percent: numOrNull(q.contribution_percent),
            problem: q.problem,
          },
        });
      }
      return { created, skipped, noCap, unpriced };
    },
    onSuccess: ({ created, skipped, noCap, unpriced }) => {
      invalidateAll();
      setBuildOpen(false);
      setSelectedRecords([]);
      const bits = [`${created} draft claim(s) built`];
      if (skipped) bits.push(`${skipped} already claimed (skipped)`);
      if (noCap) bits.push(`${noCap} with no SaH cap on the service date (will fail validation)`);
      if (unpriced) bits.push(`${unpriced} whose contribution could not be worked out (will fail validation)`);
      toast.success(bits.join(" · "));
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not build claims"),
  });

  // 2. Validate → flip the VALID drafts to 'validated'. Invalid drafts stay draft (surfaced).
  //    Each draft is checked against the rules on ITS SERVICE DATE (sah_recheck_claims): the cap that
  //    day and the contribution that day's category and the participant's rate give.
  //    A row the server holds in another status than expected (another user moved it) gets no check,
  //    so it is refused (fail-closed), as is a row whose figures differ from the server's copy.
  const checkRows = async (list: any[], expectedStatus: string) => {
    const rows = list.map(claimToRow);
    const rechecks = await recheckClaims(rows.map((r) => r._claimId));
    const checks: Array<SahServerCheck | undefined> = rows.map((r) => {
      const rc = rechecks.get(r._claimId);
      return rc && rc.status === expectedStatus ? sahCheckFromRecheck(rc) : undefined;
    });
    return { rows, ...validateBatch(rows, capMap, checks) };
  };

  const openValidate = async () => {
    const drafts = claims.filter((c: any) => c.status === "draft");
    if (drafts.length === 0) { toast.info("No draft claims to validate"); return; }
    setValidateLoading(true);
    try {
      const { rows, results } = await checkRows(drafts, "draft");
      setValidateRows(rows);
      setValidateResults(results);
      setValidateOpen(true);
    } catch (e: any) {
      toast.error(e?.message ?? "Could not check the draft claims");
    } finally {
      setValidateLoading(false);
    }
  };

  // Rewrite the drafts to what the rules on their service date give (server-side, audited), then
  // check them again. Exported / submitted / paid claims are never changed.
  const repriceMut = useMutation({
    mutationFn: async () => {
      const ids = validateRows.map((r) => r._claimId);
      if (ids.length === 0) throw new Error("No draft claims to update");
      const { data, error } = await dbRpc<{ repriced: number; unchanged: number; not_draft: number }>(
        "sah_reprice_draft_claims", { _claim_ids: ids });
      if (error) throw new Error(error.message);
      return data;
    },
    onSuccess: async (res) => {
      invalidateAll();
      toast.success(`${res?.repriced ?? 0} draft claim(s) updated to the rules on their service date`);
      const { data: fresh } = await dbUntyped.from("aged_care_claims")
        .select("*, clients:client_id(name, aged_care_number_mask)")
        .eq("tenant_id", tenantId!).eq("status", "draft")
        .in("id", validateRows.map((r) => r._claimId));
      try {
        const { rows, results } = await checkRows((fresh ?? []) as any[], "draft");
        setValidateRows(rows);
        setValidateResults(results);
      } catch (e: any) {
        toast.error(e?.message ?? "Could not check the draft claims");
      }
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not update the draft claims"),
  });

  const confirmValidateMut = useMutation({
    mutationFn: async () => {
      if (!tenantId || !user) throw new Error("No tenant");
      const validRows = validateResults.filter((r) => r.valid).map((r) => validateRows[r.index]).filter(Boolean);
      const validIds = validRows.map((r) => r._claimId);
      if (validIds.length === 0) throw new Error("No valid draft claims to validate");
      const { error } = await dbUntyped.from("aged_care_claims")
        .update({ status: "validated", updated_at: new Date().toISOString() })
        .in("id", validIds).eq("tenant_id", tenantId).eq("status", "draft");
      if (error) throw error;
      for (const r of validRows) {
        await logEvent({ claimId: r._claimId, claimReference: r.claimReference, fromStatus: "draft", toStatus: "validated", eventType: "validated" });
      }
      return validIds.length;
    },
    onSuccess: (n) => { invalidateAll(); setValidateOpen(false); toast.success(`${n} claim(s) validated`); },
    onError: (e: any) => toast.error(e?.message ?? "Validation failed"),
  });

  // 3. Export. The server locks each validated claim, checks it at its service date, marks the passing ones
  //    exported in one batch (a failing one goes back to draft, with the reason) and returns the stored figures:
  //    the claim file is built only from those, never from this page's copy.
  const downloadCsv = (rows: SahClaimRow[], name: string) => {
    const csv = generateSahClaimCsv(rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportMut = useMutation({
    mutationFn: async () => {
      if (!tenantId || !user) throw new Error("No tenant");
      const validated = claims.filter((c: any) => c.status === "validated");
      if (validated.length === 0) throw new Error("No validated claims to export");
      const { data, error } = await dbRpc<SahExportRow[]>("sah_export_validated_claims", {
        _claim_ids: validated.map((c: any) => c.id),
      });
      if (error) throw new Error(error.message);
      const out = data ?? [];
      const exported = out.filter((r) => r.outcome === "exported");
      const returned = out.filter((r) => r.outcome === "returned_to_draft").length;
      if (exported.length === 0) {
        invalidateAll();
        throw new Error(returned
          ? `No claims passed the service-date check; ${returned} returned to draft (see Validate drafts)`
          : "No claims were exported: they changed meanwhile (reload)");
      }
      downloadCsv(exported.map(exportRowToClaimRow), `sah-bulk-claim-${today}.csv`);
      return { count: exported.length, returned };
    },
    onSuccess: ({ count, returned }) => {
      invalidateAll();
      toast.success(`Exported ${count} claim line(s) to SaH bulk CSV (DRAFT format)`
        + (returned ? ` · ${returned} returned to draft: they no longer match the rules on their service date` : ""));
    },
    onError: (e: any) => { invalidateAll(); toast.error(e?.message ?? "Export failed"); },
  });

  // Download the claims already exported (not yet marked submitted) again, from their stored figures, e.g. when
  // the first download was blocked. Exported claims cannot be repriced, so these are the figures exported.
  const redownloadExported = () => {
    const rows = claims.filter((c: any) => c.status === "exported").map(claimToRow);
    if (rows.length === 0) { toast.info("No exported claims to download"); return; }
    downloadCsv(rows, `sah-bulk-claim-${today}-again.csv`);
  };

  // 4. Mark submitted (STAGED) — no live lodgement to Services Australia.
  const submitStagedMut = useMutation({
    mutationFn: async () => {
      if (!tenantId || !user) throw new Error("No tenant");
      const exported = claims.filter((c: any) => c.status === "exported");
      if (exported.length === 0) throw new Error("No exported claims to mark submitted");
      const ids = exported.map((c: any) => c.id);
      // Only claims still exported move (the server stamps the time); log and count the ones that did.
      const { data: moved, error } = await dbUntyped.from("aged_care_claims")
        .update({ status: "submitted", updated_at: new Date().toISOString() })
        .in("id", ids).eq("tenant_id", tenantId).eq("status", "exported")
        .select("id");
      if (error) throw error;
      const movedIds = new Set(((moved ?? []) as any[]).map((r) => r.id));
      for (const c of exported.filter((c: any) => movedIds.has(c.id))) {
        await logEvent({ claimId: c.id, claimReference: c.claim_reference, fromStatus: "exported", toStatus: "submitted", eventType: "submitted_staged", detail: { staged: true } });
      }
      return movedIds.size;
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
      let updated = 0, notFound = 0, refused = 0;
      for (const o of outcomes) {
        const { data: found } = await dbUntyped.from("aged_care_claims")
          .select("id, status")
          .eq("tenant_id", tenantId).eq("claim_reference", o.claimReference).maybeSingle();
        if (!(found as any)?.id) { notFound++; continue; }
        const newStatus = o.paymentStatus === "rejected" ? "rejected"
          : o.paymentStatus === "paid" ? "paid"
          : (found as any).status;
        // The server decides whether this outcome can be recorded (only for an exported or submitted claim; a paid line
        // with an amount between nil and the claim's total): a refused line is counted, not silently skipped.
        const { error: outcomeError } = await dbUntyped.from("aged_care_claims").update({
          payment_status: o.paymentStatus || null,
          payment_amount: o.paidAmount ?? null,
          reject_code: o.rejectCode ?? null,
          reject_reason: o.rejectReason ?? null,
          reconciled_at: new Date().toISOString(),
          status: newStatus,
          updated_at: new Date().toISOString(),
        }).eq("id", (found as any).id).eq("tenant_id", tenantId);
        if (outcomeError) { refused++; continue; }
        await logEvent({
          claimId: (found as any).id, claimReference: o.claimReference, toStatus: newStatus,
          eventType: "payment_outcome",
          detail: { amount: o.paidAmount, rejectCode: o.rejectCode, rejectReason: o.rejectReason },
        });
        updated++;
      }
      invalidateAll();
      toast.success(`Reconciled ${updated} outcome(s)${notFound ? ` · ${notFound} reference(s) not found` : ""}${refused ? ` · ${refused} refused by the server (the claim is not awaiting an outcome, or the amount paid is missing, below nil or more than the claim)` : ""}`);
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

      {/* Claims already sent with a contribution the rules on their service date do not give (e.g.
          personal care delivered from 1 Oct 2026 charged at the Independence rate). They cannot be
          changed here: they need an adjustment with Services Australia and, when the participant was
          overcharged, a refund. */}
      {isAdmin && (sentErrors.overchargedCount > 0 || sentErrors.underchargedCount > 0 || sentErrors.uncheckedCount > 0) && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/15 bg-destructive/15 p-3 text-sm">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <span>
            {sentErrors.overchargedCount > 0 && (
              <><strong>{sentErrors.overchargedCount} claim(s) already sent charged participants {money(sentErrors.overchargedTotal)} more
              in contributions than the rules on the service date allow.</strong>{" "}</>
            )}
            {sentErrors.underchargedCount > 0 && (
              <>{sentErrors.underchargedCount} claim(s) already sent charged less than the rules on the service date give.{" "}</>
            )}
            {sentErrors.uncheckedCount > 0 && (
              <><strong>{sentErrors.uncheckedCount} claim(s) already sent could not be checked</strong> (for example their price
              has no service type, so personal care cannot be told apart): set the service type in the price guide to check them.{" "}</>
            )}
            Personal care delivered from 1 October 2026 is a Clinical support with no participant contribution.
            Correct these claims with Services Australia (invoice adjustment) and refund any participant who paid too much.
          </span>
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
          <Button size="sm" variant="outline" onClick={openValidate} disabled={busy || validateLoading || draftCount === 0}>
            {validateLoading ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <ClipboardCheck className="h-4 w-4 mr-1" />} Validate drafts ({draftCount})
          </Button>
          <Button size="sm" variant="outline" onClick={() => exportMut.mutate()} disabled={busy || exportMut.isPending || validatedCount === 0}>
            <FileDown className="h-4 w-4 mr-1" /> Export CSV ({validatedCount})
          </Button>
          {exportedCount > 0 && (
            <Button size="sm" variant="outline" onClick={redownloadExported} disabled={busy}>
              <FileDown className="h-4 w-4 mr-1" /> Download exported again ({exportedCount})
            </Button>
          )}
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
                  <TableCell className="text-right tabular-nums">{c.participant_contribution == null ? "—" : money(c.participant_contribution)}</TableCell>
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
            Approved / invoiced aged-care service records not yet claimed. Each is priced at its service date: the
            SaH price cap in force that day, the contribution category that day (personal care is a Clinical support,
            with no contribution, from 1 October 2026) and the participant's own means-test rate. Records with no cap or
            no contribution rate are still built but will fail validation until the data is loaded.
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
                      <TableHead>SaH cap (service date)</TableHead>
                      <TableHead>Contribution</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {unclaimedRecords.map((r: any) => {
                      const q = buildQuotes.get(r.id);
                      const cap = q ? numOrNull(q.price_cap) : null;
                      return (
                        <TableRow key={r.id} className={selectedRecords.includes(r.id) ? "bg-secondary/40" : ""}>
                          <TableCell><Checkbox checked={selectedRecords.includes(r.id)} onCheckedChange={() => toggleRecord(r.id)} /></TableCell>
                          <TableCell className="font-medium">{r.clients?.name || "—"}</TableCell>
                          <TableCell className="text-xs whitespace-nowrap">{r.service_date}</TableCell>
                          <TableCell className="text-xs">{r.service_type}</TableCell>
                          <TableCell className="text-right tabular-nums">{r.hours}</TableCell>
                          <TableCell className="text-right tabular-nums">{money(r.rate)}</TableCell>
                          <TableCell className="text-xs">
                            {!q ? <span className="text-muted-foreground">…</span>
                              : cap != null
                              ? <span className="text-success">{money(cap)} <span className="text-muted-foreground">/{q.unit}</span></span>
                              : <span className="flex items-center gap-1 text-warning-emphasis"><AlertTriangle className="h-3 w-3" /> no cap</span>}
                          </TableCell>
                          <TableCell className="text-xs">
                            {!q ? null : q.participant_contribution != null
                              ? <span>{money(q.participant_contribution)} <span className="text-muted-foreground">({String(q.contribution_category ?? "").replace(/_/g, " ")})</span></span>
                              : q.problem && q.problem !== "no_price_cap"
                              ? <span className="text-warning-emphasis" title={sahProblemMessage(q.problem)}>cannot be worked out</span>
                              : <span className="text-muted-foreground">—</span>}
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
                {validateResults.some((r) => !r.valid) && (
                  <Button variant="outline" onClick={() => repriceMut.mutate()} disabled={repriceMut.isPending}
                    title="Recalculate each draft at the cap, contribution category and participant rate in force on its service date">
                    {repriceMut.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
                    Update drafts to the service-date rules
                  </Button>
                )}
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
