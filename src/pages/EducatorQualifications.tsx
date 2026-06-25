import { useState } from "react";
import { Helmet } from "react-helmet-async";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantCapabilities } from "@/hooks/use-tenant-capabilities";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Award, Plus } from "lucide-react";
import { toast } from "sonner";
import { educatorQualificationSchema } from "@/lib/childcare-schemas";
import { dbUntyped } from "@/integrations/supabase/db";

const TYPES = ["wwcc","first_aid","cpr","anaphylaxis","asthma","cert_iii","diploma","ect"];
const STATES = ["ACT","NSW","NT","QLD","SA","TAS","VIC","WA"];

export default function EducatorQualifications() {
  const { tenantId } = useAuth();
  const { childcare } = useTenantCapabilities();
  const qc = useQueryClient();
  const [filterType, setFilterType] = useState("all");
  const [filterStatus, setFilterStatus] = useState("all");
  const [search, setSearch] = useState("");

  const employeesQ = useQuery({
    queryKey: ["employees_min", tenantId],
    queryFn: async () => {
      const { data } = await supabase.from("employees").select("id,full_name,email").is("deleted_at", null).order("full_name");
      return (data ?? []) as any[];
    },
    enabled: !!tenantId && childcare,
  });

  const qualsQ = useQuery({
    queryKey: ["edu_quals", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("childcare_educator_qualifications")
        .select("*")
        .is("deleted_at", null)
        .order("expiry_date", { ascending: true });
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenantId && childcare,
  });

  if (!childcare) {
    return <div className="p-6 text-muted-foreground">Childcare capability is not enabled for this tenant.</div>;
  }

  const empById = new Map((employeesQ.data ?? []).map((e: any) => [e.id, e]));
  const today = new Date().toISOString().slice(0, 10);

  const rows = (qualsQ.data ?? []).filter((q) => {
    if (filterType !== "all" && q.qualification_type !== filterType) return false;
    if (filterStatus === "expired" && q.status !== "expired") return false;
    if (filterStatus === "active" && q.status !== "active") return false;
    if (filterStatus === "expiring") {
      const days = (+new Date(q.expiry_date) - Date.now()) / 86400_000;
      if (q.status !== "active" || days > 90) return false;
    }
    const emp = empById.get(q.employee_id);
    if (search && !(emp?.full_name ?? "").toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  return (
    <div className="container mx-auto p-6 space-y-6">
      <Helmet><title>Educator Qualifications</title></Helmet>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Award className="h-6 w-6" /> Educator Qualifications</h1>
          <p className="text-sm text-muted-foreground">WWCC, First Aid, CPR, etc. — track expiry across staff.</p>
        </div>
        <NewQualDialog tenantId={tenantId!} employees={employeesQ.data ?? []} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Filters</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2 items-end">
          <div className="flex-1 min-w-[200px]"><Label>Search</Label>
            <Input placeholder="Employee…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="w-40"><Label>Type</Label>
            <Select value={filterType} onValueChange={setFilterType}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                {TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="w-40"><Label>Status</Label>
            <Select value={filterStatus} onValueChange={setFilterStatus}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="expiring">Expiring ≤ 90d</SelectItem>
                <SelectItem value="expired">Expired</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Employee</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Number</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Issued</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                  No qualifications matching filters.
                </TableCell></TableRow>
              ) : rows.map((q) => {
                const emp = empById.get(q.employee_id);
                const days = Math.ceil((+new Date(q.expiry_date) - Date.now()) / 86400_000);
                const variant = q.status === "expired" ? "destructive" : days < 30 ? "destructive" : days < 90 ? "secondary" : "default";
                return (
                  <TableRow key={q.id}>
                    <TableCell className="font-medium">{emp?.full_name ?? q.employee_id.slice(0, 8)}</TableCell>
                    <TableCell>{q.qualification_type}</TableCell>
                    <TableCell className="text-xs">{q.qualification_number ?? "—"}</TableCell>
                    <TableCell>{q.state ?? "—"}</TableCell>
                    <TableCell>{q.issued_date ?? "—"}</TableCell>
                    <TableCell>{q.expiry_date}</TableCell>
                    <TableCell><Badge variant={variant as any}>{q.status === "active" && days < 90 ? `${days}d` : q.status}</Badge></TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function NewQualDialog({ tenantId, employees }: { tenantId: string; employees: any[] }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<any>({
    employee_id: "", qualification_type: "wwcc", qualification_number: "",
    state: "", issued_date: "", expiry_date: "",
  });
  const m = useMutation({
    mutationFn: async () => {
      const parsed = educatorQualificationSchema.safeParse({
        employee_id: form.employee_id,
        qualification_type: form.qualification_type,
        qualification_number: form.qualification_number || undefined,
        state: form.state || undefined,
        issued_date: form.issued_date || undefined,
        expiry_date: form.expiry_date,
      });
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      const { error } = await dbUntyped.from("childcare_educator_qualifications").insert({
        ...parsed.data, tenant_id: tenantId,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["edu_quals"] });
      setOpen(false);
      toast.success("Qualification added");
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-1" />Add qualification</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>New qualification</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Employee</Label>
            <Select value={form.employee_id} onValueChange={(v) => setForm({ ...form, employee_id: v })}>
              <SelectTrigger><SelectValue placeholder="Select…" /></SelectTrigger>
              <SelectContent>
                {employees.map((e) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label>Type</Label>
            <Select value={form.qualification_type} onValueChange={(v) => setForm({ ...form, qualification_type: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {form.qualification_type === "wwcc" && (
            <>
              <div><Label>Number</Label><Input value={form.qualification_number} onChange={(e) => setForm({ ...form, qualification_number: e.target.value })} /></div>
              <div><Label>State</Label>
                <Select value={form.state} onValueChange={(v) => setForm({ ...form, state: v })}>
                  <SelectTrigger><SelectValue placeholder="State…" /></SelectTrigger>
                  <SelectContent>
                    {STATES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div><Label>Issued</Label><Input type="date" value={form.issued_date} onChange={(e) => setForm({ ...form, issued_date: e.target.value })} /></div>
            <div><Label>Expiry</Label><Input type="date" value={form.expiry_date} onChange={(e) => setForm({ ...form, expiry_date: e.target.value })} /></div>
          </div>
        </div>
        <DialogFooter><Button onClick={() => m.mutate()} disabled={m.isPending}>Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
