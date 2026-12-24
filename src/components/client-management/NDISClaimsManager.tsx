import { orgToday } from "@/lib/org-date";
import { useEffect, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ClaimingGateBanner, useCanClaimDirectly } from "@/components/registration/ClaimingGate";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/EmptyState";
import { QueryError } from "@/components/QueryError";
import { toast } from "sonner";
import { Plus, Send, Receipt, FileText, DollarSign, Upload, FileDown, CheckCircle2, AlertTriangle } from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { getClientsNdis } from "@/lib/client-pii";
import {
  validateBatch, generateBulkCsv, parsePaymentOutcomes, bulkRowFromClaim, NDIA_BULK_COLUMNS, CLAIM_TYPES,
  type NdisClaimRow, type RowValidationResult, type PriceGuideMap,
} from "@/lib/ndis-bulk-claim";
import {
  loadCurrentPriceGuide, loadProviderProfile, logClaimEvent, deriveClaimReference, previewClaimPricingRegion,
} from "@/lib/ndis-claim-repo";
import {
  NDIS_REGIONS, REGION_LABEL, describePricingRegion, parseRegion, priceForRegion, repriceForRegion, regionReasonRequired,
  type NdisRegion, type PricingRegionDetail,
} from "@/lib/ndis-remoteness";
import { RATES } from "@/lib/rates-engine";
import { autoSplitClaimRange } from "@/lib/funding-periods";
import { deriveGstCode, groupRejections, mapRejection } from "@/lib/claim-rejection-map";
import ClaimGateSettings from "@/components/client-management/ClaimGateSettings";
import { SUPPORT_ITEM_RE, firstLimit, prefillForLimit, registrationLimitNote, type PriceLimit } from "@/lib/ndis-price-limit";
import { ClaimDeadlineBadge } from "@/components/finance/ClaimDeadlineBadge";
import { useClaimAgeing, useOrgClaimWindowDays } from "@/hooks/use-claim-ageing";
import { Link } from "react-router-dom";
import {
  claimDeadline, levelRank, localIsoDate, type AgeingRow,
} from "@/lib/claim-deadline";
import { formatAbn } from "@/lib/abn";

/** A claim row as loaded: its id and creation time are read here; the rest stay as they came. */
type ClaimListRow = { id: string; created_at?: string | null; [column: string]: unknown };

const statusColors: Record<string, string> = {
  draft: "secondary",
  submitted: "default",
  paid: "default",
  rejected: "destructive",
};

export default function NDISClaimsManager() {
  // Registration gate: an unregistered provider can't claim NDIS directly (claims go via its umbrella).
  const { canClaim: canClaimNdis } = useCanClaimDirectly("ndis");
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  // Bulk claim (NDIA CSV) flow state.
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkRows, setBulkRows] = useState<Array<NdisClaimRow & { _claimId: string }>>([]);
  const [bulkResults, setBulkResults] = useState<RowValidationResult[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  // The organisation's NDIS registration number and ABN the open bulk file was built with (for its notices).
  const [bulkProvider, setBulkProvider] = useState<{ registrationNumber: string; abn: string } | null>(null);
  // Claims already in a file (awaiting their outcome) are left out unless the user chooses, claim by claim, to send
  // them again.
  const [bulkGuide, setBulkGuide] = useState<PriceGuideMap | null>(null);
  const today = orgToday();
  // Claim deadlines count from the local date (the UTC date is still yesterday on an Australian morning).
  const deadlineToday = localIsoDate();
  const orgWindowDays = useOrgClaimWindowDays();
  const [form, setForm] = useState({
    client_id: "",
    service_booking_id: "",
    support_item_number: "",
    quantity: "",
    unit_price: "",
    notes: "",
    service_from: today,
    service_to: today,
    claim_type: "",
    cancellation_reason: "",
    // Where the support was delivered decides the price region (national / remote / very remote).
    delivery_mode: "in_person",
    service_postcode: "",
    service_locality: "",
    region_override: "",
    region_override_reason: "",
  });

  const { data: clients = [] } = useQuery({
    queryKey: ["clients-list"],
    queryFn: async () => { const { data, error } = await supabase.from("clients").select("id, name").is("deleted_at", null).order("name"); if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  const { data: bookings = [] } = useQuery({
    queryKey: ["ndis-service-bookings"],
    queryFn: async () => { const { data, error } = await dbUntyped.from("ndis_service_bookings").select("id, support_item_number, client_id").eq("status", "active"); if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  const { data: priceItems = [] } = useQuery({
    queryKey: ["ndis-price-guide"],
    queryFn: async () => { const { data, error } = await dbUntyped.from("ndis_price_guide").select("support_item_number, support_item_name, price_national, price_remote, price_very_remote, unit, gst_treatment"); if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  // SIL context (phase E): a current SIL resident's core supports should claim
  // through the house reconciliation on the 0138 series, not hand-picked 0107
  // hourly items. Warn — never block; irregular one-off supports are legitimate.
  const { data: silResidentIds = [] } = useQuery({
    queryKey: ["sil-resident-ids", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("sil_residencies")
        .select("client_id").eq("tenant_id", tenant!.id).is("move_out_date", null);
      if (error) throw error;
      return [...new Set((data ?? []).map((r: { client_id: string }) => r.client_id))] as string[];
    },
    enabled: !!tenant,
  });
  const silContextWarning =
    form.client_id && silResidentIds.includes(form.client_id)
    && /^01_0/.test(form.support_item_number)
      ? "This participant is a current SIL resident. Daily-living support normally claims through the house reconciliation on the 0138 series (SIL Homes page) — a hand-picked core item here is only right for genuinely separate supports."
      : null;

  // Price region the new claim will get. The database decides it again on save (the claim trigger),
  // so this preview only steers the price and explains it; it never sets the cap.
  const servicePostcodeOk = form.service_postcode === "" || /^\d{4}$/.test(form.service_postcode);
  const { data: regionPreview, error: regionPreviewError } = useQuery({
    queryKey: ["ndis-pricing-preview", form.client_id, form.service_from, form.claim_type, form.delivery_mode,
      form.service_postcode, form.service_locality, form.region_override],
    queryFn: () => previewClaimPricingRegion({
      clientId: form.client_id,
      on: form.service_from || today,
      claimType: form.claim_type,
      deliveryMode: form.delivery_mode,
      servicePostcode: form.service_postcode,
      serviceLocality: form.service_locality,
      override: parseRegion(form.region_override) ?? null,
    }),
    enabled: !!tenant && open && !!form.client_id && servicePostcodeOk,
  });
  const effectiveRegion: NdisRegion =
    parseRegion(form.region_override) ?? parseRegion(regionPreview?.region) ?? "national";
  const regionLine = describePricingRegion(regionPreview as PricingRegionDetail | null | undefined);
  const reasonRequired = regionReasonRequired(regionPreview as PricingRegionDetail | null | undefined, parseRegion(form.region_override));

  // When the region changes, move a pre-filled price to the new region's price. A price the user
  // typed themselves (not one of the item's three published prices) is left alone.
  useEffect(() => {
    const item = priceItems.find((p: any) => p.support_item_number === form.support_item_number);
    if (!item) return;
    setForm((f) => {
      const next = repriceForRegion(item, effectiveRegion, f.unit_price);
      return next == null ? f : { ...f, unit_price: next };
    });
  }, [effectiveRegion, form.support_item_number, priceItems]);

  // The cap for this organisation's registration (from 1 Jan 2027 some supports are capped lower for a
  // provider not registered for their registration group). The claim trigger decides it again on save;
  // this only explains it and moves a pre-filled registered price down to the cap.
  const limitDate = form.service_from || today;
  const { data: priceLimit } = useQuery({
    queryKey: ["ndis-claim-price-limit", form.support_item_number, effectiveRegion, limitDate],
    queryFn: async () => {
      const { data, error } = await dbRpc<PriceLimit[]>("ndis_claim_price_limit_preview", {
        _item_number: form.support_item_number, _geography: effectiveRegion, _service_date: limitDate,
      });
      if (error) throw new Error(error.message);
      return firstLimit(data);
    },
    enabled: !!tenant && open && SUPPORT_ITEM_RE.test(form.support_item_number),
  });
  const registrationNote = registrationLimitNote(priceLimit);
  // The last price this screen set from the registration cap, so a region change can move it again.
  const lastLimitPrefill = useRef<string | null>(null);
  useEffect(() => {
    type PriceRow = { support_item_number: string; price_national: number | null; price_remote: number | null; price_very_remote: number | null };
    const item = (priceItems as PriceRow[]).find((p) => p.support_item_number === form.support_item_number);
    if (!item) return;
    setForm((f) => {
      const next = prefillForLimit(priceLimit, f.unit_price, [item.price_national, item.price_remote, item.price_very_remote],
                                   lastLimitPrefill.current);
      if (next == null) return f;
      lastLimitPrefill.current = next;
      return { ...f, unit_price: next };
    });
  }, [priceLimit, form.support_item_number, priceItems]);

  const { data: claims = [], isLoading: claimsLoading, error: claimsError, refetch: refetchClaims, isFetching: claimsFetching } = useQuery({
    queryKey: ["ndis-claims"],
    meta: { errorInline: true },
    queryFn: async () => {
      // The newest 200, plus every draft never exported however old it is: those are the ones the bulk claim
      // file needs, and they are the first to fall out of a newest-first page. (Deadlines come from the ageing
      // view, which applies the replacement and Ops Inbox rules to rejected claims.)
      const [recent, unlodged] = await Promise.all([
        dbUntyped.from("ndis_claims")
          .select("*, clients(name)")
          .order("created_at", { ascending: false })
          .limit(200),
        dbUntyped.from("ndis_claims")
          .select("*, clients(name)")
          .eq("status", "draft")
          .is("payment_status", null)
          .order("created_at", { ascending: false })
          .limit(2000),
      ]);
      if (recent.error) throw recent.error;
      if (unlodged.error) throw unlodged.error;
      const seen = new Set<string>();
      const merged: ClaimListRow[] = [];
      for (const c of [...(recent.data ?? []), ...(unlodged.data ?? [])] as typeof merged) {
        if (!seen.has(c.id)) { seen.add(c.id); merged.push(c); }
      }
      return merged.sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
    },
    enabled: !!tenant,
  });

  const createMut = useMutation({
    mutationFn: async () => {
      if (!tenant) throw new Error("No tenant");
      if (form.claim_type === "CANC" && !form.cancellation_reason) {
        throw new Error("A cancellation claim needs its reason code (NSDH/NSDF/NSDT/NSDO)");
      }
      if (!servicePostcodeOk) throw new Error("The service postcode must be four digits.");
      if (reasonRequired && form.region_override_reason.trim().length < 10) {
        throw new Error(form.region_override
          ? "Say why the price region is overridden (at least 10 characters), e.g. the participant agreed to remote prices for telehealth."
          : "This location prices the claim above the participant's own address. Say why (at least 10 characters).");
      }
      const total = Number(form.quantity) * Number(form.unit_price);
      const priceRow = priceItems.find((p: any) => p.support_item_number === form.support_item_number);
      const isHourly = (priceRow?.unit ?? "H") === "H";
      const from = form.service_from || today;
      const to = form.service_to || from;
      // The E1 gate refuses a claim spanning a funding-period boundary — split
      // FIRST, apportioning by days, so each tranche is charged its own days.
      // Per-occurrence (E) items never split: 0.43 of an occurrence is not a
      // thing the NDIA accepts — a spanning E-unit claim keeps its range and
      // the gate's refusal tells the operator to date it inside one period.
      const parts = isHourly
        ? await autoSplitClaimRange(form.client_id, from, to, {
            quantity: Number(form.quantity),
            hours: Number(form.quantity),
            total,
          })
        : [{ from, to, periodId: null, quantity: Number(form.quantity), hours: null, total }];
      for (const part of parts) {
        await insertMutation("ndis_claims", {
          tenant_id: tenant.id,
          client_id: form.client_id,
          service_booking_id: form.service_booking_id || null,
          support_item_number: form.support_item_number,
          quantity: part.quantity,
          unit_price: Number(form.unit_price),
          total: part.total,
          claim_date: part.from,
          supports_delivered_from: part.from,
          supports_delivered_to: part.to,
          hours: part.hours,
          gst_code: deriveGstCode(priceRow?.gst_treatment),
          claim_type: form.claim_type || null,
          cancellation_reason: form.claim_type === "CANC" ? form.cancellation_reason : null,
          notes: form.notes || null,
          delivery_mode: form.delivery_mode,
          service_postcode: form.service_postcode || null,
          service_locality: form.service_postcode ? (form.service_locality.trim() || null) : null,
          pricing_region_override: parseRegion(form.region_override) ?? null,
          pricing_region_reason: reasonRequired ? form.region_override_reason.trim() : null,
        });
      }
      return parts.length;
    },
    onSuccess: (partCount) => {
      qc.invalidateQueries({ queryKey: ["ndis-claims"] });
      toast.success(partCount > 1
        ? `Claim split into ${partCount} lines at the funding-period boundary`
        : "Claim created");
      setOpen(false);
      setForm({ client_id: "", service_booking_id: "", support_item_number: "", quantity: "", unit_price: "", notes: "", service_from: today, service_to: today, claim_type: "", cancellation_reason: "", delivery_mode: "in_person", service_postcode: "", service_locality: "", region_override: "", region_override_reason: "" });
    },
    onError: (e: any) => toast.error(e.message),
  });

  // Invoice + submit in ONE server transaction (invoice_ndis_claims): claims only flip to
  // "submitted" once their invoice exists, and claims already billed on a shift invoice are linked,
  // never invoiced a second time. Any refusal leaves every selected claim untouched.
  type ClaimInvoiceResult = {
    claim_count: number; invoice_count: number; already_invoiced: number;
    invoices: Array<{ invoice_id: string; invoice_number: string; total: number; claims: number }>;
  };
  const bulkSubmitMut = useMutation({
    mutationFn: async () => {
      if (!tenant || !user || selected.length === 0) throw new Error("Select claims to submit");
      const { data, error } = await dbRpc<ClaimInvoiceResult>("invoice_ndis_claims", { _claim_ids: selected, _submit: true });
      if (error) throw new Error(error.message);
      if (!data) throw new Error("Claims were not submitted: the server returned no result.");
      return data;
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["ndis-claims"] });
      qc.invalidateQueries({ queryKey: ["invoices"] });
      const already = result.already_invoiced > 0 ? ` (${result.already_invoiced} already on an invoice)` : "";
      toast.success(`${result.claim_count} claim(s) submitted → ${result.invoice_count} new invoice(s)${already}`, {
        description: result.invoices.map((i) => i.invoice_number).join(", ") || undefined,
        action: { label: "View Invoices", onClick: () => window.location.assign("/finance") },
      });
      setSelected([]);
    },
    onError: (e: any) => toast.error(e.message),
  });

  const generateInvoiceMut = useMutation({
    mutationFn: async () => {
      if (!tenant || selected.length === 0) throw new Error("Select claims");
      const { data, error } = await dbRpc<ClaimInvoiceResult>("invoice_ndis_claims", { _claim_ids: selected, _submit: false });
      if (error) throw new Error(error.message);
      if (!data || data.invoice_count === 0) throw new Error("No invoice was created for the selected claims.");
      return data;
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["ndis-claims"] });
      qc.invalidateQueries({ queryKey: ["invoices"] });
      toast.success(`${result.invoice_count} invoice(s) generated from ${result.claim_count} claim(s)`, {
        description: result.invoices.map((i) => i.invoice_number).join(", "),
      });
      setSelected([]);
    },
    onError: (e: any) => toast.error(e.message),
  });

  // ── Bulk claim: build NdisClaimRow[] from draft claims, validate against the
  //    current price guide, and open the review dialog. ─────────────────────────
  const openBulk = async () => {
    if (!tenant) return;
    setBulkBusy(true);
    try {
      const [priceGuide, provider] = await Promise.all([
        loadCurrentPriceGuide(),
        loadProviderProfile(tenant.id),
      ]);
      const drafts = claims.filter((c: any) => c.status === "draft");
      // NDIS numbers are encrypted at rest (PII cutover) — decrypt each participant's number
      // (staff-gated, audit-logged) so the NDIA bulk file carries the real value.
      const ndisByClient = await getClientsNdis(drafts.map((c: any) => c.client_id));
      // A draft normally has no persisted claim number (it's written at export); if one exists
      // (a re-opened claim), decrypt its snapshot so re-export preserves the submitted number.
      const claimNdis: Record<string, string> = {};
      for (const c of drafts.filter((c: any) => c.ndis_number_mask)) {
        const { data: v, error: vErr } = await dbRpc<string>("decrypt_ndis_claim_ndis", { _claim_id: c.id });
        if (vErr) throw new Error(`Couldn't read the NDIS number on claim ${c.claim_reference ?? c.id}: ${vErr.message}`);
        if (v) claimNdis[c.id] = v;
      }
      // When each draft was last put in a file (the server writes these 'exported' events), so a claim sent before is
      // shown as such, with the date, even if its payment status was cleared since.
      const lastExport: Record<string, string> = {};
      const draftIds = drafts.map((c) => String(c.id));
      for (let i = 0; i < draftIds.length; i += 150) {
        const { data: evs, error: evErr } = await dbUntyped.from("ndis_claim_events")
          .select("claim_id, created_at").eq("event_type", "exported").in("claim_id", draftIds.slice(i, i + 150));
        if (evErr) throw new Error(`Couldn't read which claims were already sent: ${evErr.message}`);
        for (const e of (evs ?? []) as Array<{ claim_id: string; created_at: string }>) {
          if (!lastExport[e.claim_id] || e.created_at > lastExport[e.claim_id]) lastExport[e.claim_id] = e.created_at;
        }
      }
      // Each row is checked against the cap for the claim's own price region (bulkRowFromClaim).
      const rows: Array<NdisClaimRow & { _claimId: string }> = drafts.map((c: any) => bulkRowFromClaim(c, {
        registrationNumber: provider.registrationNumber,
        abn: provider.abn,
        ndisNumber: claimNdis[c.id] || ndisByClient[c.client_id] || "",
        claimReference: c.claim_reference || deriveClaimReference(c.id),
        lastExportedAt: lastExport[c.id] ?? null,
      }));
      const { results } = validateBatch(rows, priceGuide);
      setBulkRows(rows);
      setBulkResults(results);
      setBulkProvider(provider);
      setBulkGuide(priceGuide);
      setBulkOpen(true);
      // Log a 'validated' event per row (best-effort).
      rows.forEach((r, i) => logClaimEvent(tenant.id, user?.id ?? null, {
        claimId: r._claimId, claimReference: r.claimReference,
        toStatus: results[i].valid ? "validated" : "draft",
        eventType: "validated",
        detail: results[i].valid ? undefined : { errors: results[i].errors },
      }));
    } catch (e: any) {
      toast.error(e.message || "Could not load price guide");
    } finally {
      setBulkBusy(false);
    }
  };

  // Choosing to send one claim again (one already in a file that was never lodged) re-checks the rows.
  const chooseResend = (index: number, on: boolean) => {
    if (!bulkGuide) return;
    const rows = bulkRows.map((r, i) => (i === index && r.alreadyExported === "pending" ? { ...r, resend: on } : r));
    setBulkRows(rows);
    setBulkResults(validateBatch(rows, bulkGuide).results);
  };

  // Export the NDIA bulk CSV for VALID rows only; persist claim_reference + mark
  // exported; log an 'exported' event per claim.
  const exportBulkCsv = async () => {
    if (!tenant) return;
    const validIdx = bulkResults.filter((r) => r.valid).map((r) => r.index);
    const validRows = validIdx.map((i) => bulkRows[i]);
    if (validRows.length === 0) { toast.error("No valid rows to export"); return; }
    setBulkBusy(true);
    try {
      // Mark the claims exported FIRST, on the server, in one call (mark_ndis_claims_exported, 20261224211200): it
      // marks each claim it can and logs its 'exported' event, and reports the ones it refused (the claim gate, for
      // instance a claim priced for a registration group no longer on record, or not a draft of this organisation).
      // The file then holds only the claims the server accepted: a refused claim stays a draft and is not sent.
      const { data: result, error: markError } = await dbRpc<{
        accepted: string[];
        refused: Array<{ id: string; claim_reference: string | null; message: string }>;
      }>("mark_ndis_claims_exported", {
        _rows: validRows.map((r) => ({
          id: r._claimId,
          claim_reference: r.claimReference,
          registration_number: r.registrationNumber,
          ndis_number: r.ndisNumber,
          supports_delivered_from: r.supportsDeliveredFrom.split("/").reverse().join("-"),
          supports_delivered_to: r.supportsDeliveredTo.split("/").reverse().join("-"),
          gst_code: r.gstCode,
          claim_type: r.claimType || null,
          abn: r.abn || null,
          // Only on a claim already in a file that the user chose to send again, naming the export they saw; the
          // server refuses it otherwise, and if the claim was sent again since.
          ...(r.alreadyExported === "pending" && r.resend ? { resend: true, resend_of: r.lastExportedAt ?? null } : {}),
        })),
      });
      qc.invalidateQueries({ queryKey: ["ndis-claims"] });
      if (markError || !result || !Array.isArray(result.accepted)) {
        throw new Error(`The claims could not be marked as exported${markError ? `: ${markError.message.replace(/\.\s*$/, "")}` : ""}. No file was downloaded; fix this and export again.`);
      }
      const acceptedIds = new Set(result.accepted);
      const accepted = validRows.filter((r) => acceptedIds.has(r._claimId));
      const refused = result.refused ?? [];
      if (accepted.length === 0) {
        toast.error("No claim could be exported", { description: refused[0]?.message });
        return;
      }
      const csv = generateBulkCsv(accepted);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      // NDIA rejects filenames over 20 characters — "bpr-YYYYMMDD.csv" is 16.
      a.download = `bpr-${orgToday().replace(/-/g, "")}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      if (refused.length > 0) {
        toast.warning(`Exported ${accepted.length} claim line(s); ${refused.length} refused and left as drafts`, {
          description: `${refused[0].claim_reference ?? refused[0].id}: ${refused[0].message}`,
        });
      } else {
        toast.success(`Exported ${accepted.length} claim line(s) to NDIA CSV`);
      }
      setBulkOpen(false);
    } catch (e: any) {
      toast.error(e.message || "Export failed");
    } finally {
      setBulkBusy(false);
    }
  };

  // Import the myplace/PACE payment outcome CSV; reconcile per-row onto
  // claim_reference; surface rejects for re-claim.
  const importOutcomes = async (file: File) => {
    if (!tenant) return;
    setBulkBusy(true);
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
      const outcomes = parsePaymentOutcomes(raw);
      let updated = 0, notFound = 0;
      const rejections: Array<{ cause: ReturnType<typeof mapRejection> }> = [];
      for (const o of outcomes) {
        const { data: found } = await dbUntyped.from("ndis_claims")
          .select("id, status, support_item_number, client_id")
          .eq("tenant_id", tenant.id).eq("claim_reference", o.claimReference).maybeSingle();
        if (!(found as any)?.id) { notFound++; continue; }
        // Classify each rejection into a CAUSE (phase E): admins fix causes,
        // not lines — same group key means one card, one fix, in the ops inbox.
        const cause = o.paymentStatus === "rejected"
          ? mapRejection({
              rejectCode: o.rejectCode, rejectReason: o.rejectReason,
              supportItemNumber: (found as any).support_item_number,
              clientId: (found as any).client_id,
            })
          : null;
        if (cause) rejections.push({ cause });
        await dbUntyped.from("ndis_claims").update({
          payment_status: o.paymentStatus,
          payment_amount: o.paymentAmount ?? null,
          reject_code: o.rejectCode ?? null,
          reject_reason: o.rejectReason ?? null,
          reject_cause: cause?.key ?? null,
          reject_group_key: cause?.groupKey ?? null,
          reconciled_at: new Date().toISOString(),
          status: o.paymentStatus === "rejected" ? "rejected" : o.paymentStatus === "paid" ? "paid" : (found as any).status,
        }).eq("id", (found as any).id);
        await logClaimEvent(tenant.id, user?.id ?? null, {
          claimId: (found as any).id, claimReference: o.claimReference,
          toStatus: o.paymentStatus, eventType: "payment_outcome",
          detail: { amount: o.paymentAmount, rejectCode: o.rejectCode, rejectReason: o.rejectReason, cause: cause?.key },
        });
        // Real-time ops-inbox card (the hourly sweep is the safety net). Same
        // group key ⇒ the rejections land as one cause card with one fix.
        if (cause) {
          const { data: claimRow } = await dbUntyped.from("ndis_claims")
            .select("total").eq("id", (found as any).id).single();
          await dbRpc("emit_ops_exception", {
            _tenant: tenant.id, _type: "claim_rejection", _severity: "money",
            _cause: o.rejectReason ? `Claim rejected: ${o.rejectReason}` : `Claim rejected (${cause.label})`,
            _source_table: "ndis_claims", _source_id: (found as any).id,
            _entities: [{ kind: "claim", id: (found as any).id, item: (found as any).support_item_number }],
            _impact: { revenue: -Number(claimRow?.total ?? 0), net: -Number(claimRow?.total ?? 0) },
            _group_key: cause.groupKey,
            _actions: [
              { key: "resubmit", label: "Fix the cause and resubmit the group", suggested: true },
              { key: "write_off", label: "Write the group off", suggested: false },
            ],
            _rule_id: "IMPORT-CR", _rule_version: 1,
          }).catch(() => { /* the sweep will emit it */ });
        }
        updated++;
      }
      qc.invalidateQueries({ queryKey: ["ndis-claims"] });
      if (rejections.length > 0) {
        const groups = groupRejections(rejections);
        const top = [...groups.values()].sort((a, b) => b.items.length - a.items.length)[0];
        toast.warning(
          `Reconciled ${updated} outcome(s): ${rejections.length} rejected across ${groups.size} cause(s)`,
          { description: `Largest: ${top.cause.label} (${top.items.length} line(s)). ${top.cause.suggestedAction}` },
        );
      } else {
        toast.success(`Reconciled ${updated} outcome(s)${notFound ? `; ${notFound} reference(s) not found` : ""}`);
      }
    } catch (e: any) {
      toast.error(e.message || "Outcome import failed");
    } finally {
      setBulkBusy(false);
    }
  };

  const clientBookings = bookings.filter((b: any) => b.client_id === form.client_id);

  const handleItemSelect = (itemNumber: string) => {
    lastLimitPrefill.current = null;
    const priceItem = priceItems.find((p: any) => p.support_item_number === itemNumber);
    setForm(f => ({
      ...f,
      support_item_number: itemNumber,
      unit_price: priceItem ? String(priceForRegion(priceItem, effectiveRegion) ?? priceItem.price_national) : f.unit_price,
    }));
  };

  // How long is left to lodge each claim, from the ageing view (public.ndis_claim_ageing): one source for this
  // list, Billing Ops and the dashboard. A claim the view does not list has been lodged, replaced or given up.
  const ageing = useClaimAgeing();
  const claimAgeing = new Map<string, AgeingRow>(
    (ageing.data ?? []).filter((r) => r.source_kind === "claim").map((r) => [r.source_id, r]),
  );
  const deadlineOf = (c: ClaimListRow): AgeingRow | null => claimAgeing.get(c.id) ?? null;
  const dueSoon = [...claimAgeing.values()].filter((r) => levelRank(r.level) >= levelRank("due_soon"));
  const formDeadline = /^\d{4}-\d{2}-\d{2}$/.test(form.service_from)
    ? claimDeadline(form.service_from, deadlineToday, orgWindowDays) : null;

  const toggleSelect = (id: string) => setSelected(s => s.includes(id) ? s.filter(x => x !== id) : [...s, id]);
  const draftClaims = claims.filter((c: any) => c.status === "draft");
  const totalDraft = draftClaims.reduce((s: number, c: any) => s + Number(c.total), 0);
  const totalSubmitted = claims.filter((c: any) => c.status === "submitted").reduce((s: number, c: any) => s + Number(c.total), 0);
  const totalPaid = claims.filter((c: any) => c.status === "paid").reduce((s: number, c: any) => s + Number(c.total), 0);

  return (
    <div className="space-y-4">
      <ClaimingGateBanner program="ndis" />
      {dueSoon.length > 0 && (
        <div role="status" className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm">
          <AlertTriangle className="h-4 w-4 text-warning-emphasis mt-0.5 shrink-0" />
          <p>
            {dueSoon.length} claim{dueSoon.length === 1 ? " has" : "s have"} 30 days or fewer left to be lodged with the NDIA, or
            {dueSoon.length === 1 ? " is" : " are"} already past a deadline. For supports delivered from 1 Dec 2026, a claim made
            more than 90 days after delivery is not paid unless exceptional circumstances apply.{" "}
            <Link to="/admin/billing-ops#claim-deadlines" className="font-medium text-primary hover:underline">See every unclaimed support</Link>
          </p>
        </div>
      )}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: "Draft", value: `$${totalDraft.toFixed(2)}`, count: draftClaims.length },
          { label: "Submitted", value: `$${totalSubmitted.toFixed(2)}`, count: claims.filter((c: any) => c.status === "submitted").length },
          { label: "Paid", value: `$${totalPaid.toFixed(2)}`, count: claims.filter((c: any) => c.status === "paid").length },
          { label: "Claims listed", value: claims.length, count: null },
        ].map(k => (
          <Card key={k.label}>
            <CardContent className="pt-4">
              <p className="text-sm text-muted-foreground">{k.label}</p>
              <p className="text-xl font-bold">{k.value}</p>
              {k.count !== null && <p className="text-xs text-muted-foreground">{k.count} claim(s)</p>}
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="flex flex-col sm:flex-row gap-2 justify-between">
        <div className="flex flex-wrap gap-2">
          {selected.length > 0 && (
            <>
              <Button size="sm" variant="outline" onClick={() => bulkSubmitMut.mutate()} disabled={bulkSubmitMut.isPending || !canClaimNdis}>
                <Send className="h-4 w-4 mr-1" /> Submit {selected.length} Claim(s)
              </Button>
              <Button size="sm" variant="outline" onClick={() => generateInvoiceMut.mutate()} disabled={generateInvoiceMut.isPending}>
                <Receipt className="h-4 w-4 mr-1" /> Generate Invoice
              </Button>
            </>
          )}
          <Button size="sm" variant="outline" onClick={openBulk} disabled={bulkBusy || draftClaims.length === 0 || !canClaimNdis}>
            <FileDown className="h-4 w-4 mr-1" /> Bulk Claim CSV
          </Button>
          <Button size="sm" variant="outline" asChild disabled={bulkBusy}>
            <label className="cursor-pointer">
              <Upload className="h-4 w-4 mr-1" /> Import Outcome
              <input type="file" accept=".csv" className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) importOutcomes(f); e.currentTarget.value = ""; }} />
            </label>
          </Button>
          {/* Direct PRODA (B2B) lodgement is not offered: it needs Services Australia software-vendor
              registration, which ProtectorCare does not hold yet, so the submit-proda-claims function
              can only answer vendor_registration_required. Claims are lodged with the Bulk Claim CSV
              in the myplace provider portal, and outcomes come back through Import Outcome. */}
          <span className="text-xs text-muted-foreground self-center max-w-[16rem]" title="Direct PRODA lodgement needs Services Australia software-vendor registration, which is not in place yet.">
            Lodge via Bulk Claim CSV in myplace — direct PRODA submission isn't available yet.
          </span>
          <ClaimGateSettings />
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" /> New Claim</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Create NDIS Claim</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div>
                <Label>Client *</Label>
                <Select value={form.client_id} onValueChange={v => setForm(f => ({ ...f, client_id: v, service_booking_id: "" }))}>
                  <SelectTrigger><SelectValue placeholder="Select client" /></SelectTrigger>
                  <SelectContent>{clients.map((c: any) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              {clientBookings.length > 0 && (
                <div>
                  <Label>Service Booking</Label>
                  <Select value={form.service_booking_id} onValueChange={v => {
                    const bk = clientBookings.find((b: any) => b.id === v);
                    setForm(f => ({ ...f, service_booking_id: v, support_item_number: bk?.support_item_number || f.support_item_number }));
                  }}>
                    <SelectTrigger><SelectValue placeholder="Link to booking" /></SelectTrigger>
                    <SelectContent>{clientBookings.map((b: any) => <SelectItem key={b.id} value={b.id}>{b.support_item_number}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              )}
              <div>
                <Label>Support Item *</Label>
                <Select value={form.support_item_number} onValueChange={handleItemSelect}>
                  <SelectTrigger><SelectValue placeholder="Select item" /></SelectTrigger>
                  <SelectContent>{priceItems.map((p: any) => <SelectItem key={p.support_item_number} value={p.support_item_number}>{p.support_item_number} — {p.support_item_name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              {silContextWarning && (
                <div className="flex gap-2 rounded-md border border-warning bg-warning/15 p-2.5">
                  <AlertTriangle className="h-4 w-4 text-warning-emphasis mt-0.5 shrink-0" />
                  <p className="text-xs">{silContextWarning}</p>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Service from *</Label><Input type="date" value={form.service_from} onChange={e => setForm(f => ({ ...f, service_from: e.target.value, service_to: f.service_to < e.target.value ? e.target.value : f.service_to }))} /></div>
                <div><Label>Service to *</Label><Input type="date" value={form.service_to} onChange={e => setForm(f => ({ ...f, service_to: e.target.value }))} /></div>
              </div>
              {formDeadline && formDeadline.level !== "ok" && (
                <div data-testid="claim-form-deadline" className={`flex gap-2 rounded-md border p-2.5 ${formDeadline.level === "expired" ? "border-destructive bg-destructive/10" : "border-warning bg-warning/15"}`}>
                  <AlertTriangle className="h-4 w-4 text-warning-emphasis mt-0.5 shrink-0" />
                  <p className="text-xs">
                    {formDeadline.level === "expired"
                      ? formDeadline.ageDays > formDeadline.statutoryWindowDays
                        ? `This support was delivered ${formDeadline.ageDays} days ago, past the ${formDeadline.statutoryWindowDays}-day claiming timeframe, so the claim will be refused here. The NDIA pays a late claim only in exceptional circumstances, through a Claim and Payment Enquiry with evidence. Do not change the service date to fit the window.`
                        : `This support was delivered ${formDeadline.ageDays} days ago, past your organisation's own ${formDeadline.windowDays}-day claim window, so the claim will be refused here. A company admin can change that window under Claim gates. Do not change the service date to fit the window.`
                      : formDeadline.level === "past_90_days"
                        ? `This support was delivered ${formDeadline.ageDays} days ago, before 1 Dec 2026. It can still be saved until ${formDeadline.deadline}, but it is not settled that the old two-year window still applies, and the NDIA says it is increasing its scrutiny of older claims. Lodge it now.`
                        : `Lodge this claim by ${formDeadline.warnDeadline}: ${formDeadline.daysLeft === 0 ? "today is the last day" : `${formDeadline.daysLeft} day${formDeadline.daysLeft === 1 ? "" : "s"} left`}.`}
                  </p>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Quantity (hours/units) *</Label><Input type="number" value={form.quantity} onChange={e => setForm(f => ({ ...f, quantity: e.target.value }))} /></div>
                <div><Label>Unit Price ($) *</Label><Input type="number" value={form.unit_price} onChange={e => setForm(f => ({ ...f, unit_price: e.target.value }))} /></div>
              </div>
              {registrationNote && (
                <p className="text-xs text-warning-emphasis" role="note">{registrationNote}</p>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Claim type</Label>
                  <Select value={form.claim_type || "standard"} onValueChange={v => setForm(f => ({ ...f, claim_type: v === "standard" ? "" : v, cancellation_reason: v === "CANC" ? f.cancellation_reason : "" }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {CLAIM_TYPES.map((t) => (
                        <SelectItem key={t || "standard"} value={t || "standard"}>
                          {t === "" ? "Standard (blank)" : t === "CANC" ? "CANC — cancellation" : t === "TRAN" ? "TRAN — provider travel" : t === "NF2F" ? "NF2F — non face-to-face" : t === "THLT" ? "THLT — telehealth" : t === "REPW" ? "REPW — report writing" : t === "IRSS" ? "IRSS — irregular SIL" : t}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {form.claim_type === "CANC" && (
                  <div>
                    <Label>Cancellation reason *</Label>
                    <Select value={form.cancellation_reason} onValueChange={v => setForm(f => ({ ...f, cancellation_reason: v }))}>
                      <SelectTrigger><SelectValue placeholder="NSD…" /></SelectTrigger>
                      <SelectContent>
                        {RATES.ndis.cancellationReasons.map((r) => (
                          <SelectItem key={r} value={r}>
                            {r === "NSDH" ? "NSDH — no show, health" : r === "NSDF" ? "NSDF — no show, family" : r === "NSDT" ? "NSDT — no show, transport" : "NSDO — no show, other"}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
              <div className="space-y-2 rounded-md border p-2.5">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Delivered</Label>
                    <Select value={form.delivery_mode} onValueChange={v => setForm(f => ({ ...f, delivery_mode: v }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="in_person">In person</SelectItem>
                        <SelectItem value="telehealth">Telehealth (priced where the worker is)</SelectItem>
                        <SelectItem value="non_face_to_face">Non-face-to-face (priced where the worker is)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Price region</Label>
                    <Select value={form.region_override || "derived"} onValueChange={v => setForm(f => ({ ...f, region_override: v === "derived" ? "" : v }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="derived">From the location</SelectItem>
                        {NDIS_REGIONS.map((r) => <SelectItem key={r} value={r}>Override: {REGION_LABEL[r]}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>{form.delivery_mode === "in_person" ? "Service postcode" : "Worker's postcode"}</Label>
                    <Input inputMode="numeric" maxLength={4}
                      placeholder={form.delivery_mode === "in_person" ? "Participant's address" : "Organisation's site"}
                      value={form.service_postcode}
                      onChange={e => setForm(f => ({ ...f, service_postcode: e.target.value.replace(/\D/g, "") }))} />
                  </div>
                  <div>
                    <Label>{form.delivery_mode === "in_person" ? "Service suburb" : "Worker's suburb"}</Label>
                    <Input placeholder="e.g. Broken Hill" value={form.service_locality} disabled={!form.service_postcode}
                      onChange={e => setForm(f => ({ ...f, service_locality: e.target.value }))} />
                  </div>
                </div>
                {reasonRequired && (
                  <div>
                    <Label>{form.region_override ? "Why is the region overridden? *" : "Why is this location priced above the participant's address? *"}</Label>
                    <Input value={form.region_override_reason} placeholder="e.g. Participant agreed to remote prices for telehealth"
                      onChange={e => setForm(f => ({ ...f, region_override_reason: e.target.value }))} />
                  </div>
                )}
                {form.client_id && (
                  <div className="text-xs">
                    {regionPreviewError
                      ? <p className="text-destructive">Couldn't work out the price region: {(regionPreviewError as Error).message}</p>
                      : <p className="text-muted-foreground">{regionLine.text}</p>}
                    {regionLine.warning && (
                      <p className="mt-1 flex gap-1.5 text-warning-emphasis"><AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />{regionLine.warning}</p>
                    )}
                  </div>
                )}
              </div>
              {form.quantity && form.unit_price && (
                <div className="flex items-center gap-2 p-2 bg-muted rounded">
                  <DollarSign className="h-4 w-4" />
                  <span className="font-semibold">Total: ${(Number(form.quantity) * Number(form.unit_price)).toFixed(2)}</span>
                </div>
              )}
              <div><Label>Notes</Label><Input value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} placeholder="Optional notes" /></div>
            </div>
            <Button onClick={() => createMut.mutate()} disabled={!form.client_id || !form.support_item_number || !form.quantity || !form.unit_price || createMut.isPending} className="mt-2 w-full">
              {createMut.isPending ? "Creating..." : "Create Claim"}
            </Button>
          </DialogContent>
        </Dialog>
      </div>

      {/* Bulk claim review — validate before export; per-row errors shown, never dropped silently. */}
      <Dialog open={bulkOpen} onOpenChange={setBulkOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader><DialogTitle>Bulk Payment Request — review &amp; export</DialogTitle></DialogHeader>
          {(() => {
            const validCount = bulkResults.filter((r) => r.valid).length;
            const invalidCount = bulkResults.length - validCount;
            return (
              <>
                {bulkProvider && (bulkProvider.registrationNumber || bulkProvider.abn) && (
                  <p className="text-xs text-muted-foreground" data-testid="bulk-provider">
                    On every row: registration number <span className="font-mono">{bulkProvider.registrationNumber || "none"}</span>
                    {" · "}ABN <span className="font-mono">{bulkProvider.abn ? formatAbn(bulkProvider.abn) : "none"}</span>
                  </p>
                )}
                {bulkProvider && !bulkProvider.registrationNumber && (
                  <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 p-2.5 text-xs">
                    Your organisation&apos;s NDIS registration number is not on record, or not verified yet, so no row can be
                    exported. Add it under Admin, Registration; once it is verified it goes on every row.
                  </p>
                )}
                {bulkProvider && bulkProvider.registrationNumber && !bulkProvider.abn && (
                  <p className="rounded-md border border-warning/30 bg-warning/10 p-2.5 text-xs">
                    Your organisation has no ABN on record (Settings, Company), so the ABN column will be blank. The NDIA lists
                    missing ABN details among the reasons it rejects claims.
                  </p>
                )}
                {bulkRows.some((r) => r.alreadyExported === "pending") && (
                  <div className="rounded-md border border-warning/30 bg-warning/10 p-2.5 text-xs space-y-1.5" data-testid="bulk-resend">
                    <p>
                      {bulkRows.filter((r) => r.alreadyExported === "pending").length} claim(s) are already in a bulk claim file and
                      awaiting their outcome, so they are left out: sending them again could claim them from the NDIA twice.
                      Tick &quot;Send again&quot; on a claim only if the file it went in was never lodged with the NDIA.
                    </p>
                  </div>
                )}
                <div className="flex items-center gap-3 text-sm">
                  <span className="flex items-center gap-1 text-success"><CheckCircle2 className="h-4 w-4" /> {validCount} valid</span>
                  {invalidCount > 0 && <span className="flex items-center gap-1 text-destructive"><AlertTriangle className="h-4 w-4" /> {invalidCount} with errors</span>}
                  <span className="text-muted-foreground ml-auto">Only valid rows are exported.</span>
                </div>
                <div className="max-h-[50vh] overflow-auto rounded border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Ref</TableHead><TableHead>NDIS #</TableHead><TableHead>Support</TableHead>
                        <TableHead className="text-right">Unit $</TableHead><TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {bulkResults.map((r) => {
                        const row = bulkRows[r.index];
                        return (
                          <TableRow key={r.index} className={r.valid ? "" : "bg-destructive/5"}>
                            <TableCell className="font-mono text-xs">{row.claimReference}</TableCell>
                            <TableCell className="font-mono text-xs">{row.ndisNumber || "—"}</TableCell>
                            <TableCell className="font-mono text-xs">
                              {row.supportNumber || "—"}
                              <div className="font-sans text-muted-foreground">{REGION_LABEL[row.region ?? "national"]}</div>
                            </TableCell>
                            <TableCell className="text-right">${Number(row.unitPrice).toFixed(2)}</TableCell>
                            <TableCell>
                              {r.valid ? <Badge variant="default">valid</Badge> : (
                                <div className="text-xs text-destructive">
                                  {r.errors.map((e, i) => <div key={i}>{e.field}: {e.message}</div>)}
                                </div>
                              )}
                              {row.alreadyExported === "pending" && (
                                <label className="mt-1 flex items-center gap-1.5 text-xs">
                                  <Checkbox checked={!!row.resend} onCheckedChange={(v) => chooseResend(r.index, v === true)}
                                    aria-label={`Send ${row.claimReference} again`} />
                                  <span>Send again{row.lastExportedAt ? ` (sent ${new Date(row.lastExportedAt).toLocaleString("en-AU")})` : ""}</span>
                                </label>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={() => setBulkOpen(false)}>Cancel</Button>
                  <Button onClick={exportBulkCsv} disabled={bulkBusy || validCount === 0}>
                    <FileDown className="h-4 w-4 mr-1" /> Export {validCount} to NDIA CSV
                  </Button>
                </div>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      {claimsError ? (
        <QueryError what="NDIS claims" error={claimsError} onRetry={() => void refetchClaims()} retrying={claimsFetching} />
      ) : claimsLoading ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Loading claims…</p>
      ) : claims.length === 0 ? (
        <EmptyState icon={FileText} title="No claims yet" description="Create NDIS claims from completed shifts or manually." />
      ) : (
        <Card className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8" />
                <TableHead>Client</TableHead>
                <TableHead>Support Item</TableHead>
                <TableHead>Region</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead className="text-right">Unit Price</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Lodge by</TableHead>
                <TableHead>Date</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {claims.map((c: any) => (
                <TableRow key={c.id}>
                  <TableCell>
                    {c.status === "draft" && (
                      <Checkbox checked={selected.includes(c.id)} onCheckedChange={() => toggleSelect(c.id)} />
                    )}
                  </TableCell>
                  <TableCell className="font-medium">{c.clients?.name || "—"}</TableCell>
                  <TableCell className="font-mono text-xs">{c.support_item_number}</TableCell>
                  <TableCell className="text-xs">
                    <RegionCell region={parseRegion(c.pricing_region)} detail={c.pricing_region_detail as PricingRegionDetail | null} />
                  </TableCell>
                  <TableCell className="text-right">{c.quantity}</TableCell>
                  <TableCell className="text-right">${Number(c.unit_price).toFixed(2)}</TableCell>
                  <TableCell className="text-right font-semibold">${Number(c.total).toFixed(2)}</TableCell>
                  <TableCell>
                    <Badge variant={statusColors[c.status] as any || "secondary"}>{c.status}</Badge>
                    {c.status === "draft" && c.payment_status === "pending" && (
                      <Badge variant="outline" className="ml-1" title="In a bulk claim file, awaiting its outcome">exported</Badge>
                    )}
                    {c.status === "draft" && c.payment_status && c.payment_status !== "pending" && (
                      <Badge variant="outline" className="ml-1" title={`Sent; outcome: ${c.payment_status}`}>sent: {String(c.payment_status)}</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    {(() => {
                      const r = deadlineOf(c);
                      return r
                        ? <ClaimDeadlineBadge d={{ level: r.level, daysLeft: r.days_left, deadline: r.deadline, warnDeadline: r.warn_deadline }} />
                        : <span className="text-xs text-muted-foreground">—</span>;
                    })()}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{c.claim_date}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}

// The region a claim was capped at, with a marker when it was overridden or the place was uncertain.
function RegionCell({ region, detail }: { region: NdisRegion | undefined; detail: PricingRegionDetail | null }) {
  if (!region) return <span className="text-muted-foreground" title="Saved before remoteness pricing: checked against the national cap.">—</span>;
  const line = describePricingRegion(detail);
  return (
    <span title={[line.text, line.warning].filter(Boolean).join(" ")} className="whitespace-nowrap">
      {REGION_LABEL[region]}
      {detail?.override && <Badge variant="outline" className="ml-1">override</Badge>}
      {!detail?.override && line.warning && <AlertTriangle className="ml-1 inline h-3.5 w-3.5 text-warning-emphasis" aria-label={line.warning} />}
    </span>
  );
}
