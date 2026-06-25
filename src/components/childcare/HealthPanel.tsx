import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Stethoscope, Plus, AlertTriangle, X, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { childHealthRecordSchema, allergyEntrySchema } from "@/lib/childcare-schemas";

const IMMUN_BADGE: Record<string, string> = {
  up_to_date: "bg-emerald-500/15 text-emerald-700 border-emerald-500/30",
  catching_up: "bg-amber-500/15 text-amber-700 border-amber-500/30",
  medical_exemption: "bg-blue-500/15 text-blue-700 border-blue-500/30",
  overdue: "bg-destructive/15 text-destructive border-destructive/30",
  unknown: "bg-muted text-muted-foreground border-border",
};

type Enrolment = {
  id: string; centre_id: string; room_id: string | null;
  child_first_name: string; child_last_name: string; child_date_of_birth: string;
};

export default function HealthPanel({ tenantId, centreId, enrolments }: {
  tenantId: string; centreId: string; enrolments: Enrolment[];
}) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [openEnrolmentId, setOpenEnrolmentId] = useState<string | null>(null);

  const enrolmentIds = enrolments.map((e) => e.id);
  const recordsQ = useQuery({
    queryKey: ["health_records", centreId, enrolmentIds.length],
    queryFn: async () => {
      if (enrolmentIds.length === 0) return [];
      const { data, error } = await supabase
        .from("childcare_child_health_records")
        .select("*")
        .in("enrolment_id", enrolmentIds);
      if (error) throw error;
      return data as any[];
    },
    enabled: enrolmentIds.length > 0,
  });

  const recordByEnrol = useMemo(() => {
    const m = new Map<string, any>();
    for (const r of recordsQ.data ?? []) m.set(r.enrolment_id, r);
    return m;
  }, [recordsQ.data]);

  const rows = enrolments
    .filter((e) => {
      if (search && !`${e.child_first_name} ${e.child_last_name}`.toLowerCase().includes(search.toLowerCase())) return false;
      const r = recordByEnrol.get(e.id);
      const status = r?.immunisation_status ?? "unknown";
      if (statusFilter !== "all" && status !== statusFilter) return false;
      return true;
    });

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Stethoscope className="h-5 w-5" /> Child Health Records</CardTitle>
          <CardDescription>Allergies, action plans, immunisation status across all enrolments.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2 items-end">
            <div className="flex-1 min-w-[200px]">
              <Label>Search</Label>
              <Input placeholder="Child name…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="w-48">
              <Label>Immunisation</Label>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  {Object.keys(IMMUN_BADGE).map((s) => (
                    <SelectItem key={s} value={s}>{s.replace(/_/g, " ")}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Child</TableHead>
                <TableHead>DOB</TableHead>
                <TableHead>Allergies</TableHead>
                <TableHead>Action plans</TableHead>
                <TableHead>Immunisation</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow><TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                  No enrolments matching filters.
                </TableCell></TableRow>
              ) : rows.map((e) => {
                const r = recordByEnrol.get(e.id);
                const allergies = (r?.allergies ?? []) as any[];
                const maxSev = allergies.reduce((acc, a) => {
                  const order = ["mild","moderate","severe","anaphylaxis"];
                  return order.indexOf(a.severity) > order.indexOf(acc) ? a.severity : acc;
                }, "");
                const plans: string[] = [];
                if (r?.asthma_action_plan_attachment_id) plans.push("asthma");
                if (r?.anaphylaxis_action_plan_attachment_id) plans.push("anaphylaxis");
                return (
                  <TableRow key={e.id} className="cursor-pointer" onClick={() => setOpenEnrolmentId(e.id)}>
                    <TableCell className="font-medium">{e.child_first_name} {e.child_last_name}</TableCell>
                    <TableCell>{e.child_date_of_birth}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1">
                        <span>{allergies.length}</span>
                        {maxSev === "anaphylaxis" && <Badge variant="destructive" className="text-[10px]">anaphylaxis</Badge>}
                        {maxSev === "severe" && <Badge variant="destructive" className="text-[10px]">severe</Badge>}
                      </div>
                    </TableCell>
                    <TableCell>{plans.join(", ") || <span className="text-xs text-muted-foreground">—</span>}</TableCell>
                    <TableCell>
                      <Badge variant="outline" className={IMMUN_BADGE[r?.immunisation_status ?? "unknown"]}>
                        {(r?.immunisation_status ?? "unknown").replace(/_/g, " ")}
                      </Badge>
                    </TableCell>
                    <TableCell><Button size="sm" variant="ghost">Open</Button></TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <HealthDrawer
        tenantId={tenantId}
        enrolment={enrolments.find((e) => e.id === openEnrolmentId) ?? null}
        record={openEnrolmentId ? recordByEnrol.get(openEnrolmentId) ?? null : null}
        onClose={() => setOpenEnrolmentId(null)}
      />
    </div>
  );
}

function HealthDrawer({ tenantId, enrolment, record, onClose }: {
  tenantId: string; enrolment: Enrolment | null; record: any; onClose: () => void;
}) {
  const qc = useQueryClient();
  const [form, setForm] = useState<any>(null);

  // Lazy init when drawer opens
  useMemo(() => {
    if (enrolment) {
      setForm({
        enrolment_id: enrolment.id,
        allergies: record?.allergies ?? [],
        medical_conditions: record?.medical_conditions ?? [],
        immunisation_status: record?.immunisation_status ?? "unknown",
        immunisation_last_verified: record?.immunisation_last_verified ?? "",
        immunisation_next_due: record?.immunisation_next_due ?? "",
        asthma_action_plan_expiry: record?.asthma_action_plan_expiry ?? "",
        anaphylaxis_action_plan_expiry: record?.anaphylaxis_action_plan_expiry ?? "",
        gp_name: record?.gp_name ?? "",
        gp_phone: record?.gp_phone ?? "",
        medicare_number: record?.medicare_number ?? "",
        emergency_contact_name: record?.emergency_contact_name ?? "",
        emergency_contact_phone: record?.emergency_contact_phone ?? "",
        emergency_contact_relationship: record?.emergency_contact_relationship ?? "",
        notes: record?.notes ?? "",
      });
    }
  }, [enrolment?.id, record?.id]);

  const save = useMutation({
    mutationFn: async () => {
      if (!form) throw new Error("Not loaded");
      const cleaned = {
        ...form,
        immunisation_last_verified: form.immunisation_last_verified || undefined,
        immunisation_next_due: form.immunisation_next_due || undefined,
        asthma_action_plan_expiry: form.asthma_action_plan_expiry || undefined,
        anaphylaxis_action_plan_expiry: form.anaphylaxis_action_plan_expiry || undefined,
        medicare_number: form.medicare_number || undefined,
      };
      const parsed = childHealthRecordSchema.safeParse(cleaned);
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      const payload: any = {
        ...parsed.data,
        tenant_id: tenantId,
        immunisation_last_verified: parsed.data.immunisation_last_verified ?? null,
        immunisation_next_due: parsed.data.immunisation_next_due ?? null,
      };
      // upsert by enrolment_id
      const { error } = await supabase
        .from("childcare_child_health_records")
        .upsert(payload, { onConflict: "enrolment_id" });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["health_records"] });
      toast.success("Saved");
      onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const addAllergy = () => setForm({
    ...form,
    allergies: [...form.allergies, { allergen: "", severity: "mild", reaction: "" }],
  });
  const updateAllergy = (i: number, patch: any) =>
    setForm({ ...form, allergies: form.allergies.map((a: any, idx: number) => idx === i ? { ...a, ...patch } : a) });
  const removeAllergy = (i: number) =>
    setForm({ ...form, allergies: form.allergies.filter((_: any, idx: number) => idx !== i) });

  if (!enrolment || !form) return null;

  const expiryBadge = (exp?: string) => {
    if (!exp) return null;
    const days = Math.ceil((+new Date(exp) - Date.now()) / 86400_000);
    if (days < 0) return <Badge variant="destructive">expired</Badge>;
    if (days < 90) return <Badge variant="destructive">{days}d</Badge>;
    if (days < 180) return <Badge variant="secondary">{days}d</Badge>;
    return <Badge variant="outline">{days}d</Badge>;
  };

  return (
    <Sheet open={!!enrolment} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{enrolment.child_first_name} {enrolment.child_last_name}</SheetTitle>
          <p className="text-xs text-muted-foreground">DOB {enrolment.child_date_of_birth}</p>
        </SheetHeader>

        <div className="space-y-5 mt-4">
          {/* Allergies */}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-base">Allergies</Label>
              <Button size="sm" variant="outline" onClick={addAllergy}><Plus className="h-3 w-3 mr-1" />Add</Button>
            </div>
            {form.allergies.length === 0 && <p className="text-xs text-muted-foreground">None recorded.</p>}
            {form.allergies.map((a: any, i: number) => {
              const needsPlan = a.severity === "anaphylaxis" && !a.action_plan_attachment_id;
              return (
                <Card key={i} className="border">
                  <CardContent className="p-3 space-y-2">
                    <div className="flex items-center gap-2">
                      <Input placeholder="Allergen" value={a.allergen} onChange={(e) => updateAllergy(i, { allergen: e.target.value })} />
                      <Button size="icon" variant="ghost" onClick={() => removeAllergy(i)}><X className="h-3 w-3" /></Button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <Select value={a.severity} onValueChange={(v) => updateAllergy(i, { severity: v })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {["mild","moderate","severe","anaphylaxis"].map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      <Input placeholder="Reaction" value={a.reaction ?? ""} onChange={(e) => updateAllergy(i, { reaction: e.target.value })} />
                    </div>
                    {needsPlan && (
                      <div className="flex items-center gap-2 text-destructive text-xs">
                        <ShieldAlert className="h-3 w-3" /> Anaphylaxis allergies require an action plan attachment to save.
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </section>

          {/* Action plans */}
          <section className="space-y-2">
            <Label className="text-base">Action plan expiries</Label>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-xs">Asthma {expiryBadge(form.asthma_action_plan_expiry)}</Label>
                <Input type="date" value={form.asthma_action_plan_expiry} onChange={(e) => setForm({ ...form, asthma_action_plan_expiry: e.target.value })} />
              </div>
              <div>
                <Label className="text-xs">Anaphylaxis {expiryBadge(form.anaphylaxis_action_plan_expiry)}</Label>
                <Input type="date" value={form.anaphylaxis_action_plan_expiry} onChange={(e) => setForm({ ...form, anaphylaxis_action_plan_expiry: e.target.value })} />
              </div>
            </div>
          </section>

          {/* Immunisation */}
          <section className="space-y-2">
            <Label className="text-base">Immunisation</Label>
            <Select value={form.immunisation_status} onValueChange={(v) => setForm({ ...form, immunisation_status: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.keys(IMMUN_BADGE).map((s) => <SelectItem key={s} value={s}>{s.replace(/_/g, " ")}</SelectItem>)}
              </SelectContent>
            </Select>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-xs">Last verified</Label>
                <Input type="date" value={form.immunisation_last_verified} onChange={(e) => setForm({ ...form, immunisation_last_verified: e.target.value })} />
              </div>
              <div>
                <Label className="text-xs">Next due</Label>
                <Input type="date" value={form.immunisation_next_due} onChange={(e) => setForm({ ...form, immunisation_next_due: e.target.value })} />
                <Button type="button" size="sm" variant="ghost" className="text-xs h-6 mt-1"
                  onClick={() => {
                    const d = new Date(); d.setMonth(d.getMonth() + 12);
                    setForm({ ...form, immunisation_next_due: d.toISOString().slice(0,10) });
                  }}>Use today + 12 months</Button>
              </div>
            </div>
          </section>

          {/* GP */}
          <section className="space-y-2">
            <Label className="text-base">GP & Medicare</Label>
            <div className="grid grid-cols-2 gap-2">
              <Input placeholder="GP name" value={form.gp_name} onChange={(e) => setForm({ ...form, gp_name: e.target.value })} />
              <Input placeholder="GP phone" value={form.gp_phone} onChange={(e) => setForm({ ...form, gp_phone: e.target.value })} />
            </div>
            <Input placeholder="Medicare number" value={form.medicare_number}
              onChange={(e) => setForm({ ...form, medicare_number: e.target.value })}
              onBlur={(e) => {
                const v = e.target.value;
                if (v.length > 4) e.target.placeholder = `••••••${v.slice(-4)}`;
              }} />
          </section>

          {/* Emergency contact */}
          <section className="space-y-2">
            <Label className="text-base">Emergency contact</Label>
            <Input placeholder="Name" value={form.emergency_contact_name} onChange={(e) => setForm({ ...form, emergency_contact_name: e.target.value })} />
            <div className="grid grid-cols-2 gap-2">
              <Input placeholder="Phone" value={form.emergency_contact_phone} onChange={(e) => setForm({ ...form, emergency_contact_phone: e.target.value })} />
              <Input placeholder="Relationship" value={form.emergency_contact_relationship} onChange={(e) => setForm({ ...form, emergency_contact_relationship: e.target.value })} />
            </div>
          </section>

          <Textarea placeholder="Notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button onClick={() => save.mutate()} disabled={save.isPending}>Save</Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
