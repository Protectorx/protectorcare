import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { Upload, FileText, Loader2, Sparkles, Plus, AlertTriangle } from "lucide-react";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { getAiStats, buildCorrectionHint, shouldAutoApprove, recordAiFeedback } from "@/lib/ai-learning";
import { startApproval } from "@/lib/approval-engine";
import { autoAssignShift } from "@/lib/worker-allocation-engine";
import { initFundingBucketsFromSupports } from "@/lib/budget-consumption";
import { classifyFeeTier } from "@/lib/umbrella-fee";

interface CarePlanUploadProps {
  segment: "ndis" | "aged_care";
  onPlanCreated?: () => void;
}

interface ExtractedData {
  client_name?: string;
  ndis_number?: string;
  hcp_level?: number;
  plan_start_date?: string;
  plan_end_date?: string;
  total_budget?: number;
  plan_manager?: string;
  support_coordinator?: string;
  goals?: string[];
  support_categories?: Array<{
    category: string;
    support_item_number?: string;
    support_item_name?: string;
    unit_price?: number;
    allocated_hours: number;
    allocated_amount: number;
  }>;
  notes?: string;
  confidence?: number; // 0..1 overall extraction confidence (F6)
  low_confidence_fields?: string[]; // keys the model was unsure about
  is_complex?: boolean; // AI-detected complex / restrictive-practice participant → +2% QA levy
  complexity_reason?: string; // why the AI flagged complexity (for reviewer context)
  // Segment detection: what the AI judges the document to be from its CONTENT, independent of
  // which tab it was uploaded in. Drives auto-correction of a misfiled plan (NDIS vs aged care).
  detected_segment?: "ndis" | "aged_care";
  segment_signal?: string;      // short phrase quoting the evidence
  segment_confidence?: number;  // 0..1 confidence in detected_segment
}

const MAX_EXTRACTION_CHARS = 18000;

function toNumber(value: unknown, fallback = 0) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const normalized = Number(value.replace(/[$,]/g, "").trim());
    if (Number.isFinite(normalized)) return normalized;
  }
  return fallback;
}

function parseExtractedData(reply: string): ExtractedData | null {
  const cleaned = reply
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```/i, "")
    .replace(/```$/i, "")
    .trim();

  const candidate = cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned;

  try {
    const parsed = JSON.parse(candidate);
    return {
      client_name: parsed.client_name?.trim?.() || undefined,
      ndis_number: parsed.ndis_number?.trim?.() || undefined,
      hcp_level: toNumber(parsed.hcp_level, 0) || undefined,
      plan_start_date: parsed.plan_start_date || undefined,
      plan_end_date: parsed.plan_end_date || undefined,
      total_budget: toNumber(parsed.total_budget, 0),
      plan_manager: parsed.plan_manager?.trim?.() || undefined,
      support_coordinator: parsed.support_coordinator?.trim?.() || undefined,
      goals: Array.isArray(parsed.goals) ? parsed.goals.map((goal: unknown) => String(goal).trim()).filter(Boolean) : [],
      support_categories: Array.isArray(parsed.support_categories)
        ? parsed.support_categories.map((category: any) => ({
            category: String(category?.category || category?.support_item_name || "General Support").trim(),
            support_item_number: category?.support_item_number ? String(category.support_item_number).trim() : undefined,
            support_item_name: category?.support_item_name ? String(category.support_item_name).trim() : undefined,
            unit_price: toNumber(category?.unit_price, 0),
            allocated_hours: toNumber(category?.allocated_hours, 0),
            allocated_amount: toNumber(category?.allocated_amount, 0),
          })).filter((category: any) => category.category)
        : [],
      notes: parsed.notes?.trim?.() || undefined,
      confidence: (() => {
        const c = toNumber(parsed.confidence, NaN);
        return Number.isFinite(c) ? Math.max(0, Math.min(1, c)) : undefined;
      })(),
      low_confidence_fields: Array.isArray(parsed.low_confidence_fields)
        ? parsed.low_confidence_fields.map((f: unknown) => String(f).trim()).filter(Boolean)
        : undefined,
      is_complex: parsed.is_complex === true || parsed.is_complex === "true" || undefined,
      complexity_reason: parsed.complexity_reason?.trim?.() || undefined,
      detected_segment: parsed.detected_segment === "ndis" ? "ndis"
        : (parsed.detected_segment === "aged_care" || parsed.detected_segment === "aged care" || parsed.detected_segment === "hcp")
          ? "aged_care" : undefined,
      segment_signal: parsed.segment_signal?.trim?.() || undefined,
      segment_confidence: (() => {
        const c = toNumber(parsed.segment_confidence, NaN);
        return Number.isFinite(c) ? Math.max(0, Math.min(1, c)) : undefined;
      })(),
    };
  } catch {
    return null;
  }
}

// The programme a plan should be FILED under: the AI's content-based detection when it is present
// and reasonably confident, otherwise the programme the user picked. Detection only overrides the
// user's tab when the model is confident (>= 0.6) — a low-confidence guess never wins.
function effectiveSegmentOf(parsed: ExtractedData | null, chosen: "ndis" | "aged_care"): "ndis" | "aged_care" {
  const det = parsed?.detected_segment;
  const conf = parsed?.segment_confidence ?? 0;
  return det && det !== chosen && conf >= 0.6 ? det : chosen;
}

// True when the AI confidently judges the document to be a DIFFERENT programme than the one chosen.
function segmentMismatch(parsed: ExtractedData | null, chosen: "ndis" | "aged_care"): boolean {
  return effectiveSegmentOf(parsed, chosen) !== chosen;
}

async function extractPdfText(file: File) {
  const pdfjs = await import("pdfjs-dist/build/pdf.mjs");
  if ((pdfjs as any).GlobalWorkerOptions) {
    (pdfjs as any).GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  }

  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = (pdfjs as any).getDocument({ data });
  const pdf = await loadingTask.promise;
  const pages: string[] = [];

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const textContent = await page.getTextContent();
    const pageText = textContent.items
      .map((item: any) => item?.str || "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    if (pageText) pages.push(pageText);
  }

  await loadingTask.destroy?.();
  return pages.join("\n\n");
}

async function extractDocxText(file: File) {
  const mammoth = await import("mammoth/mammoth.browser");
  const result = await (mammoth as any).extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return String(result?.value || "");
}

async function extractDocumentText(file: File) {
  const lowerName = file.name.toLowerCase();

  let rawText = "";
  if (lowerName.endsWith(".pdf")) {
    rawText = await extractPdfText(file);
  } else if (lowerName.endsWith(".docx")) {
    rawText = await extractDocxText(file);
  } else {
    throw new Error("AI extraction currently supports PDF and DOCX care plans.");
  }

  return rawText
    .replace(/\r/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_EXTRACTION_CHARS);
}

export default function CarePlanUpload({ segment, onPlanCreated }: CarePlanUploadProps) {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"upload" | "manual">("upload");
  const [uploading, setUploading] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [extractedData, setExtractedData] = useState<ExtractedData | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadedDocumentPath, setUploadedDocumentPath] = useState<string | null>(null);
  const [selectedClientId, setSelectedClientId] = useState("");
  const [autoMatchedClient, setAutoMatchedClient] = useState<string | null>(null);

  const [form, setForm] = useState({
    ndis_number: "",
    hcp_level: "1",
    plan_start_date: "",
    plan_end_date: "",
    plan_manager: "",
    support_coordinator: "",
    total_budget: "0",
    notes: "",
  });

  const [clients, setClients] = useState<any[]>([]);

  // Load clients
  const loadClients = async () => {
    const { data } = await dbUntyped.from("clients")
      .select("id, name")
      .eq("tenant_id", tenantId!)
      .is("deleted_at", null)
      .order("name");
    setClients(data || []);
    return data || [];
  };

  // Auto-match or create client from extracted data
  const autoMatchOrCreateClient = async (parsed: ExtractedData, existingClients: any[]) => {
    if (!tenantId || !parsed.client_name) return;

    const extractedName = parsed.client_name.trim().toLowerCase();
    const extractedNdis = parsed.ndis_number?.trim();

    // Try matching by NDIS number first (exact match). The number is encrypted at rest, so match
    // via the staff-gated, tenant-scoped resolver RPC rather than an in-memory column compare.
    if (extractedNdis) {
      const { data: matchedId } = await dbRpc<string | null>("resolve_client_by_ndis", { _ndis: extractedNdis });
      if (matchedId) {
        const ndisMatch = existingClients.find((c: any) => c.id === matchedId);
        const matchedName = ndisMatch?.name ?? "existing client";
        setSelectedClientId(matchedId);
        setAutoMatchedClient(matchedName);
        toast.success(`Matched to existing client: ${matchedName}`);
        return;
      }
    }

    // Fuzzy match by name. The substring arms are BOUNDED: an unbounded two-way `includes`
    // matched an extracted "Joanne Smith" to an existing client named "Ann", silently attaching
    // a care plan — and, before the review gate was real, immediately creating shifts — against
    // the wrong participant. Require a substantial name (>= 6 chars) and a token-boundary hit,
    // so "Ann" can no longer swallow "Joanne".
    const hasWordBoundaryMatch = (haystack: string, needle: string) =>
      needle.length >= 6 &&
      new RegExp(`(^|\\s)${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`).test(haystack);
    const nameMatch = existingClients.find(
      (c: any) => c.name && (
        c.name.toLowerCase() === extractedName ||
        hasWordBoundaryMatch(c.name.toLowerCase(), extractedName) ||
        hasWordBoundaryMatch(extractedName, c.name.toLowerCase())
      )
    );
    if (nameMatch) {
      setSelectedClientId(nameMatch.id);
      setAutoMatchedClient(nameMatch.name);
      toast.success(`Matched to existing client: ${nameMatch.name}`);
      return;
    }

    // No match → create new client
    const newClient: any = {
      tenant_id: tenantId,
      name: parsed.client_name.trim(),
      status: "active",
      // Create the client under the programme the AI detected, not just the tab, so a
      // misfiled upload doesn't create an aged-care client for an NDIS participant.
      segment: effectiveSegmentOf(parsed, segment),
    };
    if (extractedNdis) newClient.ndis_number = extractedNdis;
    if (parsed.is_complex === true) newClient.is_complex = true;

    const { data: created, error } = await dbUntyped.from("clients")
      .insert(newClient)
      .select("id, name")
      .single();

    if (error) {
      toast.error("Could not auto-create client: " + error.message);
      return;
    }

    // Refresh client list and select the new one
    setClients((prev) => [...prev, { id: created.id, name: created.name }]);
    setSelectedClientId(created.id);
    setAutoMatchedClient(created.name);
    toast.success(`New client created: ${created.name}`);
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFile(file);

    // Upload to storage and extract via AI
    setUploading(true);
    try {
      const filePath = `${tenantId}/care-plans/${Date.now()}-${file.name}`;
      const { error: uploadError } = await supabase.storage
        .from("files")
        .upload(filePath, file);
      setUploadedDocumentPath(filePath);

      const documentText = await extractDocumentText(file);
      if (!documentText) {
        throw new Error("Could not read any text from the care plan. Try a text-based PDF/DOCX or use manual entry.");
      }

      // AI learning: feed recent reviewer corrections back into the prompt (in-context learning),
      // so the model stops repeating mistakes humans already fixed on this tenant's plans.
      const correctionHint = buildCorrectionHint(
        await getAiStats("care_plan_extraction"),
        "past reviewer corrections on this organisation's care plans",
      );

      // Now extract data using AI edge function
      setExtracting(true);
      const { data: extractResult, error: extractError } = await supabase.functions.invoke("ai-assistant", {
        body: {
          message: `Extract structured care plan details from this Australian care document. FIRST determine which programme it belongs to from its CONTENT — do NOT assume; the person may have uploaded it under the wrong programme. Return ONLY valid JSON with these keys: detected_segment, segment_signal, segment_confidence, client_name, ndis_number, hcp_level, plan_start_date, plan_end_date, total_budget, plan_manager, support_coordinator, goals, support_categories, notes, confidence, low_confidence_fields, is_complex, complexity_reason.

"detected_segment" is "ndis" or "aged_care" — WHICH PROGRAMME THIS DOCUMENT IS FOR, judged only from the content:
  • NDIS signals → "ndis": the words NDIS / National Disability Insurance Scheme / NDIA; a participant number of 9 digits starting 43; "plan managed / self managed / agency managed"; "support coordination"; "reasonable and necessary"; NDIS support-item numbers like 01_011_0107_1_1; a disability plan for a person typically under 65.
  • Aged-care signals → "aged_care": Home Care Package / HCP Level 1-4; Support at Home; My Aged Care; ACAT / ACAS assessment; AN-ACC; CHSP; an aged-care recipient / My Aged Care ID; "package budget", "care management" / "package management"; a plan for an older person.
"segment_signal" is a short phrase quoting the exact evidence you used (e.g. "Home Care Package Level 3" or "NDIS number 43xxxxxxx"). "segment_confidence" is 0-1.
Populate "ndis_number" ONLY if a real NDIS number appears (9 digits starting 43), else null. Populate "hcp_level" (1-4) ONLY for an aged-care package, else null. Provide BOTH keys regardless of programme.

support_categories must be an array of objects with category, support_item_number, support_item_name, unit_price, allocated_hours, allocated_amount. Use YYYY-MM-DD for dates. Use null, 0, or [] when values are missing. Only use values that actually appear in the document — never invent an NDIS number, price, date, or amount. "confidence" is a number 0-1 for your OVERALL confidence that the extracted values faithfully match the document. "low_confidence_fields" is an array naming any keys you were unsure about or had to guess. "is_complex" is a boolean: true ONLY when the plan clearly indicates a complex or restrictive-practice participant — e.g. an authorised restrictive practice, a positive behaviour support plan, high-intensity daily personal activities, complex/24-hour or clinical care needs, or explicit high-risk behaviours of concern. "complexity_reason" is a short phrase quoting the signal you used (empty when is_complex is false). Be conservative: if complexity is not clearly evidenced, set is_complex=false. Be conservative overall: if a value is not clearly stated, leave it empty and lower the confidence.${correctionHint}`,
          // The user-selected programme is a HINT only — the AI must verify it against the content
          // and correct it in detected_segment if the document says otherwise.
          context: `Document filename: ${file.name}\nUser-selected programme (verify against the content; correct it if wrong): ${segment}\n\nExtracted care plan text:\n${documentText}`,
        },
      });
      if (extractError || !extractResult?.reply) {
        // supabase-js reports every non-2xx as "Edge Function returned a non-2xx status code";
        // the function's real reason (rejected provider key, rate limit, credits) is in the body.
        // Surfacing it is the difference between "AI is broken" and "fix the key / go manual".
        let reason = "";
        try {
          const ctx = (extractError as { context?: Response } | null)?.context;
          const body = ctx ? await ctx.clone().json() : extractResult;
          reason = String(body?.error ?? "");
        } catch { /* no body */ }
        throw new Error(reason || "AI extraction returned no data. Use manual entry, or try again shortly.");
      }

      const parsed = parseExtractedData(extractResult.reply);
      if (!parsed) {
        throw new Error("AI extraction returned an invalid format. Please review manually.");
      }

      setExtractedData(parsed);
      setForm(f => ({
        ...f,
        ndis_number: parsed.ndis_number || "",
        hcp_level: String(parsed.hcp_level || 1),
        plan_start_date: parsed.plan_start_date || "",
        plan_end_date: parsed.plan_end_date || "",
        plan_manager: parsed.plan_manager || "",
        support_coordinator: parsed.support_coordinator || "",
        total_budget: String(parsed.total_budget || 0),
        notes: parsed.notes || parsed.goals?.join("\n") || "",
      }));

      // Segment auto-correction: if the AI is confident the document is for the OTHER programme,
      // tell the reviewer loudly. The plan will be filed under the detected programme at save
      // (see effectiveSegment in savePlan), so an NDIS plan uploaded in Aged Care lands under NDIS.
      if (segmentMismatch(parsed, segment)) {
        toast.warning(
          `This looks like ${parsed.detected_segment === "ndis" ? "an NDIS" : "an Aged Care"} plan, not ${segment === "ndis" ? "NDIS" : "Aged Care"}.`,
          { description: `${parsed.segment_signal ? `Signal: ${parsed.segment_signal}. ` : ""}It will be filed under ${parsed.detected_segment === "ndis" ? "NDIS" : "Aged Care"} — change the programme if that's wrong.` },
        );
      } else {
        toast.success("Care plan data extracted successfully!");
      }

      const currentClients = await loadClients();
      await autoMatchOrCreateClient(parsed, currentClients);
    } catch (err: any) {
      toast.error("Upload failed: " + err.message);
    } finally {
      setUploading(false);
      setExtracting(false);
    }
  };

  const savePlan = useMutation({
    mutationFn: async () => {
      if (!selectedClientId) throw new Error("Please select a client");
      if (!tenantId) throw new Error("No tenant");

      // review_status: AI-extracted plans land in 'pending_review' so an
      // admin reviews the extraction before downstream automations
      // (NDIS claims, family-portal visibility, billing) treat the plan
      // as live. Manual-entry plans skip the queue and go straight to
      // active — the human IS the reviewer in that path.
      const isAiExtracted = Boolean(extractedData) && mode === "upload";

      // AI auto-approval: once the extraction flow is "trained" (>=20 verdicts, >=90% accepted)
      // AND this extraction is high-confidence, skip the review queue and activate directly —
      // "reads, learns, then automates". Otherwise it still lands in pending_review for a human.
      const autoApprove = isAiExtracted
        && shouldAutoApprove(await getAiStats("care_plan_extraction"), extractedData?.confidence);
      const goesLive = !isAiExtracted || autoApprove;

      // File the plan under the programme the AI detected from the document content when it
      // confidently disagrees with the chosen tab — so an NDIS plan uploaded in Aged Care (or vice
      // versa) is corrected here rather than mis-claimed later. Everything below (plan_type,
      // segment, which id field, NDIS-only service bookings, funding init) uses this.
      const effectiveSegment = effectiveSegmentOf(extractedData, segment);

      const payload: any = {
        client_id: selectedClientId,
        plan_type: effectiveSegment,
        segment: effectiveSegment,
        plan_start_date: form.plan_start_date,
        plan_end_date: form.plan_end_date,
        plan_manager: form.plan_manager || null,
        support_coordinator: form.support_coordinator || null,
        status: "active",
        review_status: goesLive ? "active" : "pending_review",
        total_budget: parseFloat(form.total_budget) || 0,
        notes: form.notes || null,
        tenant_id: tenantId,
        created_by: user?.id,
        ai_extracted_data: extractedData || null,
        extraction_confidence: isAiExtracted && typeof extractedData?.confidence === "number"
          ? extractedData.confidence : null,
        uploaded_document_path: uploadedDocumentPath,
      };

      if (effectiveSegment === "ndis") {
        payload.ndis_number = form.ndis_number || null;
      } else {
        payload.hcp_level = parseInt(form.hcp_level) || 1;
      }

      const { data: plan, error } = await dbUntyped.from("care_plans")
        .insert(payload)
        .select()
        .single();
      let shiftCount = 0;
      let assignedShiftCount = 0;

      // Persist extracted goals + support line items (P2-16). Previously these
      // only landed in client_shifts + the ai_extracted_data JSON blob, leaving
      // care_plan_goals / care_plan_supports empty — GoalsTracker had nothing to
      // show and approve_pending_care_plan's goal/support review branches were
      // dead. Best-effort: never fail the upload over this.
      try {
        // review_status must match the PLAN's. These columns default to 'active', so an
        // un-reviewed plan's children used to be created live and approve_pending_care_plan's
        // "UPDATE ... WHERE review_status='pending_review'" matched nothing — the review gate
        // was cosmetic for every child record.
        const childReviewStatus = goesLive ? "active" : "pending_review";
        if (plan?.id && extractedData?.goals?.length) {
          await dbUntyped.from("care_plan_goals").insert(
            extractedData.goals.map((g) => ({
              tenant_id: tenantId,
              care_plan_id: plan.id,
              goal_text: g,
              category: "general",
              status: "active",
              review_status: childReviewStatus,
            }))
          );
        }
        if (plan?.id && extractedData?.support_categories?.length) {
          await dbUntyped.from("care_plan_supports").insert(
            extractedData.support_categories.map((cat) => ({
              tenant_id: tenantId,
              care_plan_id: plan.id,
              support_category: cat.category || cat.support_item_name || "support",
              item_code: cat.support_item_number || null,
              description: cat.support_item_name || null,
              allocated_amount: cat.allocated_amount || 0,
              allocated_hours: cat.allocated_hours ?? null,
              unit_price: cat.unit_price ?? null,
              review_status: childReviewStatus,
            }))
          );
        }
      } catch (e) {
        console.warn("Persisting care plan goals/supports failed (non-fatal):", e);
      }

      // AI learns from the plan: when it detects a complex / restrictive-practice participant,
      // flag the client so umbrella remittances apply the +2% QA levy. Never auto-clears — a
      // reviewer can turn it off in Client Management if the model over-flagged. Best-effort.
      try {
        if (extractedData?.is_complex === true && selectedClientId) {
          await dbUntyped.from("clients").update({ is_complex: true })
            .eq("id", selectedClientId).eq("tenant_id", tenantId);
        }
      } catch (e) {
        console.warn("Setting client complexity failed (non-fatal):", e);
      }

      // Record the auto-approval as a learning outcome (keeps the accuracy metric honest and
      // lets us audit what the AI activated without a human in the loop). Best-effort.
      if (autoApprove && plan?.id) {
        await recordAiFeedback("care_plan_extraction", "auto_approved", {
          confidence: extractedData?.confidence ?? null, refId: plan.id,
        });
      }

      // Stage E: create per-category funding buckets from the extracted supports, so the
      // allocation engine can gate rostering on available budget (commit-at-roster) and
      // invoicing can debit it. Best-effort — never fail the upload over this.
      try {
        if (plan?.id && user?.id) {
          await initFundingBucketsFromSupports(
            tenantId,
            user.id,
            plan.id,
            selectedClientId,
            effectiveSegment,
            (extractedData?.support_categories as unknown as Array<Record<string, unknown>>) || [],
            parseFloat(form.total_budget) || 0,
          );
        }
      } catch (e) {
        console.warn("Funding bucket initialization failed (non-fatal):", e);
      }

      const { data: assignedWorkers = [] } = await dbUntyped.from("client_assignments")
        .select("employee_id, employees(user_id, full_name)")
        .eq("tenant_id", tenantId)
        .eq("client_id", selectedClientId)
        .eq("is_active", true)
        .order("created_at", { ascending: true });

      const workerRotation = (assignedWorkers || []).filter((worker: any) => worker.employee_id);
      const workerLookup = new Map<string, { userId: string | null; fullName: string }>(
        workerRotation.map((worker: any) => [
          worker.employee_id,
          {
            userId: worker.employees?.user_id || null,
            fullName: worker.employees?.full_name || "Assigned worker",
          },
        ])
      );

      // Auto-generate shifts from support categories
      if (extractedData?.support_categories?.length) {
        const shifts = extractedData.support_categories.map((cat, index) => {
          const assignedWorker = workerRotation.length ? workerRotation[index % workerRotation.length] : null;
          const durationHours = Math.max(1, Math.min(Math.ceil((cat.allocated_hours || 1) / 52), 8));
          const endHour = 9 + durationHours;

          return {
            tenant_id: tenantId,
            client_id: selectedClientId,
            care_plan_id: plan.id,
            segment: effectiveSegment,
            title: cat.support_item_name || cat.category,
            shift_date: form.plan_start_date,
            start_time: "09:00",
            end_time: `${String(endHour).padStart(2, "0")}:00`,
            // An un-reviewed plan produces DRAFT shifts only — never rostered, never assigned.
            // Previously they went in as 'scheduled' with a worker attached and the worker was
            // notified, all before any human looked at the extraction. The roster-gap suggester
            // surfaces drafts, so nothing is lost while the plan waits for review.
            status: goesLive && assignedWorker ? "scheduled" : "draft",
            employee_id: goesLive ? (assignedWorker?.employee_id || null) : null,
            is_recurring: true,
            recurrence_pattern: "weekly",
            ndis_support_item_number: cat.support_item_number || null,
            // Deterministic umbrella fee tier from the plan's support item (17/20/15) —
            // F7 remittance reads this directly instead of re-classifying at bill time.
            service_type: classifyFeeTier(cat.support_item_number, cat.support_item_name || cat.category),
            unit_price: cat.unit_price || 0,
            notes: `Auto-generated from care plan. ${cat.support_item_number ? `Item: ${cat.support_item_number}. ` : ""}${cat.allocated_hours}h allocated, $${cat.allocated_amount} budget.`,
          };
        });

        const { data: insertedShifts } = await dbUntyped.from("client_shifts")
          .insert(shifts)
          .select("id, employee_id, title, shift_date, status");
        
        shiftCount = insertedShifts?.length || shifts.length;
        assignedShiftCount = (insertedShifts || shifts).filter((shift: any) => !!shift.employee_id).length;

        // Wire the allocation engine: shifts with no worker from the client's
        // rotation (e.g. a brand-new client with no client_assignments) are
        // auto-assigned to the best-ranked available worker and flipped to
        // "scheduled". Previously the engine was never called, so these stayed
        // draft/unassigned forever — the flagship AI path's first broken link.
        // Only for a live plan — auto-assigning workers to an un-reviewed extraction rosters
        // real people against figures nobody has checked.
        if (goesLive && insertedShifts?.length && user?.id) {
          for (const s of insertedShifts as any[]) {
            if (s.employee_id) continue;
            try {
              const res = await autoAssignShift(tenantId, s.id, user.id);
              if (res.assigned) assignedShiftCount++;
            } catch (e) {
              console.warn("Auto-assign failed for shift", s.id, e);
            }
          }
        }

        // Notify assigned workers for each shift that has an employee
        if (goesLive && insertedShifts?.length) {
          const workerNotifications = insertedShifts
            .filter((s: any) => s.employee_id)
            .map((s: any) => {
              const worker = workerLookup.get(s.employee_id);
              if (!worker?.userId) return null;

              return {
              tenant_id: tenantId,
              user_id: worker.userId,
              title: "New Shift Assigned",
              message: `You have been assigned a new shift: ${s.title || "Care shift"} on ${s.shift_date || form.plan_start_date}`,
              type: "info",
              link: "/client-management",
              };
            })
            .filter(Boolean);

          if (workerNotifications.length > 0) {
            await insertMutation("notifications", workerNotifications);
          }
        }

        // Auto-create NDIS service bookings for each support category. Live plans only: a
        // service booking is a commitment against the participant's plan, so it must not exist
        // before a human has confirmed the extraction. approve_pending_care_plan creates them.
        if (goesLive && effectiveSegment === "ndis") {
          const serviceBookings = extractedData.support_categories
            .filter(cat => cat.support_item_number)
            .map((cat) => ({
              tenant_id: tenantId,
              client_id: selectedClientId,
              care_plan_id: plan.id,
              support_item_number: cat.support_item_number,
              start_date: form.plan_start_date,
              end_date: form.plan_end_date,
              allocated_hours: cat.allocated_hours,
              allocated_amount: cat.allocated_amount,
              status: "active",
            }));

          if (serviceBookings.length > 0) {
            await insertMutation("ndis_service_bookings", serviceBookings);
          }
        }
      }

      // Trigger workflows.
      //
      // For AI-extracted plans we DEFER care_plan_created until admin
      // approves via the review queue (approve_pending_care_plan RPC
      // emits that event itself). Firing it now would cascade the
      // buyer-agent to suggest services from an un-reviewed plan,
      // which defeats the whole "pending_review" gate.
      if (user?.id) {
        const clientName = clients.find(c => c.id === selectedClientId)?.name || autoMatchedClient || "";

        if (goesLive) {
          await triggerWorkflow("care_plan_created", tenantId, {
            id: plan.id,
            client_id: selectedClientId,
            client_name: clientName,
            total_budget: parseFloat(form.total_budget) || 0,
            segment: effectiveSegment,
            plan_start_date: form.plan_start_date,
            plan_end_date: form.plan_end_date,
            auto_approved: autoApprove,
          }, user.id);
        } else {
          await triggerWorkflow("care_plan_pending_review", tenantId, {
            id: plan.id,
            client_id: selectedClientId,
            client_name: clientName,
            segment: effectiveSegment,
            requires_admin_approval: true,
          }, user.id);
          // Route the sign-off through the generic approval engine (SLA + audit trail +
          // unified inbox). No-ops if the tenant hasn't configured a care_plan workflow;
          // the review queue remains the detailed review + activation surface.
          try {
            await startApproval("care_plan", plan.id, `Care plan: ${clientName || "participant"}${form.plan_start_date ? ` (${form.plan_start_date}–${form.plan_end_date})` : ""}`);
          } catch { /* non-fatal */ }
        }

        if (shiftCount > 0) {
          await triggerWorkflow("shift_roster_created", tenantId, {
            care_plan_id: plan.id,
            client_id: selectedClientId,
            client_name: clientName,
            shift_count: shiftCount,
          }, user.id);
        }
      }

      return { plan, shiftCount, assignedShiftCount, autoApprove };
    },
    onSuccess: ({ shiftCount, assignedShiftCount, autoApprove }) => {
      qc.invalidateQueries({ queryKey: ["care_plans"] });
      qc.invalidateQueries({ queryKey: ["client_shifts"] });
      qc.invalidateQueries({ queryKey: ["worker_shifts"] });
      qc.invalidateQueries({ queryKey: ["care_plans_pending_review"] });
      qc.invalidateQueries({ queryKey: ["ai_extraction_stats"] });
      const wasAiExtracted = Boolean(extractedData) && mode === "upload";
      const needsReview = wasAiExtracted && !autoApprove;
      const baseMsg = autoApprove
        ? "Care plan auto-approved — the AI is trained on your plans and activated this directly."
        : needsReview
          ? "Care plan drafted from AI extraction — awaiting admin approval."
          : shiftCount > 0
            ? `Care plan created with ${shiftCount} generated shift${shiftCount === 1 ? "" : "s"}.`
            : "Care plan created.";
      const description = needsReview
        ? `Review the extracted details in Client Management → Review Queue. ${shiftCount} draft shift${shiftCount === 1 ? "" : "s"} and the plan's service bookings activate on approval — nothing is rostered or billable until then.`
        : shiftCount === 0
          ? "Add support categories or create shifts manually."
          : assignedShiftCount === shiftCount
            ? "All generated shifts were assigned and are ready for attendance."
            : "Some generated shifts still need a worker assignment.";
      toast.success(baseMsg, { description });
      setOpen(false);
      resetForm();
      onPlanCreated?.();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const resetForm = () => {
    setForm({ ndis_number: "", hcp_level: "1", plan_start_date: "", plan_end_date: "", plan_manager: "", support_coordinator: "", total_budget: "0", notes: "" });
    setExtractedData(null);
    setSelectedFile(null);
    setUploadedDocumentPath(null);
    setSelectedClientId("");
    setAutoMatchedClient(null);
    setMode("upload");
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) resetForm(); if (o) loadClients(); }}>
      <DialogTrigger asChild>
        <Button>
          <Plus className="h-4 w-4 mr-2" />
          New {segment === "ndis" ? "NDIS" : "Aged Care"} Plan
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="h-5 w-5" />
            Create {segment === "ndis" ? "NDIS" : "Home Care Package"} Care Plan
          </DialogTitle>
        </DialogHeader>

        {/* Mode Toggle */}
        <div className="flex gap-2 mb-4">
          <Button
            variant={mode === "upload" ? "default" : "outline"}
            size="sm"
            onClick={() => setMode("upload")}
          >
            <Upload className="h-4 w-4 mr-1" /> Upload & Extract
          </Button>
          <Button
            variant={mode === "manual" ? "default" : "outline"}
            size="sm"
            onClick={() => setMode("manual")}
          >
            <FileText className="h-4 w-4 mr-1" /> Manual Entry
          </Button>
        </div>

        {/* Upload Section */}
        {mode === "upload" && (
          <Card className="border-dashed">
            <CardContent className="pt-6">
              <div className="text-center space-y-3">
                {uploading || extracting ? (
                  <div className="flex flex-col items-center gap-2 py-4">
                    <Loader2 className="h-8 w-8 animate-spin text-primary" />
                    <p className="text-sm text-muted-foreground">
                      {extracting ? "AI extracting care plan details..." : "Uploading document..."}
                    </p>
                  </div>
                ) : selectedFile ? (
                  <div className="flex items-center gap-2 justify-center">
                    <FileText className="h-5 w-5 text-primary" />
                    <span className="text-sm font-medium">{selectedFile.name}</span>
                    {extractedData && (
                      <Badge variant="default" className="gap-1">
                        <Sparkles className="h-3 w-3" /> Data Extracted
                      </Badge>
                    )}
                  </div>
                ) : (
                  <>
                    <Upload className="h-10 w-10 text-muted-foreground mx-auto" />
                    <p className="text-sm text-muted-foreground">
                      Upload a care plan document (PDF, DOCX) to auto-extract details
                    </p>
                  </>
                )}
                <Input
                  type="file"
                    accept=".pdf,.docx"
                  onChange={handleFileSelect}
                  className="max-w-xs mx-auto"
                  disabled={uploading || extracting}
                />
              </div>
            </CardContent>
          </Card>
        )}

        {/* Auto-matched client indicator */}
        {autoMatchedClient && (
          <div className="flex items-center gap-2 p-2 rounded-md bg-muted">
            <Sparkles className="h-4 w-4 text-primary" />
            <span className="text-sm">Auto-matched client: <strong>{autoMatchedClient}</strong></span>
          </div>
        )}

        {/* Form Fields */}
        <div className="grid gap-3 mt-2">
          <div>
            <Label>Client *</Label>
            <Select value={selectedClientId} onValueChange={(v) => { setSelectedClientId(v); setAutoMatchedClient(null); }}>
              <SelectTrigger><SelectValue placeholder="Select client" /></SelectTrigger>
              <SelectContent>
                {clients.map((c: any) => (
                  <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {segment === "ndis" ? (
            <div>
              <Label>NDIS Number</Label>
              <Input value={form.ndis_number} onChange={e => setForm(f => ({ ...f, ndis_number: e.target.value }))} placeholder="NDIS participant number" />
            </div>
          ) : (
            <div>
              <Label>HCP Level *</Label>
              <Select value={form.hcp_level} onValueChange={v => setForm(f => ({ ...f, hcp_level: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">Level 1 — Basic Care ($9,179.75/yr)</SelectItem>
                  <SelectItem value="2">Level 2 — Low Level ($16,147.75/yr)</SelectItem>
                  <SelectItem value="3">Level 3 — Intermediate ($35,138.75/yr)</SelectItem>
                  <SelectItem value="4">Level 4 — High Level ($53,268.00/yr)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Start Date *</Label>
              <Input type="date" value={form.plan_start_date} onChange={e => setForm(f => ({ ...f, plan_start_date: e.target.value }))} />
            </div>
            <div>
              <Label>End Date *</Label>
              <Input type="date" value={form.plan_end_date} onChange={e => setForm(f => ({ ...f, plan_end_date: e.target.value }))} />
            </div>
          </div>

          <Input placeholder="Plan Manager" value={form.plan_manager} onChange={e => setForm(f => ({ ...f, plan_manager: e.target.value }))} />
          <Input placeholder="Support Coordinator" value={form.support_coordinator} onChange={e => setForm(f => ({ ...f, support_coordinator: e.target.value }))} />
          <Input placeholder="Total Budget ($)" type="number" value={form.total_budget} onChange={e => setForm(f => ({ ...f, total_budget: e.target.value }))} />

          <Textarea
            placeholder="Notes / Goals"
            value={form.notes}
            onChange={e => setForm(f => ({ ...f, notes: e.target.value }))}
            rows={3}
          />

          {/* Segment auto-correction notice — the document looks like the OTHER programme, so it
              will be filed there. Persistent (not just the toast) so the reviewer can't miss it. */}
          {segmentMismatch(extractedData, segment) && (
            <div className="rounded-md border border-warning/15 bg-warning/15 p-3 text-sm">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="h-4 w-4 text-warning-emphasis" />
                Programme corrected: filing under {extractedData?.detected_segment === "ndis" ? "NDIS" : "Aged Care"}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                You uploaded this under {segment === "ndis" ? "NDIS" : "Aged Care"}, but the document reads as
                {" "}{extractedData?.detected_segment === "ndis" ? "an NDIS" : "an Aged Care"} plan
                {extractedData?.segment_signal ? ` (${extractedData.segment_signal})` : ""}. It will be saved under
                {" "}{extractedData?.detected_segment === "ndis" ? "NDIS" : "Aged Care"} and claimed accordingly. If that's
                wrong, upload it from the correct tab.
              </p>
            </div>
          )}

          {/* F6: AI extraction confidence — relay how much to trust the extracted values */}
          {extractedData?.confidence !== undefined && (
            <div className={`rounded-md border p-3 text-sm ${extractedData.confidence >= 0.75 ? "border-success/30 bg-success/5" : "border-warning/15 bg-warning/15"}`}>
              <div className="flex items-center gap-2 font-medium">
                <Sparkles className="h-4 w-4 text-primary" />
                AI extraction confidence: {Math.round(extractedData.confidence * 100)}%
              </div>
              {extractedData.confidence < 0.75 && (
                <p className="mt-1 text-xs text-muted-foreground">Lower confidence — review each field against the source document before saving.</p>
              )}
              {extractedData.low_confidence_fields && extractedData.low_confidence_fields.length > 0 && (
                <p className="mt-1 text-xs text-muted-foreground">Double-check: {extractedData.low_confidence_fields.join(", ")}</p>
              )}
            </div>
          )}

          {/* AI-detected complexity → drives the +2% QA levy; flagged on the client on save */}
          {extractedData?.is_complex && (
            <div className="rounded-md border border-warning/15 bg-warning/15 p-3 text-sm">
              <div className="flex items-center gap-2 font-medium">
                <Sparkles className="h-4 w-4 text-primary" />
                Complex / restrictive-practice participant detected
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                The client will be flagged complex on save (adds a 2% QA levy to umbrella fees).
                {extractedData.complexity_reason ? ` Signal: ${extractedData.complexity_reason}.` : ""} You can change this in Client Management.
              </p>
            </div>
          )}

          {/* Extracted Support Categories Preview */}
          {extractedData?.support_categories && extractedData.support_categories.length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-1">
                  <Sparkles className="h-4 w-4 text-primary" />
                  Extracted Support Categories (will generate shifts)
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-1">
                {extractedData.support_categories.map((cat, i) => (
                  <div key={i} className="flex justify-between text-sm py-1 border-b last:border-0">
                    <div>
                      <span>{cat.category}</span>
                      {cat.support_item_number && (
                        <span className="ml-2 text-xs font-mono text-muted-foreground">{cat.support_item_number}</span>
                      )}
                    </div>
                    <span className="text-muted-foreground">
                      {cat.unit_price ? `$${cat.unit_price}/h · ` : ""}{cat.allocated_hours}h / ${cat.allocated_amount}
                    </span>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <Button
            onClick={() => savePlan.mutate()}
            disabled={!selectedClientId || !form.plan_start_date || !form.plan_end_date || savePlan.isPending}
            className="w-full"
          >
            {savePlan.isPending ? "Creating plan & generating shifts..." : "Create Plan & Generate Roster"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
