// Worker-screening state machine surface. State derives from a RECORDED
// verification against the screening register — there is no manual
// override to "cleared" (the RPC demands the check number + expiry as
// evidence, and blocking states bite on every assignment path immediately).
//
// SEGMENT: the register differs by scheme. NDIS = the NDIS Worker Screening
// Database (NDISWSD). Aged care = a National Police Certificate, with an NDIS
// Worker Screening clearance accepted in its place. The table, the states and the
// RPC are unchanged; only the labels name the right register.
import { orgToday } from "@/lib/org-date";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { BadgeCheck } from "lucide-react";
import { toast } from "sonner";
import { format } from "date-fns";
import { segmentOf } from "@/lib/segment-config";
import PlatformClearancePanel from "@/components/PlatformClearancePanel";

const STATES = [
  { value: "cleared", label: "Cleared", tone: "secondary" },
  { value: "in_process_s14", label: "In process (s14 exception)", tone: "outline" },
  { value: "interim_bar", label: "Interim bar", tone: "destructive" },
  { value: "suspended", label: "Suspended", tone: "destructive" },
  { value: "excluded", label: "Excluded", tone: "destructive" },
  { value: "expired", label: "Expired", tone: "destructive" },
] as const;

const stateMeta = (s: string) => STATES.find((x) => x.value === s);

interface Rec {
  employee_id: string;
  state: string;
  check_number: string | null;
  expiry_date: string | null;
  verified_at: string;
  source: string;
}

export default function ScreeningRecordsPanel({ segment }: { segment?: string } = {}) {
  const { tenant } = useAuth();
  const seg = segmentOf(segment ?? null);
  // What the operator is actually looking at when they record a verification.
  const registerName = seg === "aged_care"
    ? "police check or NDIS Worker Screening register"
    : "NDIS Worker Screening Database";
  const recordLabel = seg === "aged_care" ? "Record a screening verification" : "Record NDISWSD verification";
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    employee_id: "", state: "cleared", check_number: "", application_number: "",
    expiry: "", notes: "",
  });

  const { data: employees = [] } = useQuery({
    queryKey: ["screening_employees", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("employees")
        .select("id, full_name").eq("tenant_id", tenant!.id).eq("is_active", true)
        .is("deleted_at", null).order("full_name");
      if (error) throw error;
      return (data ?? []) as { id: string; full_name: string }[];
    },
    enabled: !!tenant,
  });

  const { data: records = [] } = useQuery({
    queryKey: ["screening_records", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("screening_records")
        .select("employee_id, state, check_number, expiry_date, verified_at, source")
        .eq("tenant_id", tenant!.id);
      if (error) throw error;
      return (data ?? []) as Rec[];
    },
    enabled: !!tenant,
  });
  const byEmp = new Map(records.map((r) => [r.employee_id, r]));

  const record = useMutation({
    mutationFn: async () => {
      if (!form.employee_id) throw new Error("Choose the worker");
      if (form.state === "cleared" && (!form.check_number.trim() || !form.expiry)) {
        throw new Error(
          seg === "aged_care"
            ? "A CLEARED verification needs the certificate/clearance number and its expiry date"
            : "A CLEARED verification needs the NDISWSD check number and expiry date",
        );
      }
      const { error } = await dbRpc("record_screening_verification", {
        _employee: form.employee_id,
        _state: form.state,
        _check_number: form.check_number.trim() || null,
        _application_number: form.application_number.trim() || null,
        _expiry: form.expiry || null,
        _outcome: null,
        _risk_assessed_role: null,
        _notes: form.notes.trim() || null,
        // which check it was: participants see only an NDIS Worker Screening Database record as confirmed (C19)
        _source: seg === "aged_care" ? "aged_care_check" : "ndiswsd_portal",
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["screening_records"] });
      setOpen(false);
      setForm({ employee_id: "", state: "cleared", check_number: "", application_number: "", expiry: "", notes: "" });
      toast.success("Verification recorded — the roster gate applies it immediately");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const badge = (r: Rec | undefined) => {
    if (!r) return <Badge variant="outline">no record</Badge>;
    const meta = stateMeta(r.state);
    const expired = r.state === "cleared" && r.expiry_date && r.expiry_date < orgToday();
    return (
      <span className="flex items-center gap-2">
        <Badge variant={(expired ? "destructive" : meta?.tone ?? "outline") as "destructive" | "secondary" | "outline"}>
          {expired ? "clearance expired" : meta?.label ?? r.state}
        </Badge>
        {r.expiry_date && !expired && <span className="text-xs text-muted-foreground">to {format(new Date(r.expiry_date), "dd MMM yyyy")}</span>}
      </span>
    );
  };

  return (
    <>
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center justify-between">
          <span className="flex items-center gap-2"><BadgeCheck className="h-4 w-4" /> Worker screening</span>
          <Button size="sm" onClick={() => setOpen(true)}>{recordLabel}</Button>
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          State comes from a recorded check against the {registerName} — barred, suspended, excluded
          and expired states block rostering immediately on every path; there is no manual override
          to cleared.
        </p>
      </CardHeader>
      <CardContent className="space-y-1 text-sm">
        {employees.map((e) => (
          <div key={e.id} className="flex items-center justify-between border-b last:border-0 py-1 gap-2">
            <span className="truncate">{e.full_name}</span>
            {badge(byEmp.get(e.id))}
          </div>
        ))}
        {employees.length === 0 && <p className="text-xs text-muted-foreground">No active workers.</p>}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>{recordLabel}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Worker *</Label>
              <Select value={form.employee_id} onValueChange={(v) => setForm((p) => ({ ...p, employee_id: v }))}>
                <SelectTrigger><SelectValue placeholder="Choose worker" /></SelectTrigger>
                <SelectContent>{employees.map((e) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label>State shown by the register *</Label>
              <Select value={form.state} onValueChange={(v) => setForm((p) => ({ ...p, state: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{STATES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>{seg === "aged_care" ? "Certificate / clearance number" : "Check number"} {form.state === "cleared" ? "*" : ""}</Label>
                <Input value={form.check_number} onChange={(e) => setForm((p) => ({ ...p, check_number: e.target.value }))} placeholder={seg === "aged_care" ? "Police certificate or WSC-…" : "WSC-…"} />
              </div>
              <div>
                <Label>Expiry {form.state === "cleared" ? "*" : ""}</Label>
                <Input type="date" value={form.expiry} onChange={(e) => setForm((p) => ({ ...p, expiry: e.target.value }))} />
              </div>
            </div>
            <div>
              <Label>Application number</Label>
              <Input value={form.application_number} onChange={(e) => setForm((p) => ({ ...p, application_number: e.target.value }))} />
            </div>
            <div>
              <Label>Notes</Label>
              <Textarea rows={2} value={form.notes} onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))} placeholder="What the register showed, and when you checked" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => record.mutate()} disabled={record.isPending}>Record</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
    {/* NDIS digital platform condition from 1 Jan 2027 (group 0137): who it holds back. */}
    {seg === "ndis" && <PlatformClearancePanel />}
    </>
  );
}
