import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Loader2, Plus, Building2, Check, Pause, Play } from "lucide-react";
import { toast } from "sonner";

const TYPE_LABEL: Record<string, string> = { plan_management: "Plan Management", support_coordination: "Support Coordination" };
const statusColor: Record<string, string> = { invited: "bg-muted text-muted-foreground", pending: "bg-amber-500/10 text-amber-600", active: "bg-emerald-500/10 text-emerald-600", suspended: "bg-destructive/10 text-destructive" };

interface Entity { id: string; entity_type: string; legal_name: string; trading_name: string | null; abn: string | null; contact_email: string | null; ndis_registration_id: string | null; status: string; }

/**
 * Umbrella admin: invite & manage the independent Plan Management / Support Coordination businesses
 * that operate under the umbrella. PRTCAS never plan-manages/coordinates its own participants — these
 * separate entities do — so participants pick their PM/SC from the ACTIVE ones (conflict firewall).
 */
export default function BusinessEntitiesAdmin() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ entity_type: "plan_management", legal_name: "", trading_name: "", abn: "", contact_email: "", ndis_registration_id: "" });

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["business_entities", tenant?.id],
    queryFn: async (): Promise<Entity[]> => {
      const { data } = await dbUntyped.from("business_entities").select("id, entity_type, legal_name, trading_name, abn, contact_email, ndis_registration_id, status").eq("tenant_id", tenant!.id).order("created_at", { ascending: false });
      return (data ?? []) as Entity[];
    },
    enabled: !!tenant,
  });

  const invite = useMutation({
    mutationFn: async () => {
      if (!tenant) throw new Error("No tenant");
      if (form.legal_name.trim().length < 2) throw new Error("Legal name required");
      await dbUntyped.from("business_entities").insert({
        tenant_id: tenant.id, entity_type: form.entity_type, legal_name: form.legal_name.trim(),
        trading_name: form.trading_name || null, abn: form.abn || null, contact_email: form.contact_email || null,
        ndis_registration_id: form.ndis_registration_id || null, status: "invited", invited_by: user?.id ?? null,
      });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["business_entities"] }); setOpen(false); setForm({ entity_type: "plan_management", legal_name: "", trading_name: "", abn: "", contact_email: "", ndis_registration_id: "" }); toast.success("Provider invited (status: invited)"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const setStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => { await dbUntyped.from("business_entities").update({ status, updated_at: new Date().toISOString() }).eq("id", id); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["business_entities"] }); toast.success("Status updated"); },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2"><Building2 className="h-5 w-5" /> Plan Management &amp; Support Coordination providers</h2>
          <p className="text-sm text-muted-foreground">Independent PM/SC businesses under the umbrella. Only <strong>active</strong> providers appear in the participant's choice. The umbrella never plan-manages or coordinates its own participants.</p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" /> Invite provider</Button></DialogTrigger>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle>Invite a PM / SC provider</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1"><Label className="text-xs">Type</Label>
                <Select value={form.entity_type} onValueChange={(v) => setForm((f) => ({ ...f, entity_type: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="plan_management">Plan Management</SelectItem><SelectItem value="support_coordination">Support Coordination</SelectItem></SelectContent>
                </Select>
              </div>
              <div className="space-y-1"><Label className="text-xs">Legal name</Label><Input value={form.legal_name} onChange={(e) => setForm((f) => ({ ...f, legal_name: e.target.value }))} /></div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label className="text-xs">Trading name</Label><Input value={form.trading_name} onChange={(e) => setForm((f) => ({ ...f, trading_name: e.target.value }))} /></div>
                <div className="space-y-1"><Label className="text-xs">ABN</Label><Input value={form.abn} onChange={(e) => setForm((f) => ({ ...f, abn: e.target.value }))} /></div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label className="text-xs">Contact email</Label><Input type="email" value={form.contact_email} onChange={(e) => setForm((f) => ({ ...f, contact_email: e.target.value }))} /></div>
                <div className="space-y-1"><Label className="text-xs">NDIS registration ID</Label><Input value={form.ndis_registration_id} onChange={(e) => setForm((f) => ({ ...f, ndis_registration_id: e.target.value }))} /></div>
              </div>
            </div>
            <DialogFooter><Button onClick={() => invite.mutate()} disabled={invite.isPending}>{invite.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Invite</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      : rows.length === 0 ? <Card><CardContent className="py-10 text-center text-muted-foreground text-sm">No PM/SC providers yet. Invite one to build your marketplace.</CardContent></Card>
      : <div className="grid gap-2">{rows.map((e) => (
          <Card key={e.id}><CardContent className="p-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-medium text-sm truncate">{e.trading_name || e.legal_name} <Badge variant="outline" className="ml-1 text-[10px]">{TYPE_LABEL[e.entity_type] ?? e.entity_type}</Badge></p>
              <p className="text-[11px] text-muted-foreground truncate">{e.abn ? `ABN ${e.abn} · ` : ""}{e.ndis_registration_id ? `NDIS ${e.ndis_registration_id} · ` : ""}{e.contact_email || ""}</p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Badge className={statusColor[e.status] || ""}>{e.status}</Badge>
              {(e.status === "invited" || e.status === "pending") && <Button size="sm" className="h-7 text-xs" onClick={() => setStatus.mutate({ id: e.id, status: "active" })}><Check className="h-3.5 w-3.5 mr-1" /> Approve</Button>}
              {e.status === "active" && <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setStatus.mutate({ id: e.id, status: "suspended" })}><Pause className="h-3.5 w-3.5 mr-1" /> Suspend</Button>}
              {e.status === "suspended" && <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setStatus.mutate({ id: e.id, status: "active" })}><Play className="h-3.5 w-3.5 mr-1" /> Reactivate</Button>}
            </div>
          </CardContent></Card>
        ))}</div>}
    </div>
  );
}
