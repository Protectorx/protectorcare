import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { escalateFailure } from "@/lib/escalation-engine";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { insertMutation, updateMutation, migrateMutation } from "@/lib/migrate-mutation";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import {
  Shield, AlertTriangle, CheckCircle2, Camera, FileText, Lock, WifiOff,
  Sparkles, Loader2, MapPin, Pen, ClipboardList, LogOut, Eye, type LucideIcon,
} from "lucide-react";
import { logAuditAction } from "@/lib/audit-log";
import { recordKmReimbursement, getKmRateForDate } from "@/lib/km-reimbursement";
import { enqueueWrite, hasShiftPendingCompletion, queuedWriteSynced, resolveServerId } from "@/lib/offline/sync-queue";
import { completionBillingToast } from "@/lib/billing-week";
import { completeShiftOnServer, queueShiftCompletion, type ShiftCompletionResult } from "@/lib/shift-completion";
import { createAgedCareServiceRecord } from "@/lib/automations/agedcare-service-record";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { emitEvent } from "@/lib/event-bus";
import { cacheFileLocally } from "@/lib/offline/file-cache";
import { offlineDb } from "@/lib/offline/db";
import { processSyncQueue } from "@/lib/offline/sync-engine";
import { SyncStatusBadge } from "@/components/OfflineIndicator";
import { dbUntyped } from "@/integrations/supabase/db";
import { formatDate, formatDateTime } from "@/lib/display-format";
import { todayIso } from "@/lib/rn-coverage-week";
import { isNoteTooVague } from "@/lib/shift-note-validation";
import { segmentOf, shiftBillingCode, terminologyFor } from "@/lib/segment-config";

// Static fallback templates for offline mode
const NOTE_TEMPLATES: Record<string, string> = {
  care: "Support provided as per care plan. Client engaged well with activities. No incidents to report.",
  handover: "All tasks completed as scheduled. Client is settled and comfortable.",
  medication: "Medication administered as prescribed. No adverse reactions observed.",
  behaviour: "Client behaviour within normal range. Positive engagement throughout session.",
  general: "Shift completed as planned. All support goals addressed.",
};

/** Minimum characters a progress note must carry, on top of the vagueness rules. */
const MIN_NOTE_LENGTH = 50;

/**
 * A note is acceptable when it clears the length floor AND isn't vague. Vagueness lives in
 * src/lib/shift-note-validation.ts — the old inline regex was unanchored and rejected any
 * note containing "good"/"fine"/"none" inside an ordinary sentence.
 */
const noteIsValid = (content: string) =>
  content.trim().length >= MIN_NOTE_LENGTH && !isNoteTooVague(content).vague;

/**
 * Best-effort human reason out of a supabase.functions.invoke error. FunctionsHttpError
 * carries the real failure in `context` (the Response body), not in `message`.
 */
async function describeFunctionError(error: unknown, fallback: string): Promise<string> {
  const err = error as { message?: string; context?: { text?: () => Promise<string> } } | null;
  let detail = err?.message || fallback;
  const ctx = err?.context;
  if (ctx && typeof ctx.text === "function") {
    try {
      const body = await ctx.text();
      if (body) {
        try {
          const parsed = JSON.parse(body);
          detail = parsed?.error || parsed?.message || body;
        } catch {
          detail = body;
        }
      }
    } catch { /* keep the message we already have */ }
  }
  return String(detail).slice(0, 300);
}

const SERVICE_TYPES = [
  { value: "social_support", label: "Individual Social Support" },
  { value: "house_cleaning", label: "General House Cleaning" },
  { value: "meal_preparation", label: "Meal Preparation" },
  { value: "accompanied_activities", label: "Accompanied Activities" },
  { value: "personal_care", label: "Personal Care" },
  { value: "community_access", label: "Community Access" },
] as const;

const CLEANING_TASKS = [
  "Vacuuming", "Mopping", "Kitchen cleaning", "Bathroom cleaning",
  "Laundry", "Dusting", "Rubbish removal", "Bed making",
];

/** The shift being completed, as the wizard reads it: its row (or the offline cache's copy) with the worker's and the
 *  participant's names. */
type WizardShift = {
  id: string; client_id: string; employee_id: string | null; shift_date: string;
  start_time: string | null; end_time: string | null; checklist_id?: string | null;
  unit_price?: number | null; segment?: string | null; pre_shift_completed_at?: string | null;
  mileage_km?: number | null; completed_at?: string | null;
  employees: { full_name: string | null } | null;
  clients: { name: string | null; segment?: string | null } | null;
};

/** A compliance checklist item (compliance_checklist_items, or the offline cache's copy). */
type WizardChecklistItem = {
  id: string; label: string; item_type: string; description?: string | null; is_mandatory?: boolean | null;
  requires_photo?: boolean | null; condition_trigger?: string | null; options?: unknown;
};

const CONDITION_OPTIONS = ["Good", "Fair", "Poor"] as const;
const ENGAGEMENT_OPTIONS = ["Highly engaged", "Moderately engaged", "Minimally engaged", "Refused"] as const;

/* ─── Signature Pad Component ─── */
/**
 * Controlled by `value` (a PNG data URL held by the parent). The pad unmounts whenever the
 * worker steps away from Sign-Off, so a purely local canvas looked blank on return even
 * though the parent still held a valid signature — workers re-signed, or assumed the
 * signature was lost. The saved image is redrawn on mount and the "Signed" badge is read
 * from `value`, not from local canvas state.
 */
function SignaturePad({ value, onSave }: { value?: string; onSave: (data: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [drawing, setDrawing] = useState(false);
  const [hasContent, setHasContent] = useState(!!value);
  // The data URL this pad last emitted — so the value echoing back doesn't trigger a
  // clear-and-redraw flicker mid-signature.
  const lastEmitted = useRef<string | null>(value ?? null);

  const getCtx = () => canvasRef.current?.getContext("2d");

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    if (value === lastEmitted.current) return;
    lastEmitted.current = value ?? null;
    if (!value) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      setHasContent(false);
      return;
    }
    const img = new Image();
    img.onload = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      setHasContent(true);
    };
    img.src = value;
  }, [value]);

  const getPos = (e: React.MouseEvent | React.TouchEvent) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const touch = "touches" in e ? e.touches[0] : e;
    return { x: touch.clientX - rect.left, y: touch.clientY - rect.top };
  };

  const startDraw = (e: React.MouseEvent | React.TouchEvent) => {
    e.preventDefault();
    const ctx = getCtx();
    if (!ctx) return;
    setDrawing(true);
    const pos = getPos(e);
    ctx.beginPath();
    ctx.moveTo(pos.x, pos.y);
  };

  const draw = (e: React.MouseEvent | React.TouchEvent) => {
    e.preventDefault();
    if (!drawing) return;
    const ctx = getCtx();
    if (!ctx) return;
    const pos = getPos(e);
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.strokeStyle = "hsl(var(--foreground))";
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
    setHasContent(true);
  };

  const endDraw = () => {
    setDrawing(false);
    if (hasContent && canvasRef.current) {
      const data = canvasRef.current.toDataURL("image/png");
      lastEmitted.current = data;
      onSave(data);
    }
  };

  const clear = () => {
    const ctx = getCtx();
    if (!ctx || !canvasRef.current) return;
    ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
    setHasContent(false);
    lastEmitted.current = "";
    onSave("");
  };

  return (
    <div className="space-y-2">
      <div className="border rounded-md bg-background relative">
        <canvas
          ref={canvasRef}
          width={500}
          height={150}
          className="w-full h-[150px] cursor-crosshair touch-none"
          onMouseDown={startDraw}
          onMouseMove={draw}
          onMouseUp={endDraw}
          onMouseLeave={endDraw}
          onTouchStart={startDraw}
          onTouchMove={draw}
          onTouchEnd={endDraw}
        />
        {!hasContent && !value && (
          <p className="absolute inset-0 flex items-center justify-center text-muted-foreground text-sm pointer-events-none">
            Sign here
          </p>
        )}
      </div>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" onClick={clear} type="button">Clear</Button>
        {!!value && <Badge variant="default" className="text-[10px]">✓ Signed</Badge>}
      </div>
    </div>
  );
}

/* ─── Service Delivery Forms ─── */
/** What a service form records for one service (service_delivery_data[<service>]); every field is optional. */
type ServiceFields = {
  activity?: string; engagement?: string; outcome?: string; description?: string;
  tasks?: string[]; hygiene_outcome?: string; client_involvement?: string;
  meal?: string; dietary_followed?: boolean; participation?: string; food_safety?: boolean;
  destination?: string; transport?: string; safety_maintained?: boolean; response?: string;
};

function ServiceForm({ serviceType, data, onChange }: {
  serviceType: string;
  data: ServiceFields;
  onChange: (d: ServiceFields) => void;
}) {
  const update = <K extends keyof ServiceFields>(key: K, val: ServiceFields[K]) => onChange({ ...data, [key]: val });

  if (serviceType === "social_support") {
    return (
      <div className="space-y-3">
        <div>
          <Label className="text-xs">Activity Description *</Label>
          <Textarea placeholder="Describe the activity provided…" value={data.activity || ""} onChange={e => update("activity", e.target.value)} rows={2} />
        </div>
        <div>
          <Label className="text-xs">Client Engagement Level *</Label>
          <Select value={data.engagement || ""} onValueChange={v => update("engagement", v)}>
            <SelectTrigger><SelectValue placeholder="Select…" /></SelectTrigger>
            <SelectContent>
              {ENGAGEMENT_OPTIONS.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs">Outcome Notes *</Label>
          <Textarea placeholder="Mood, interaction, participation…" value={data.outcome || ""} onChange={e => update("outcome", e.target.value)} rows={2} />
        </div>
      </div>
    );
  }

  if (serviceType === "house_cleaning") {
    return (
      <div className="space-y-3">
        <div>
          <Label className="text-xs">Tasks Completed *</Label>
          <div className="grid grid-cols-2 gap-2 mt-1">
            {CLEANING_TASKS.map(task => (
              <label key={task} className="flex items-center gap-2 text-xs">
                <Checkbox
                  checked={(data.tasks || []).includes(task)}
                  onCheckedChange={v => {
                    const tasks = data.tasks || [];
                    update("tasks", v ? [...tasks, task] : tasks.filter((t: string) => t !== task));
                  }}
                />
                {task}
              </label>
            ))}
          </div>
        </div>
        <div>
          <Label className="text-xs">Safety/Hygiene Outcome *</Label>
          <Textarea placeholder="Describe outcome…" value={data.hygiene_outcome || ""} onChange={e => update("hygiene_outcome", e.target.value)} rows={2} />
        </div>
        <div>
          <Label className="text-xs">Client Involvement</Label>
          <Textarea placeholder="How was the client involved?" value={data.client_involvement || ""} onChange={e => update("client_involvement", e.target.value)} rows={1} />
        </div>
      </div>
    );
  }

  if (serviceType === "meal_preparation") {
    return (
      <div className="space-y-3">
        <div>
          <Label className="text-xs">Meal Prepared *</Label>
          <Input placeholder="Describe the meal…" value={data.meal || ""} onChange={e => update("meal", e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-xs">
          <Checkbox checked={data.dietary_followed || false} onCheckedChange={v => update("dietary_followed", !!v)} />
          Dietary requirements followed
        </label>
        <div>
          <Label className="text-xs">Client Participation</Label>
          <Textarea placeholder="How did the client participate?" value={data.participation || ""} onChange={e => update("participation", e.target.value)} rows={1} />
        </div>
        <label className="flex items-center gap-2 text-xs">
          <Checkbox checked={data.food_safety || false} onCheckedChange={v => update("food_safety", !!v)} />
          Food safety maintained
        </label>
      </div>
    );
  }

  if (serviceType === "accompanied_activities") {
    return (
      <div className="space-y-3">
        <div>
          <Label className="text-xs">Destination / Activity *</Label>
          <Input placeholder="Where did you go?" value={data.destination || ""} onChange={e => update("destination", e.target.value)} />
        </div>
        <div>
          <Label className="text-xs">Transport Method *</Label>
          <Input placeholder="e.g. Car, bus, walking" value={data.transport || ""} onChange={e => update("transport", e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-xs">
          <Checkbox checked={data.safety_maintained || false} onCheckedChange={v => update("safety_maintained", !!v)} />
          Safety maintained throughout
        </label>
        <div>
          <Label className="text-xs">Client Response / Engagement *</Label>
          <Textarea placeholder="How did the client respond?" value={data.response || ""} onChange={e => update("response", e.target.value)} rows={2} />
        </div>
      </div>
    );
  }

  // Generic form for personal_care, community_access
  return (
    <div className="space-y-3">
      <div>
        <Label className="text-xs">Description *</Label>
        <Textarea placeholder="Describe the support provided…" value={data.description || ""} onChange={e => update("description", e.target.value)} rows={3} />
      </div>
      <div>
        <Label className="text-xs">Client Engagement Level</Label>
        <Select value={data.engagement || ""} onValueChange={v => update("engagement", v)}>
          <SelectTrigger><SelectValue placeholder="Select…" /></SelectTrigger>
          <SelectContent>
            {ENGAGEMENT_OPTIONS.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div>
        <Label className="text-xs">Outcome</Label>
        <Textarea placeholder="Outcome notes…" value={data.outcome || ""} onChange={e => update("outcome", e.target.value)} rows={2} />
      </div>
    </div>
  );
}

interface ShiftCompletionWizardProps {
  shiftId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type Step = "arrival" | "services" | "notes" | "checklist" | "incident" | "exit" | "signoff";

export default function ShiftCompletionWizard({ shiftId, open, onOpenChange }: ShiftCompletionWizardProps) {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>("arrival");
  const isOnline = navigator.onLine;

  // ─── Arrival state ───
  const [clientConditionStart, setClientConditionStart] = useState("");
  const [clientConditionStartNotes, setClientConditionStartNotes] = useState("");
  const [immediateRisks, setImmediateRisks] = useState(false);
  const [immediateRisksNotes, setImmediateRisksNotes] = useState("");

  // ─── Service Delivery state ───
  const [selectedServices, setSelectedServices] = useState<string[]>([]);
  const [serviceData, setServiceData] = useState<Record<string, ServiceFields>>({});

  // ─── Notes state ───
  const [shiftNotes, setShiftNotes] = useState<{ type: string; content: string; is_ai_generated: boolean }[]>([
    { type: "care", content: "", is_ai_generated: false },
  ]);
  const [suggestingNote, setSuggestingNote] = useState(false);

  // ─── Checklist state ───
  const [responses, setResponses] = useState<Record<string, { completed: boolean; text: string; photo: string; option: string }>>({});

  // ─── Incident state ───
  const [hasIncident, setHasIncident] = useState(false);
  const [incidentDescription, setIncidentDescription] = useState("");
  const [incidentBehavioural, setIncidentBehavioural] = useState(false);
  const [incidentBehaviouralDesc, setIncidentBehaviouralDesc] = useState("");
  const [incidentMedication, setIncidentMedication] = useState(false);
  const [incidentMedicationDesc, setIncidentMedicationDesc] = useState("");
  const [incidentEnvironmental, setIncidentEnvironmental] = useState(false);
  const [incidentEnvironmentalDesc, setIncidentEnvironmentalDesc] = useState("");
  const [shiftVariation, setShiftVariation] = useState("");
  const [overallNotes, setOverallNotes] = useState("");

  // ─── Exit state ───
  const [clientConditionEnd, setClientConditionEnd] = useState("");
  const [clientConditionEndNotes, setClientConditionEndNotes] = useState("");
  const [handoverNotes, setHandoverNotes] = useState("");

  // ─── Sign-off state ───
  const [workerSignature, setWorkerSignature] = useState("");
  const [guardianAcknowledged, setGuardianAcknowledged] = useState(false);

  const [isPendingCompletion, setIsPendingCompletion] = useState(false);

  useEffect(() => {
    if (shiftId && open) {
      hasShiftPendingCompletion(shiftId).then(setIsPendingCompletion);
    }
  }, [shiftId, open]);

  // Fetch shift details
  const { data: shift } = useQuery({
    queryKey: ["shift_detail", shiftId],
    queryFn: async (): Promise<WizardShift | null> => {
      if (!navigator.onLine) {
        const cached = await offlineDb.shifts.get(shiftId);
        if (cached) return { ...cached, employees: { full_name: cached.employee_name }, clients: { name: cached.client_name } };
        throw new Error("Offline — no cached data");
      }
      const { data, error } = await supabase
        .from("client_shifts")
        .select("*, employees(full_name), clients(name)")
        .eq("id", shiftId)
        .maybeSingle();
      if (error) throw error;
      return data as WizardShift | null;
    },
    enabled: !!shiftId && open,
    retry: navigator.onLine ? 2 : 0,
  });

  // Fetch attendance for this shift.
  //
  // Matching on shift_id ALONE made every shift look un-attended: the Attendance tab's
  // check-in writes employee_id + client_id + check_in but never shift_id, so only the
  // in-wizard check-in path ever produced a linkable row. Arrival then blocked ("no
  // check-in record found") and Exit blocked ("must check out") for a worker who had
  // genuinely done both. Fall back to the same employee+client+date match the completion
  // path already uses (see the actualWorkedHours lookup below), preferring an explicit
  // shift_id link when one exists.
  const { data: attendance } = useQuery({
    queryKey: ["shift_attendance", shiftId, shift?.employee_id, shift?.client_id, shift?.shift_date],
    queryFn: async () => {
      const { data: byShift, error: byShiftError } = await supabase
        .from("client_attendance")
        .select("*")
        .eq("shift_id", shiftId)
        .order("check_in", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (byShiftError) throw byShiftError;
      if (byShift) return byShift;

      if (!shift?.employee_id || !shift?.client_id || !shift?.shift_date) return null;
      const shiftDay = shift.shift_date;
      const { data: byMatch, error: byMatchError } = await supabase
        .from("client_attendance")
        .select("*")
        .eq("employee_id", shift.employee_id)
        .eq("client_id", shift.client_id)
        .gte("check_in", shiftDay + "T00:00:00")
        .lte("check_in", shiftDay + "T23:59:59")
        .order("check_in", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (byMatchError) throw byMatchError;
      return byMatch;
    },
    enabled: !!shiftId && !!shift && open && navigator.onLine,
  });

  // Fetch compliance checklist
  const { data: checklistItems = [] } = useQuery({
    queryKey: ["checklist_items", shift?.checklist_id, tenantId],
    queryFn: async (): Promise<WizardChecklistItem[]> => {
      if (!navigator.onLine) {
        let checklistId = shift?.checklist_id;
        if (!checklistId) {
          const defaultChecklist = await offlineDb.checklists.where("is_default").equals(1).first();
          checklistId = defaultChecklist?.id;
        }
        if (!checklistId) return [];
        return offlineDb.checklistItems.where("checklist_id").equals(checklistId).sortBy("sort_order");
      }
      let checklistId = shift?.checklist_id;
      if (!checklistId) {
        // maybeSingle, not single: with no default checklist configured, .single() throws
        // PGRST116 and the discarded error made "no checklist" indistinguishable from a
        // failed lookup — both surfaced as an empty list treated as 100% complete.
        const { data: defaultChecklist, error: defaultError } = await supabase
          .from("compliance_checklists")
          .select("id")
          .eq("tenant_id", tenantId!)
          .eq("is_default", true)
          .eq("is_active", true)
          .limit(1)
          .maybeSingle();
        if (defaultError) throw defaultError;
        checklistId = defaultChecklist?.id;
      }
      if (!checklistId) return [];
      const { data, error } = await supabase
        .from("compliance_checklist_items")
        .select("*")
        .eq("checklist_id", checklistId)
        .order("sort_order");
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId && !!shift && open,
    retry: navigator.onLine ? 2 : 0,
  });

  const activeItems = useMemo(() => {
    return checklistItems.filter((item) => {
      if (item.condition_trigger === "incident" && !hasIncident) return false;
      return true;
    });
  }, [checklistItems, hasIncident]);

  const mandatoryItems = activeItems.filter((i) => i.is_mandatory);

  /** Is a checklist actually configured for this shift/tenant? */
  const checklistConfigured = activeItems.length > 0;

  /**
   * Percentage of MANDATORY items completed, or null when there are none to complete.
   * Never 100 — reporting "100% complete" for a checklist that does not exist put a green
   * ✓ against "Compliance Checklist" on an audit-facing sign-off summary and wrote a
   * fabricated checklist_completion: 100 into the audit log.
   */
  const completionPct = useMemo<number | null>(() => {
    if (mandatoryItems.length === 0) return null;
    const completed = mandatoryItems.filter((item) => {
      const r = responses[item.id];
      if (!r) return false;
      if (item.item_type === "checkbox") return r.completed;
      if (item.item_type === "text") return r.text.trim().length > 0;
      if (item.item_type === "photo") return r.photo.length > 0;
      if (item.item_type === "select") return r.option.length > 0;
      return r.completed;
    }).length;
    return Math.round((completed / mandatoryItems.length) * 100);
  }, [mandatoryItems, responses]);

  // ─── Consecutive shift check for handover enforcement ───
  const { data: hasFollowingShift } = useQuery({
    queryKey: ["following_shift", shiftId, shift?.client_id, shift?.shift_date],
    queryFn: async () => {
      if (!shift?.client_id || !shift?.shift_date) return false;
      const shiftDate = shift.shift_date;
      const nextDay = new Date(new Date(shiftDate).getTime() + 86400000).toISOString().split("T")[0];
      const { data, error } = await supabase
        .from("client_shifts")
        .select("id")
        .eq("client_id", shift.client_id)
        .neq("id", shiftId)
        .in("shift_date", [shiftDate, nextDay])
        .in("status", ["scheduled", "confirmed", "in_progress"])
        .limit(1);
      if (error) throw error;
      return (data && data.length > 0) || false;
    },
    enabled: !!shift?.client_id && !!shift?.shift_date && open && navigator.onLine,
  });

  // ─── Service data validation ───
  const serviceDataValid = useMemo(() => {
    return selectedServices.every(svc => {
      const d = serviceData[svc] || {};
      switch (svc) {
        case "social_support":
          return !!(d.activity?.trim()) && !!(d.engagement) && !!(d.outcome?.trim());
        case "house_cleaning":
          return (d.tasks || []).length > 0 && !!(d.hygiene_outcome?.trim());
        case "meal_preparation":
          return !!(d.meal?.trim());
        case "accompanied_activities":
          return !!(d.destination?.trim()) && !!(d.transport?.trim()) && !!(d.response?.trim());
        default:
          return !!(d.description?.trim());
      }
    });
  }, [selectedServices, serviceData]);

  // ─── Validation (partial — variationValid deferred until after durationVariance) ───
  const arrivalValid = !!attendance && !!clientConditionStart && (!immediateRisks || immediateRisksNotes.trim().length >= 10);
  const servicesValid = selectedServices.length > 0 && serviceDataValid;
  const notesValid = shiftNotes.some(n => noteIsValid(n.content));
  // An unconfigured checklist cannot be "incomplete" — it just isn't a gate (existing
  // policy). completionPct === null means there is nothing mandatory to satisfy.
  const checklistValid = completionPct === null || completionPct === 100;

  const incidentSubValid = (
    (!incidentBehavioural || incidentBehaviouralDesc.trim().length >= 20) &&
    (!incidentMedication || incidentMedicationDesc.trim().length >= 20) &&
    (!incidentEnvironmental || incidentEnvironmentalDesc.trim().length >= 20)
  );
  const anyIncidentTicked = incidentBehavioural || incidentMedication || incidentEnvironmental || hasIncident;
  // incidentDescription is the "Other incident" free-text box and is only rendered under
  // that tick. Requiring it for ANY ticked category dead-ended the step: a worker who
  // ticked only "Behavioural" and wrote a full description was blocked by a field the UI
  // never showed them. Each category now satisfies its OWN description check.
  const incidentValid = incidentSubValid && (!hasIncident || incidentDescription.trim().length >= 20);

  const handoverRequired = !!hasFollowingShift;
  const exitValid = !!clientConditionEnd && !!attendance?.check_out && (!handoverRequired || handoverNotes.trim().length >= 20);
  const signoffValid = !!workerSignature;

  const updateResponse = (itemId: string, field: "completed" | "text" | "photo" | "option", value: string | boolean) => {
    setResponses(prev => ({
      ...prev,
      [itemId]: { ...prev[itemId] || { completed: false, text: "", photo: "", option: "" }, [field]: value },
    }));
  };

  // ─── AI Note Suggest ───
  const addNote = () => setShiftNotes(prev => [...prev, { type: "general", content: "", is_ai_generated: false }]);
  const updateNote = (idx: number, field: string, val: string) =>
    setShiftNotes(prev => prev.map((n, i) => i === idx ? { ...n, [field]: val, ...(field === "content" ? { is_ai_generated: false } : {}) } : n));

  const suggestNote = async (idx: number) => {
    const note = shiftNotes[idx];
    if (!navigator.onLine) {
      const template = NOTE_TEMPLATES[note.type] || NOTE_TEMPLATES.general;
      const filled = template.replace("Support provided", `Support provided for ${shift?.clients?.name || "client"}`);
      updateNote(idx, "content", filled);
      toast.info("Offline — used template note");
      return;
    }
    setSuggestingNote(true);
    try {
      const context = [
        `Client: ${shift?.clients?.name || "Unknown"}`,
        `Service type: ${note.type}`,
        `Services provided: ${selectedServices.join(", ")}`,
        `Shift date: ${shift?.shift_date}`,
        `Duration: ${shift?.start_time} to ${shift?.end_time}`,
        `Client condition: ${clientConditionStart}`,
        shiftBillingCode(shift ?? {})
          ? `${terminologyFor(segmentOf(shift ?? null)).billingItemTitle}: ${shiftBillingCode(shift ?? {})}`
          : "",
      ].filter(Boolean).join(". ");

      const { data, error } = await supabase.functions.invoke("ai-assistant", {
        body: {
          message: `Generate a professional, objective NDIS-compliant shift note for: ${context}. Use factual language, no opinions. Use ONLY the facts supplied above — do not invent activities, events, observations or outcomes. Write as long as the supplied facts warrant, typically 3–6 sentences; never pad. Link to care plan goals where relevant.`,
          mode: "care_notes",
        },
      });
      // A failed invoke used to fall through to a canned template AND a success toast, so a
      // broken/unbilled AI key silently produced a generic note the worker signed as their
      // own clinical record. Surface the real failure instead.
      if (error) throw new Error(await describeFunctionError(error, "AI note generation failed"));
      let noteText = "";
      if (data instanceof Blob) {
        const text = await data.text();
        try { const parsed = JSON.parse(text); noteText = parsed?.reply || parsed?.choices?.[0]?.message?.content || text; } catch { noteText = text; }
      } else if (data instanceof ReadableStream) {
        const reader = data.getReader();
        const decoder = new TextDecoder();
        let fullText = "";
        let done = false;
        while (!done) {
          const { value, done: d } = await reader.read();
          done = d;
          if (value) {
            const chunk = decoder.decode(value, { stream: true });
            for (const line of chunk.split("\n")) {
              if (!line.startsWith("data: ") || line.trim() === "") continue;
              const json = line.slice(6).trim();
              if (json === "[DONE]") continue;
              try { const p = JSON.parse(json); const c = p.choices?.[0]?.delta?.content; if (c) fullText += c; } catch {}
            }
          }
        }
        noteText = fullText;
      } else if (typeof data === "object" && data !== null) {
        noteText = data.reply || data.choices?.[0]?.message?.content || "";
      } else if (typeof data === "string") {
        noteText = data;
      }

      if (!noteText.trim()) {
        throw new Error("The assistant returned an empty note — write the note manually.");
      }
      setShiftNotes(prev => prev.map((n, i) => i === idx ? { ...n, content: noteText.trim(), is_ai_generated: true } : n));
      toast.success("Note suggestion generated — check it against what actually happened");
    } catch (e) {
      console.error("AI note suggest failed:", e);
      toast.error(e instanceof Error ? e.message : "AI note generation failed");
    } finally {
      setSuggestingNote(false);
    }
  };

  // ─── Duration variance ───
  const durationVariance = useMemo(() => {
    if (!shift || !attendance?.worked_hours) return null;
    const startParts = (shift.start_time || "09:00").split(":").map(Number);
    const endParts = (shift.end_time || "17:00").split(":").map(Number);
    const scheduled = (endParts[0] + (endParts[1] || 0) / 60) - (startParts[0] + (startParts[1] || 0) / 60);
    const actual = attendance.worked_hours;
    return Math.round((actual - scheduled) * 60);
  }, [shift, attendance]);

  // ─── Duration variance enforcement ───
  const variationRequired = durationVariance !== null && Math.abs(durationVariance) > 15;
  const variationValid = !variationRequired || shiftVariation.trim().length >= 20;

  // ─── Future-dated shift ───
  // A shift dated after today has not happened yet: completing it books hours, pay and an
  // invoice for work that cannot have been delivered. Tenant-local, never the UTC date.
  const shiftIsFutureDated = !!shift?.shift_date && String(shift.shift_date).slice(0, 10) > todayIso();

  // The server refuses a completion while an attendance is open (complete_shift: attendance_open); say so before the
  // form is sent.
  const clockedOut = !attendance || !!attendance.check_out;
  const canComplete = arrivalValid && servicesValid && notesValid && checklistValid && incidentValid && exitValid && signoffValid && variationValid && !shiftIsFutureDated && !isPendingCompletion && clockedOut;

  // Each reason is tagged with the step that can FIX it, so the step itself can say why its
  // Next button refused — the full list used to appear only on Sign-Off, six steps away
  // from the field at fault.
  const blockReasons = useMemo<{ step: Step; text: string }[]>(() => {
    const reasons: { step: Step; text: string }[] = [];
    if (isPendingCompletion) reasons.push({ step: "signoff", text: "Shift completion already queued — awaiting sync" });
    if (shiftIsFutureDated) reasons.push({ step: "signoff", text: "Shift is dated in the future" });
    if (!attendance) reasons.push({ step: "arrival", text: "Arrival: no check-in record found — check in before completing" });
    if (attendance && !attendance.check_out) reasons.push({ step: "signoff", text: "You are still clocked in: clock out before completing the shift" });
    // Only blame the fields that are actually missing. This used to fire "client condition
    // & risk assessment required" whenever attendance was null, even with both fields filled.
    if (!clientConditionStart) reasons.push({ step: "arrival", text: "Arrival: client condition at arrival required" });
    if (immediateRisks && immediateRisksNotes.trim().length < 10) reasons.push({ step: "arrival", text: "Arrival: describe the immediate risks identified (min 10 chars)" });
    if (!servicesValid && selectedServices.length === 0) reasons.push({ step: "services", text: "At least one service type must be documented" });
    if (!servicesValid && selectedServices.length > 0) reasons.push({ step: "services", text: "Service delivery: all mandatory fields must be filled" });
    if (!notesValid) reasons.push({ step: "notes", text: `Progress notes must be at least ${MIN_NOTE_LENGTH} characters and describe what actually happened` });
    if (!checklistValid) reasons.push({ step: "checklist", text: "Mandatory checklist items incomplete" });
    if (!incidentValid) reasons.push({ step: "incident", text: "Incident descriptions required (min 20 chars each)" });
    if (!variationValid) reasons.push({ step: "incident", text: "Duration variance >15 min — shift variation explanation required (min 20 chars)" });
    if (!attendance?.check_out) reasons.push({ step: "exit", text: "Exit: worker must check out before completing shift" });
    if (!clientConditionEnd) reasons.push({ step: "exit", text: "Exit: client condition at end required" });
    if (handoverRequired && handoverNotes.trim().length < 20) reasons.push({ step: "exit", text: "Exit: handover notes required (min 20 chars) — consecutive shift detected" });
    if (!signoffValid) reasons.push({ step: "signoff", text: "Digital signature required" });
    return reasons;
  }, [servicesValid, notesValid, checklistValid, incidentValid, signoffValid, variationValid, isPendingCompletion, shiftIsFutureDated, attendance, handoverRequired, handoverNotes, clientConditionStart, clientConditionEnd, immediateRisks, immediateRisksNotes, selectedServices]);

  const reasonsFor = useCallback(
    (s: Step) => blockReasons.filter(r => r.step === s),
    [blockReasons],
  );

  /**
   * Advance only when the current step validates; otherwise say exactly what's missing.
   * These buttons used to be `disabled`, which left the worker facing a dead control with
   * no explanation of what it wanted.
   */
  const goToStep = (from: Step, to: Step) => {
    const reasons = reasonsFor(from);
    if (reasons.length > 0) {
      toast.error(reasons[0].text, reasons.length > 1
        ? { description: reasons.slice(1).map(r => r.text).join(" · ") }
        : undefined);
      return;
    }
    setStep(to);
  };

  /** Destructive list of everything blocking the given step, shown above its Next button. */
  const StepBlockers = ({ forStep }: { forStep: Step }) => {
    const reasons = reasonsFor(forStep);
    if (reasons.length === 0) return null;
    return (
      <ul className="text-xs text-destructive space-y-0.5" role="alert">
        {reasons.map((r, i) => <li key={i}>• {r.text}</li>)}
      </ul>
    );
  };

  // ─── Complete Shift ───
  const completeShift = useMutation({
    mutationFn: async () => {
      if (!canComplete) throw new Error("Cannot complete: compliance requirements not met");

      const now = new Date().toISOString();
      const recordTempId = crypto.randomUUID();

      let checklistId = shift?.checklist_id;
      if (!checklistId && navigator.onLine) {
        const { data } = await supabase.from("compliance_checklists").select("id").eq("tenant_id", tenantId!).eq("is_default", true).eq("is_active", true).limit(1).maybeSingle();
        checklistId = data?.id;
      } else if (!checklistId) {
        const cached = await offlineDb.checklists.where("is_default").equals(1).first();
        checklistId = cached?.id;
      }

      // 1. Compliance record with all new fields
      await enqueueWrite({
        table: "shift_compliance_records",
        action: "insert",
        payload: {
          id: recordTempId,
          tenant_id: tenantId!,
          shift_id: shiftId,
          checklist_id: checklistId,
          employee_id: shift.employee_id,
          client_id: shift.client_id,
          status: "completed",
          started_at: now,
          completed_at: now,
          has_incident: anyIncidentTicked,
          // The "Other incident" box only — a behavioural-only incident has its detail in
          // incident_behavioural_desc, not here.
          incident_description: hasIncident ? incidentDescription : null,
          overall_notes: overallNotes || null,
          client_condition_start: clientConditionStart,
          client_condition_start_notes: clientConditionStartNotes || null,
          client_condition_end: clientConditionEnd,
          client_condition_end_notes: clientConditionEndNotes || null,
          service_types: selectedServices,
          service_delivery_data: serviceData,
          worker_signature: workerSignature,
          pre_shift_verified: !!shift.pre_shift_completed_at,
          duration_variance_minutes: durationVariance,
          handover_notes: handoverNotes || null,
          immediate_risks_identified: immediateRisks,
          immediate_risks_notes: immediateRisks ? immediateRisksNotes : null,
          incident_behavioural: incidentBehavioural,
          incident_behavioural_desc: incidentBehavioural ? incidentBehaviouralDesc : null,
          incident_medication: incidentMedication,
          incident_medication_desc: incidentMedication ? incidentMedicationDesc : null,
          incident_environmental: incidentEnvironmental,
          incident_environmental_desc: incidentEnvironmental ? incidentEnvironmentalDesc : null,
          shift_variation: shiftVariation || null,
          exit_tasks_summary: selectedServices.map(s => SERVICE_TYPES.find(st => st.value === s)?.label).join(", "),
          guardian_acknowledged: guardianAcknowledged,
          completed_by_user_id: user?.id || null,
          device_user_agent: navigator.userAgent,
        },
        tempId: recordTempId,
        userId: user?.id,
        tenantId: tenantId!,
        shiftId,
      });

      // 2. Checklist responses
      for (const item of activeItems) {
        const respTempId = crypto.randomUUID();
        await enqueueWrite({
          table: "shift_compliance_responses",
          action: "insert",
          payload: {
            compliance_record_id: recordTempId,
            checklist_item_id: item.id,
            tenant_id: tenantId!,
            is_completed: responses[item.id]?.completed || false,
            text_value: responses[item.id]?.text || null,
            photo_path: responses[item.id]?.photo || null,
            selected_option: responses[item.id]?.option || null,
            completed_at: now,
            completed_by: user?.id,
          },
          tempId: respTempId,
          dependsOn: recordTempId,
          userId: user?.id,
          tenantId: tenantId!,
          shiftId,
        });
      }

      // 3. Shift notes
      for (const note of shiftNotes.filter(n => n.content.trim())) {
        const noteTempId = crypto.randomUUID();
        await enqueueWrite({
          table: "shift_notes",
          action: "insert",
          payload: {
            tenant_id: tenantId!,
            shift_id: shiftId,
            compliance_record_id: recordTempId,
            employee_id: shift.employee_id,
            client_id: shift.client_id,
            note_type: note.type,
            content: note.content.trim(),
            is_mandatory: true,
            is_ai_generated: note.is_ai_generated || false,
          },
          tempId: noteTempId,
          dependsOn: recordTempId,
          userId: user?.id,
          tenantId: tenantId!,
          shiftId,
        });
      }

      // 4. Service entries
      for (const svc of selectedServices) {
        const svcTempId = crypto.randomUUID();
        await enqueueWrite({
          table: "shift_service_entries",
          action: "insert",
          payload: {
            id: svcTempId,
            tenant_id: tenantId!,
            shift_id: shiftId,
            compliance_record_id: recordTempId,
            service_type: svc,
            data: serviceData[svc] || {},
          },
          tempId: svcTempId,
          dependsOn: recordTempId,
          userId: user?.id,
          tenantId: tenantId!,
          shiftId,
        });
      }

      // 5. Complete the shift on the server (SEC9). complete_shift checks the visit is evidenced (a closed
      // attendance, or this completion form), records which, and bills it; a browser can no longer write a shift as
      // completed. Online it runs once the form above has synced; offline it is queued behind the form and runs when
      // the device reconnects.
      let completion: ShiftCompletionResult | null = null;
      if (navigator.onLine) {
        await processSyncQueue();
        if (await queuedWriteSynced(recordTempId)) {
          completion = await completeShiftOnServer(shiftId, (await resolveServerId(recordTempId)) ?? null);
        } else {
          // Another sync was already running, so the form has not gone through yet: queue the completion behind it
          // rather than complete without it (the server then finds the form, and sets the compliance status).
          await queueShiftCompletion({ shiftId, recordTempId, userId: user?.id, tenantId: tenantId! });
          toast.info("Your completion form is still sending. The shift will be completed as soon as it has gone through.");
        }
      } else {
        await queueShiftCompletion({ shiftId, recordTempId, userId: user?.id, tenantId: tenantId! });
      }

      // Fetch actual attendance hours
      let actualWorkedHours: number | null = null;
      let clockTimesHeld = false;
      if (navigator.onLine && shift) {
        let att: { worked_hours: number | null; check_in: string | null; check_out: string | null; clock_times_held?: boolean | null } | null = null;
        const { data: byShift } = await dbUntyped.from("client_attendance").select("worked_hours, check_in, check_out, clock_times_held").eq("shift_id", shiftId).not("check_out", "is", null).order("check_in", { ascending: false }).limit(1).maybeSingle();
        if (byShift) { att = byShift; } else {
          const shiftDay = shift.shift_date;
          const { data: byMatch } = await dbUntyped.from("client_attendance").select("worked_hours, check_in, check_out, clock_times_held").eq("employee_id", shift.employee_id).eq("client_id", shift.client_id).gte("check_in", shiftDay + "T00:00:00").lte("check_in", shiftDay + "T23:59:59").not("check_out", "is", null).order("check_in", { ascending: false }).limit(1).maybeSingle();
          att = byMatch;
        }
        // SEC7A2: a record held because its clock times differ from the device's has no hours until a manager decides them.
        clockTimesHeld = att?.clock_times_held === true;
        if (clockTimesHeld) { actualWorkedHours = null; }
        else if (att?.worked_hours && att.worked_hours > 0) { actualWorkedHours = att.worked_hours; }
        else if (att?.check_in && att?.check_out) {
          actualWorkedHours = Math.max(0.5, Math.round((new Date(att.check_out).getTime() - new Date(att.check_in).getTime()) / 3600000 * 100) / 100);
        }
      }

      // After the server completed and billed the shift: the aged care service record, the billing toast, the event
      if (navigator.onLine && completion && shift && tenantId && user?.id) {
        let workedHrs: number;
        if (actualWorkedHours && actualWorkedHours > 0) { workedHrs = actualWorkedHours; }
        else {
          const sp = (shift.start_time || "09:00").split(":").map(Number);
          const ep = (shift.end_time || "17:00").split(":").map(Number);
          workedHrs = Math.max(0.5, (ep[0] + (ep[1] || 0) / 60) - (sp[0] + (sp[1] || 0) / 60));
        }

        const shiftPayload = {
          id: shiftId, clientId: shift.client_id, clientName: shift.clients?.name || "Client",
          employeeId: shift.employee_id, workedHours: workedHrs, hourlyRate: Number(shift.unit_price) || 0, shiftDate: shift.shift_date,
        };

        const shiftSegment = shift.segment || shift.clients?.segment || "ndis";
        try {
          // Everyone — worker or manager — is billed by complete_shift, through the server chain
          // (bill_completed_shift): the shift becomes a line on its participant's weekly invoice.
          // (Not for a visit whose attendance is held for its clock times: its hours are not known until they are decided.)
          if (shiftSegment === "aged_care" && !clockTimesHeld) await createAgedCareServiceRecord(tenantId, user.id, shiftPayload);
          const bill = completion.bill ?? null;
          // A visit that wasn't billed is explained in From Shifts' words (refusalText), never as a raw reason code.
          const billToast = completionBillingToast(bill, shift.clients?.name);
          if (billToast?.tone === "warning") toast.warning(billToast.message, { description: billToast.description });
          else if (billToast) toast.success(billToast.message);
          // Announce completion on the event bus. This drives the previously
          // dormant shift→family in-app notification (shift_family_notify) and
          // lets the compliance/billing agents observe the shift. Invoicing stays
          // on the server call above (single source of truth) — this event carries
          // no billing effect, so there's no double-invoice risk.
          await emitEvent("shift_completed", {
            id: shiftId,
            shift_id: shiftId,
            client_id: shift.client_id,
            shift_date: shift.shift_date,
            employee_name: shift.employees?.full_name || "",
          }, "client_management");
          // Mark sync as success
          await updateMutation("client_shifts", shiftId, { sync_status: "success" });
        } catch (err) {
          console.error("Auto-invoice generation failed:", err);
          // DO NOT lose or rollback compliance record — escalate instead
          await escalateFailure(tenantId, shiftId, "invoice", err);
        }
      }

      return { actualWorkedHours };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client_shifts"] });
      qc.invalidateQueries({ queryKey: ["compliance"] });

      const now = new Date().toISOString();

      logAuditAction(tenantId, user?.id, "completed_shift", "client_shift", shiftId, null, {
        has_incident: anyIncidentTicked,
        // null when no mandatory checklist item exists — never a fabricated 100.
        checklist_completion: completionPct,
        checklist_configured: checklistConfigured,
        notes_count: shiftNotes.filter(n => n.content.trim()).length,
        services: selectedServices,
        signed: !!workerSignature,
        offline: !navigator.onLine,
      } as Record<string, unknown>);

      // SLA tracking
      if (navigator.onLine && shift) {
        const completedAt = shift.completed_at || now;
        const delayMs = Date.now() - new Date(completedAt).getTime();
        const delayMinutes = Math.round(delayMs / 60000);
        const slaBreach = delayMinutes > 120;

        migrateMutation("client_shifts", "update", {
          sla_notes_submitted_at: now,
          sla_breach: slaBreach,
        }, { id: shiftId }).then(() => {
          if (slaBreach) {
            insertMutation("notifications", {
              tenant_id: tenantId!,
              user_id: user!.id,
              title: "⚠️ SLA Breach",
              message: `Shift notes submitted ${delayMinutes} minutes after completion (limit: 120 min). Client: ${shift.clients?.name}`,
              type: "warning",
              link: "/client-management",
            }, { tenantId: tenantId!, userId: user!.id }).catch((e) => console.warn("SLA breach notification failed:", e));
            triggerWorkflow("sla_breach", tenantId!, { shift_id: shiftId, delay_minutes: delayMinutes, client_name: shift.clients?.name }, user!.id);
          }
        }).catch((e) => console.warn("SLA tracking update failed:", e));
      }

      // Worker pay (shift_pay) is calculated on the SERVER when the shift becomes 'completed'
      // (trg_client_shift_compute_pay → _compute_shift_pay, from the SCHADS award data in the
      // database). The browser no longer prices or writes pay. Here we only read back the outcome so
      // the person completing the shift knows when a manager has to review the pay.
      if (navigator.onLine && shift && tenantId) {
        const shiftDate = shift.shift_date || todayIso();
        dbUntyped.from("shift_pay").select("pay_status, review_reason").eq("shift_id", shiftId).maybeSingle()
          .then(({ data: sp, error: spErr }: { data: { pay_status: string; review_reason: string | null } | null; error: { message: string } | null }) => {
            if (spErr) {
              toast.error(`Couldn't confirm the pay calculation for this shift: ${spErr.message}`);
            } else if (!sp) {
              if (shift.employee_id) {
                toast.warning("Pay for this shift hasn't been calculated yet.", {
                  description: "A manager can calculate it from Payroll → Shift Pay.",
                });
              }
            } else if (sp.pay_status === "needs_review") {
              toast.warning("Pay for this shift needs a manager's review.", {
                description: `No award rate could be determined (${(sp.review_reason ?? "unknown").replace(/_/g, " ")}). Your manager has been notified — no rate was guessed.`,
                duration: 10000,
              });
            }
          });

        // Capture worker travel reimbursement (ATO cents/km) when the shift
        // recorded mileage. Idempotent per shift; folded into the next pay run's
        // NET pay by generateSchadsPayrollRun. Best-effort.
        const mileageKm = Number(shift.mileage_km) || 0;
        if (mileageKm > 0 && shift.employee_id) {
          recordKmReimbursement(
            tenantId!, user?.id || "", shiftId, shift.employee_id, shift.client_id,
            mileageKm, getKmRateForDate(shiftDate),
          ).then(() => {}).catch((e) => console.warn("KM reimbursement failed:", e));
        }

        updateMutation("client_shifts", shiftId, { is_locked: true, locked_at: now }).then(() => {}).catch((e) => console.warn("shift lock failed:", e));
      }

      // Invoice generation already handled in mutationFn — just do notifications here
      if (navigator.onLine && shift && tenantId && user?.id) {
        dbUntyped.from("family_portal_users").select("id, name").eq("client_id", shift.client_id).eq("is_active", true).then(({ data: familyUsers }: { data: { id: string; name: string | null }[] | null }) => {
          if (familyUsers?.length) {
            insertMutation("notifications", {
              tenant_id: tenantId, user_id: user.id, title: "Shift Completed",
              message: `${shift.employees?.full_name || "Worker"} completed shift for ${shift.clients?.name} on ${shift.shift_date}`,
              type: "info", link: "/client-management",
            }).catch(() => {});
          }
        }).catch((e: unknown) => console.error("Notification failed:", e));

        triggerWorkflow("shift_completed_notify", tenantId, {
          shift_id: shiftId, client_name: shift.clients?.name, worker_name: shift.employees?.full_name, shift_date: shift.shift_date,
        }, user.id);
      }

      if (navigator.onLine) toast.success("Shift completed with full compliance");
      else toast.info("Shift completion queued — will sync when connected", { icon: "📶" });
      onOpenChange(false);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const steps: { key: Step; label: string; icon: LucideIcon }[] = [
    { key: "arrival", label: "Arrival", icon: MapPin },
    { key: "services", label: "Services", icon: ClipboardList },
    { key: "notes", label: "Notes", icon: FileText },
    { key: "checklist", label: "Checklist", icon: Shield },
    { key: "incident", label: "Incidents", icon: AlertTriangle },
    { key: "exit", label: "Exit", icon: LogOut },
    { key: "signoff", label: "Sign-Off", icon: Pen },
  ];

  const stepIdx = steps.findIndex(s => s.key === step);

  const noteVagueWarning = (content: string) => {
    const trimmed = content.trim();
    if (trimmed.length === 0) return null;
    if (trimmed.length < MIN_NOTE_LENGTH) return `${trimmed.length}/${MIN_NOTE_LENGTH} minimum characters`;
    const vagueness = isNoteTooVague(trimmed);
    return vagueness.vague ? `⚠ ${vagueness.reason}` : null;
  };

  // Header line — join only the parts that actually resolved, so a still-loading shift
  // doesn't render " •  • " or a raw ISO date.
  const headerParts = [
    shift?.clients?.name,
    shift?.employees?.full_name,
    shift?.shift_date ? formatDate(shift.shift_date) : null,
  ].filter(Boolean) as string[];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-primary" />
            Complete Shift — Audit-Ready Compliance
          </DialogTitle>
          <DialogDescription>
            {headerParts.length > 0 ? headerParts.join(" • ") : "Loading shift…"}
          </DialogDescription>
        </DialogHeader>

        {!isOnline && (
          <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-warning/15 text-warning-emphasis border border-warning/15 text-xs font-medium">
            <WifiOff className="h-3.5 w-3.5" />
            Offline mode — completion will be queued and synced when connected
          </div>
        )}

        {isPendingCompletion && (
          <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-primary/10 text-primary border border-primary/30 text-xs font-medium">
            <SyncStatusBadge status="queued" />
            This shift has a completion queued for sync
          </div>
        )}

        {/* Step indicator */}
        <div className="flex flex-wrap items-center gap-1 mb-2">
          {steps.map((s, i) => (
            <button
              key={s.key}
              onClick={() => setStep(s.key)}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-medium transition-colors ${
                step === s.key ? "bg-primary text-primary-foreground" : i < stepIdx ? "bg-primary/20 text-primary" : "bg-muted text-muted-foreground"
              }`}
            >
              <s.icon className="h-3 w-3" />
              {s.label}
            </button>
          ))}
        </div>

        <Progress value={(stepIdx + 1) / steps.length * 100} className="mb-3" />

        {/* ════ Step 1: Arrival Verification ════ */}
        {step === "arrival" && (
          <div className="space-y-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2"><MapPin className="h-4 w-4 text-primary" /> Arrival Verification</CardTitle>
                <CardDescription>Verify check-in and document client's baseline condition.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {/* Check-in info */}
                {attendance ? (
                  <div className="flex items-center gap-3 p-3 rounded-md bg-primary/5 border">
                    <CheckCircle2 className="h-4 w-4 text-primary" />
                    <div className="text-sm">
                      <p className="font-medium">Checked in: {formatDateTime(attendance.check_in)}</p>
                      {attendance.check_in_lat && <p className="text-xs text-muted-foreground">📍 {attendance.check_in_lat.toFixed(4)}, {attendance.check_in_lng?.toFixed(4)}</p>}
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 p-3 rounded-md bg-warning/15 border border-warning/15 text-warning-emphasis text-sm">
                    <AlertTriangle className="h-4 w-4" /> No check-in record found for this shift.
                  </div>
                )}

                <div>
                  <Label className="text-sm font-medium">Client Condition at Arrival *</Label>
                  <Select value={clientConditionStart} onValueChange={setClientConditionStart}>
                    <SelectTrigger><SelectValue placeholder="Select condition…" /></SelectTrigger>
                    <SelectContent>
                      {CONDITION_OPTIONS.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label className="text-sm font-medium">Observation Notes</Label>
                  <Textarea placeholder="Describe baseline wellbeing observations…" value={clientConditionStartNotes} onChange={e => setClientConditionStartNotes(e.target.value)} rows={2} />
                </div>

                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox checked={immediateRisks} onCheckedChange={v => setImmediateRisks(!!v)} />
                    Immediate risks identified
                  </label>
                  {immediateRisks && (
                    <Textarea placeholder="Describe the risks identified and actions taken (min 10 chars)…" value={immediateRisksNotes} onChange={e => setImmediateRisksNotes(e.target.value)} rows={2} className={immediateRisksNotes.trim().length >= 10 ? "border-primary/50" : "border-destructive/50"} />
                  )}
                </div>
              </CardContent>
            </Card>
            <StepBlockers forStep="arrival" />
            <div className="flex justify-end">
              <Button onClick={() => goToStep("arrival", "services")}>Next: Services →</Button>
            </div>
          </div>
        )}

        {/* ════ Step 2: Service Delivery ════ */}
        {step === "services" && (
          <div className="space-y-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2"><ClipboardList className="h-4 w-4 text-primary" /> Service Delivery Documentation</CardTitle>
                <CardDescription>Select and document each service type provided during this shift.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <Label className="text-sm font-medium">Services Provided *</Label>
                  <div className="grid grid-cols-2 gap-2 mt-2">
                    {SERVICE_TYPES.map(svc => (
                      <label key={svc.value} className="flex items-center gap-2 text-sm p-2 rounded-md border hover:bg-accent/50 cursor-pointer">
                        <Checkbox
                          checked={selectedServices.includes(svc.value)}
                          onCheckedChange={v => {
                            setSelectedServices(prev => v ? [...prev, svc.value] : prev.filter(s => s !== svc.value));
                          }}
                        />
                        {svc.label}
                      </label>
                    ))}
                  </div>
                </div>

                {selectedServices.map(svc => (
                  <Card key={svc} className="border-primary/20">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-xs font-medium text-primary">
                        {SERVICE_TYPES.find(s => s.value === svc)?.label}
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <ServiceForm
                        serviceType={svc}
                        data={serviceData[svc] || {}}
                        onChange={d => setServiceData(prev => ({ ...prev, [svc]: d }))}
                      />
                    </CardContent>
                  </Card>
                ))}
              </CardContent>
            </Card>
            <StepBlockers forStep="services" />
            <div className="flex justify-between">
              <Button variant="outline" onClick={() => setStep("arrival")}>← Back</Button>
              <Button onClick={() => goToStep("services", "notes")}>Next: Notes →</Button>
            </div>
          </div>
        )}

        {/* ════ Step 3: Progress Notes ════ */}
        {step === "notes" && (
          <div className="space-y-4">
            <Card className="border-destructive/30">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Lock className="h-4 w-4 text-destructive" /> Mandatory Progress Notes
                </CardTitle>
                <CardDescription>
                  Professional, objective notes required. Minimum {MIN_NOTE_LENGTH} characters.
                  A note that is only a stock phrase ("all good", "nothing to report") will be rejected.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {shiftNotes.map((note, idx) => {
                  const warning = noteVagueWarning(note.content);
                  return (
                    <div key={idx} className="space-y-2">
                      <div className="flex items-center gap-2">
                        <Select value={note.type} onValueChange={v => updateNote(idx, "type", v)}>
                          <SelectTrigger className="w-[160px]">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="care">Care Note</SelectItem>
                            <SelectItem value="handover">Handover</SelectItem>
                            <SelectItem value="medication">Medication</SelectItem>
                            <SelectItem value="behaviour">Behaviour</SelectItem>
                            <SelectItem value="general">General</SelectItem>
                          </SelectContent>
                        </Select>
                        <Button variant="ghost" size="sm" onClick={() => suggestNote(idx)} disabled={suggestingNote} className="gap-1 text-xs">
                          {suggestingNote ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                          AI Suggest
                        </Button>
                        {noteIsValid(note.content) ? (
                          <Badge variant="default" className="text-[10px]">✓ Valid</Badge>
                        ) : (
                          <Badge variant="destructive" className="text-[10px]">Required</Badge>
                        )}
                      </div>
                      <Textarea
                        placeholder="Describe what happened during this shift in objective, professional language… (min 50 chars)"
                        value={note.content}
                        onChange={e => updateNote(idx, "content", e.target.value)}
                        rows={4}
                        className={noteIsValid(note.content) ? "border-primary/50" : "border-destructive/50"}
                      />
                      {warning && <p className="text-xs text-destructive">{warning}</p>}
                    </div>
                  );
                })}
                <Button variant="outline" size="sm" onClick={addNote}>+ Add Another Note</Button>
              </CardContent>
            </Card>
            <StepBlockers forStep="notes" />
            <div className="flex justify-between">
              <Button variant="outline" onClick={() => setStep("services")}>← Back</Button>
              <Button onClick={() => goToStep("notes", "checklist")}>Next: Checklist →</Button>
            </div>
          </div>
        )}

        {/* ════ Step 4: Compliance Checklist ════ */}
        {step === "checklist" && (
          <div className="space-y-4">
            {!checklistConfigured ? (
              <Card>
                <CardContent className="py-8 text-center text-muted-foreground">
                  <p className="font-medium">No checklist configured</p>
                  <p className="text-sm mt-1">
                    This tenant has no active compliance checklist, so there is nothing to complete
                    on this step. Contact your administrator to set one up.
                  </p>
                </CardContent>
              </Card>
            ) : (
              <Card className="border-destructive/30">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Shield className="h-4 w-4 text-destructive" /> Compliance Checklist
                    {completionPct !== null && <span>({completionPct}%)</span>}
                  </CardTitle>
                  <CardDescription>
                    {completionPct === null
                      ? "No mandatory items on this checklist — the items below are optional."
                      : "All mandatory items must be completed."}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {activeItems.map((item) => (
                    <div key={item.id} className="space-y-1.5 p-3 rounded-md border bg-card">
                      <div className="flex items-start gap-2">
                        {item.item_type === "checkbox" && (
                          <Checkbox
                            checked={responses[item.id]?.completed || false}
                            onCheckedChange={v => updateResponse(item.id, "completed", !!v)}
                            className="mt-0.5"
                          />
                        )}
                        <div className="flex-1">
                          <p className="text-sm font-medium">
                            {item.label}
                            {item.is_mandatory && <span className="text-destructive ml-1">*</span>}
                          </p>
                          {item.description && <p className="text-xs text-muted-foreground">{item.description}</p>}
                        </div>
                      </div>
                      {item.item_type === "text" && (
                        <Textarea placeholder="Enter details…" value={responses[item.id]?.text || ""} onChange={e => updateResponse(item.id, "text", e.target.value)} rows={2} className="text-sm" />
                      )}
                      {item.item_type === "select" && item.options && (
                        <Select value={responses[item.id]?.option || ""} onValueChange={v => updateResponse(item.id, "option", v)}>
                          <SelectTrigger className="text-sm"><SelectValue placeholder="Select…" /></SelectTrigger>
                          <SelectContent>
                            {(item.options as string[]).map((opt: string) => <SelectItem key={opt} value={opt}>{opt}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      )}
                      {item.requires_photo && (
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <Camera className="h-3.5 w-3.5" /> Photo required
                          <label className="cursor-pointer text-primary underline">
                            <span>Upload</span>
                            <input type="file" accept="image/*" className="hidden" onChange={async (e) => {
                              const file = e.target.files?.[0];
                              if (!file) return;
                              const path = `compliance/${tenantId}/${shiftId}/${Date.now()}-${file.name}`;
                              if (navigator.onLine) {
                                const { error } = await supabase.storage.from("files").upload(path, file);
                                if (error) { toast.error("Upload failed"); return; }
                              } else {
                                await cacheFileLocally({ tempId: crypto.randomUUID(), file, storagePath: path });
                                toast.info("Photo saved locally — will upload when connected");
                              }
                              updateResponse(item.id, "photo", path);
                            }} />
                          </label>
                          {responses[item.id]?.photo && <Badge variant="default" className="text-[10px]">✓ {isOnline ? "Uploaded" : "Cached"}</Badge>}
                        </div>
                      )}
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}
            <StepBlockers forStep="checklist" />
            <div className="flex justify-between">
              <Button variant="outline" onClick={() => setStep("notes")}>← Back</Button>
              <Button onClick={() => goToStep("checklist", "incident")}>Next: Incidents →</Button>
            </div>
          </div>
        )}

        {/* ════ Step 5: Categorised Incident Reporting ════ */}
        {step === "incident" && (
          <div className="space-y-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-warning-emphasis" /> Incidents & Variations
                </CardTitle>
                <CardDescription>Document any incidents, behavioural events, medication issues, or shift variations.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {/* Incident categories */}
                <div className="space-y-3">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox checked={incidentBehavioural} onCheckedChange={v => setIncidentBehavioural(!!v)} />
                    Behavioural event occurred
                  </label>
                  {incidentBehavioural && (
                    <Textarea placeholder="Describe behavioural event in detail (min 20 chars)…" value={incidentBehaviouralDesc} onChange={e => setIncidentBehaviouralDesc(e.target.value)} rows={2} className={incidentBehaviouralDesc.trim().length >= 20 ? "border-primary/50" : "border-destructive/50"} />
                  )}

                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox checked={incidentMedication} onCheckedChange={v => setIncidentMedication(!!v)} />
                    Medication issue / error
                  </label>
                  {incidentMedication && (
                    <Textarea placeholder="Describe medication issue (min 20 chars)…" value={incidentMedicationDesc} onChange={e => setIncidentMedicationDesc(e.target.value)} rows={2} className={incidentMedicationDesc.trim().length >= 20 ? "border-primary/50" : "border-destructive/50"} />
                  )}

                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox checked={incidentEnvironmental} onCheckedChange={v => setIncidentEnvironmental(!!v)} />
                    Environmental / safety risk
                  </label>
                  {incidentEnvironmental && (
                    <Textarea placeholder="Describe environmental risk (min 20 chars)…" value={incidentEnvironmentalDesc} onChange={e => setIncidentEnvironmentalDesc(e.target.value)} rows={2} className={incidentEnvironmentalDesc.trim().length >= 20 ? "border-primary/50" : "border-destructive/50"} />
                  )}

                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox checked={hasIncident} onCheckedChange={v => setHasIncident(!!v)} />
                    Other incident occurred
                  </label>
                  {hasIncident && (
                    <Textarea placeholder="Describe incident in detail (min 20 chars)…" value={incidentDescription} onChange={e => setIncidentDescription(e.target.value)} rows={3} className={incidentDescription.trim().length >= 20 ? "border-primary/50" : "border-destructive/50"} />
                  )}
                </div>

                {/* Shift variation */}
                <div>
                  <Label className="text-sm font-medium">Shift Variation (if applicable)</Label>
                  <Textarea placeholder="Late arrival, early finish, schedule changes…" value={shiftVariation} onChange={e => setShiftVariation(e.target.value)} rows={2} />
                  {durationVariance !== null && Math.abs(durationVariance) > 15 && (
                    <p className="text-xs text-warning-emphasis mt-1">
                      ⚠ Duration differs from scheduled by {Math.abs(durationVariance)} minutes — please explain variation above.
                    </p>
                  )}
                </div>

                {!incidentValid && (
                  <p className="text-xs text-destructive font-medium">
                    🚨 Shift cannot be completed without full incident documentation.
                  </p>
                )}

                <div className="pt-2">
                  <Label className="text-sm font-medium">Additional overall notes (optional)</Label>
                  <Textarea placeholder="Any other comments…" value={overallNotes} onChange={e => setOverallNotes(e.target.value)} rows={2} />
                </div>
              </CardContent>
            </Card>
            <StepBlockers forStep="incident" />
            <div className="flex justify-between">
              <Button variant="outline" onClick={() => setStep("checklist")}>← Back</Button>
              <Button onClick={() => goToStep("incident", "exit")}>Next: Exit →</Button>
            </div>
          </div>
        )}

        {/* ════ Step 6: Exit / End of Shift ════ */}
        {step === "exit" && (
          <div className="space-y-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2"><LogOut className="h-4 w-4 text-primary" /> Exit / End of Shift</CardTitle>
                <CardDescription>Document client condition at end of shift and handover information.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <Label className="text-sm font-medium">Client Condition at End *</Label>
                  <Select value={clientConditionEnd} onValueChange={setClientConditionEnd}>
                    <SelectTrigger><SelectValue placeholder="Select condition…" /></SelectTrigger>
                    <SelectContent>
                      {CONDITION_OPTIONS.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-sm font-medium">End Condition Notes</Label>
                  <Textarea placeholder="Observations at end of shift…" value={clientConditionEndNotes} onChange={e => setClientConditionEndNotes(e.target.value)} rows={2} />
                </div>

                {/* Tasks summary */}
                {selectedServices.length > 0 && (
                  <div>
                    <Label className="text-sm font-medium">Tasks Completed Summary</Label>
                    <div className="p-3 rounded-md bg-muted text-sm">
                      {selectedServices.map(s => SERVICE_TYPES.find(st => st.value === s)?.label).join(" • ")}
                    </div>
                  </div>
                )}

                <div>
                  <Label className="text-sm font-medium">Handover Notes</Label>
                  <Textarea placeholder="Information for the next worker or team…" value={handoverNotes} onChange={e => setHandoverNotes(e.target.value)} rows={2} />
                </div>

                {/* Check-out status */}
                {attendance?.check_out ? (
                  <div className="flex items-center gap-2 p-3 rounded-md bg-primary/5 border text-sm">
                    <CheckCircle2 className="h-4 w-4 text-primary" />
                    Checked out: {formatDateTime(attendance.check_out)}
                    {attendance.worked_hours && <span className="ml-auto font-medium">{attendance.worked_hours}h worked</span>}
                  </div>
                ) : (
                  <div className="flex items-center gap-2 p-3 rounded-md bg-warning/15 border border-warning/15 text-warning-emphasis text-sm">
                    <AlertTriangle className="h-4 w-4" /> No check-out recorded yet.
                  </div>
                )}

                {durationVariance !== null && Math.abs(durationVariance) > 15 && (
                  <div className="p-3 rounded-md bg-warning/15 border border-warning/15 text-sm text-warning-emphasis">
                    ⚠ Duration variance: {durationVariance > 0 ? "+" : ""}{durationVariance} minutes from scheduled
                  </div>
                )}
              </CardContent>
            </Card>
            <StepBlockers forStep="exit" />
            <div className="flex justify-between">
              <Button variant="outline" onClick={() => setStep("incident")}>← Back</Button>
              <Button onClick={() => goToStep("exit", "signoff")}>Next: Sign-Off →</Button>
            </div>
          </div>
        )}

        {/* ════ Step 7: Audit & Sign-Off ════ */}
        {step === "signoff" && (
          <div className="space-y-4">
            <Card className={canComplete ? "border-primary" : "border-destructive"}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  {canComplete ? <CheckCircle2 className="h-4 w-4 text-primary" /> : <Lock className="h-4 w-4 text-destructive" />}
                  Audit & Sign-Off
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {/* Compliance summary */}
                <div className="grid gap-2">
                  {[
                    { label: "Arrival Verification", state: arrivalValid ? "ok" : "bad" },
                    { label: "Service Delivery", state: servicesValid ? "ok" : "bad" },
                    { label: "Progress Notes", state: notesValid ? "ok" : "bad" },
                    // A checklist that doesn't exist was NOT completed — it reads as neutral
                    // "Not configured", never a green ✓ on an audit-facing summary.
                    { label: "Compliance Checklist", state: !checklistConfigured ? "n/a" : checklistValid ? "ok" : "bad" },
                    { label: "Incident Report", state: incidentValid ? "ok" : "bad" },
                    { label: "Exit Documentation", state: exitValid ? "ok" : "bad" },
                  ].map(item => (
                    <div key={item.label} className="flex items-center justify-between text-sm">
                      <span>{item.label}</span>
                      <Badge variant={item.state === "ok" ? "default" : item.state === "n/a" ? "secondary" : "destructive"}>
                        {item.state === "ok" ? "✓ Complete" : item.state === "n/a" ? "Not configured" : "✗ Incomplete"}
                      </Badge>
                    </div>
                  ))}
                </div>

                {/* Timestamps */}
                <div className="p-3 rounded-md bg-muted text-xs space-y-1">
                  <p><strong>Shift Date:</strong> {formatDate(shift?.shift_date)}</p>
                  {/* start_time/end_time are DB time values (HH:MM:SS), not timestamps —
                      formatTime would reject them, so trim the seconds for display. */}
                  <p><strong>Scheduled:</strong> {String(shift?.start_time ?? "").slice(0, 5) || "—"} – {String(shift?.end_time ?? "").slice(0, 5) || "—"}</p>
                  {attendance?.check_in && <p><strong>Check-in:</strong> {formatDateTime(attendance.check_in)}</p>}
                  {attendance?.check_out && <p><strong>Check-out:</strong> {formatDateTime(attendance.check_out)}</p>}
                  <p><strong>Submission:</strong> {formatDateTime(new Date())}</p>
                </div>

                {/* Digital signature */}
                <div>
                  <Label className="text-sm font-medium">Digital Signature *</Label>
                  <p className="text-xs text-muted-foreground mb-2">
                    I confirm that all information provided is accurate and complete.
                  </p>
                  <SignaturePad value={workerSignature} onSave={setWorkerSignature} />
                </div>

                {/* Optional: Guardian acknowledgment */}
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={guardianAcknowledged} onCheckedChange={v => setGuardianAcknowledged(!!v)} />
                  Client / Guardian acknowledgment received (optional)
                </label>

                {!canComplete && (
                  <div className="bg-destructive/10 border border-destructive/30 rounded-md p-3">
                    <p className="text-sm font-semibold text-destructive flex items-center gap-1">
                      <Lock className="h-4 w-4" /> SHIFT COMPLETION BLOCKED
                    </p>
                    <ul className="text-xs text-destructive/80 mt-1 space-y-0.5">
                      {blockReasons.map((r, i) => (
                        <li key={i}>
                          • {r.text}
                          {r.step !== "signoff" && (
                            <button
                              type="button"
                              onClick={() => setStep(r.step)}
                              className="ml-1 underline underline-offset-2"
                            >
                              fix on {steps.find(s => s.key === r.step)?.label}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {canComplete && (
                  <div className={`${isOnline ? "bg-primary/10 border-primary/30" : "bg-warning/15 border-warning/15"} border rounded-md p-3`}>
                    <p className={`text-sm font-semibold flex items-center gap-1 ${isOnline ? "text-primary" : "text-warning-emphasis"}`}>
                      {isOnline ? <><CheckCircle2 className="h-4 w-4" /> All compliance requirements met</> : <><WifiOff className="h-4 w-4" /> Ready to queue</>}
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      {isOnline ? "Submitting will lock this shift record. All data is timestamped and audited." : "Data will be timestamped now and synced when connected."}
                    </p>
                  </div>
                )}
              </CardContent>
            </Card>

            <div className="flex justify-between">
              <Button variant="outline" onClick={() => setStep("exit")}>← Back</Button>
              <Button
                onClick={() => completeShift.mutate()}
                disabled={!canComplete || completeShift.isPending}
                className={canComplete ? "bg-primary" : "bg-muted text-muted-foreground cursor-not-allowed"}
              >
                {completeShift.isPending ? "Submitting…" : canComplete ? isOnline ? "✓ Complete & Sign Off" : "📶 Queue Completion" : "⊘ Blocked"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
