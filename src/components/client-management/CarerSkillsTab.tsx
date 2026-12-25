import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { toast } from "sonner";
import { Plus, Award, AlertTriangle } from "lucide-react";
import { format, isPast, addDays } from "date-fns";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";

const SKILL_TYPES = [
  "manual_handling", "medication_admin", "behaviour_support", "first_aid",
  "cpr", "infection_control", "food_safety", "manual_restraint",
  "epilepsy_management", "peg_feeding", "catheter_care", "wound_care",
  "dementia_care", "mental_health", "driver_license", "wwcc", "ndis_worker_screening",
];

export default function CarerSkillsTab() {
  const qc = useQueryClient();
  // the organisation from the session (Q12): an unfiltered profiles .single() failed once it had a second member
  const { tenantId } = useAuth();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ employee_id: "", skill_type: "", certification_date: "", expiry_date: "" });

  const { data: employees } = useQuery({
    queryKey: ["employees-list"],
    queryFn: async () => {
      const { data, error } = await supabase.from("employees").select("id, full_name").eq("is_active", true).order("full_name");
      if (error) throw error;
      return data || [];
    },
  });

  const { data: skills, isLoading } = useQuery({
    queryKey: ["carer-skills"],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("carer_skills")
        .select("*, employees(full_name)")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  const addSkill = useMutation({
    mutationFn: async () => {
      if (!tenantId) throw new Error("No tenant");
      await insertMutation("carer_skills", {
        tenant_id: tenantId,
        employee_id: form.employee_id,
        skill_type: form.skill_type,
        certification_date: form.certification_date || null,
        expiry_date: form.expiry_date || null,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["carer-skills"] });
      setOpen(false);
      setForm({ employee_id: "", skill_type: "", certification_date: "", expiry_date: "" });
      toast.success("Skill added");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const isExpiring = (date: string | null) => date && !isPast(new Date(date)) && isPast(addDays(new Date(date), -30));
  const isExpired = (date: string | null) => date && isPast(new Date(date));

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-1" />Add Skill</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Add Carer Skill / Certification</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div>
                <Label>Worker *</Label>
                <Select value={form.employee_id} onValueChange={v => setForm(p => ({ ...p, employee_id: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select worker" /></SelectTrigger>
                  <SelectContent>{employees?.map(e => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label>Skill Type *</Label>
                <Select value={form.skill_type} onValueChange={v => setForm(p => ({ ...p, skill_type: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select skill" /></SelectTrigger>
                  <SelectContent>{SKILL_TYPES.map(s => <SelectItem key={s} value={s} className="capitalize">{s.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Cert Date</Label><Input type="date" value={form.certification_date} onChange={e => setForm(p => ({ ...p, certification_date: e.target.value }))} /></div>
                <div><Label>Expiry Date</Label><Input type="date" value={form.expiry_date} onChange={e => setForm(p => ({ ...p, expiry_date: e.target.value }))} /></div>
              </div>
              <Button className="w-full" onClick={() => addSkill.mutate()} disabled={!form.employee_id || !form.skill_type || addSkill.isPending}>Add</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : !skills?.length ? (
        <Card><CardContent className="py-6 text-center text-muted-foreground">No skills recorded</CardContent></Card>
      ) : (
        <div className="grid gap-2">
          {skills.map((s: any) => (
            <Card key={s.id}>
              <CardContent className="py-3 flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2">
                  <Award className="h-4 w-4 text-muted-foreground" />
                  <span className="font-medium text-sm">{s.employees?.full_name}</span>
                  <Badge variant="outline" className="capitalize">{s.skill_type.replace(/_/g, " ")}</Badge>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  {s.certification_date && <span>Cert: {format(new Date(s.certification_date), "dd MMM yyyy")}</span>}
                  {s.expiry_date && (
                    <Badge className={isExpired(s.expiry_date) ? "bg-destructive/15 text-destructive" : isExpiring(s.expiry_date) ? "bg-warning/15 text-warning-emphasis" : "bg-success/15 text-success"}>
                      {isExpired(s.expiry_date) && <AlertTriangle className="h-3 w-3 mr-1" />}
                      Exp: {format(new Date(s.expiry_date), "dd MMM yyyy")}
                    </Badge>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
