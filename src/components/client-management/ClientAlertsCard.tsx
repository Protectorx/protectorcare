// Staff-written "need to know" alerts for a client (public.client_alerts, 20261223140200): a falls risk, a dog at the
// property, a trigger to avoid. Workers rostered to the client see the ones marked "show to workers" on their shift and
// at check-in, together with the client's allergies, conditions and needs. Only staff (manager, company_admin,
// platform_admin) add or end them; the database refuses anyone else.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, EyeOff, Plus } from "lucide-react";
import { toast } from "sonner";
import { dbUntyped } from "@/integrations/supabase/db";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ALERT_CATEGORIES, ALERT_LEVELS, type AlertLevel } from "@/lib/contact-preference";

interface AlertRow {
  id: string; category: string; level: AlertLevel; title: string; detail: string | null;
  show_to_workers: boolean; starts_on: string | null; ends_on: string | null;
}

const empty = { category: "risk", level: "warning" as AlertLevel, title: "", detail: "", show_to_workers: true, starts_on: "", ends_on: "" };
const levelRank: Record<AlertLevel, number> = { critical: 0, warning: 1, info: 2 };
const categoryLabel = (v: string) => ALERT_CATEGORIES.find((c) => c.value === v)?.label ?? v;

export function ClientAlertsCard({ clientId, tenantId, canEdit }: { clientId: string; tenantId: string | null | undefined; canEdit: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(empty);
  const [titleError, setTitleError] = useState<string | null>(null);

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["client-alerts", clientId],
    enabled: !!clientId,
    queryFn: async (): Promise<AlertRow[]> => {
      const { data, error } = await dbUntyped.from("client_alerts")
        .select("id, category, level, title, detail, show_to_workers, starts_on, ends_on")
        .eq("client_id", clientId).is("ended_at", null).order("created_at");
      if (error) throw new Error(error.message);
      return ((data ?? []) as AlertRow[]).slice().sort((a, b) => levelRank[a.level] - levelRank[b.level]);
    },
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["client-alerts", clientId] });
    qc.invalidateQueries({ queryKey: ["client-alert-summary", clientId] });
  };

  const add = useMutation({
    mutationFn: async () => {
      if (!tenantId) throw new Error("No organisation");
      const { error } = await dbUntyped.from("client_alerts").insert({
        tenant_id: tenantId, client_id: clientId, category: form.category, level: form.level,
        title: form.title.trim(), detail: form.detail.trim() || null, show_to_workers: form.show_to_workers,
        starts_on: form.starts_on || null, ends_on: form.ends_on || null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { toast.success("Alert added"); refresh(); setOpen(false); setForm(empty); },
    onError: (e: Error) => toast.error(e.message),
  });

  const end = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbUntyped.from("client_alerts").update({ ended_at: new Date().toISOString() }).eq("id", id);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { toast.success("Alert ended"); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const submit = () => {
    if (!form.title.trim()) { setTitleError("Say what the worker needs to know."); return; }
    if (form.starts_on && form.ends_on && form.ends_on < form.starts_on) { toast.error("The end date is before the start date."); return; }
    setTitleError(null);
    add.mutate();
  };

  return (
    <Card>
      <CardHeader className="pb-3 flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <Bell className="h-4 w-4" /> Alerts for workers
          <Badge variant="secondary">{rows.length}</Badge>
        </CardTitle>
        {canEdit && (
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
            <Plus className="h-4 w-4 mr-1.5" /> Add
          </Button>
        )}
      </CardHeader>
      <CardContent>
        <p className="mb-3 text-xs text-muted-foreground">
          Workers on this person's shifts see these at check-in and while on shift, with the allergies, conditions and
          needs below. Alerts marked "office only" are never shown to workers.
        </p>
        {isLoading ? null : rows.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">No alerts recorded.</p>
        ) : (
          <ul className="space-y-2" data-testid="client-alerts-rows">
            {rows.map((r) => (
              <li key={r.id} className="flex items-start gap-2 rounded-md border p-2.5 text-sm">
                <Badge variant={r.level === "critical" ? "destructive" : r.level === "warning" ? "outline" : "secondary"} className="shrink-0">
                  {categoryLabel(r.category)}
                </Badge>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{r.title}</p>
                  {r.detail && <p className="text-muted-foreground">{r.detail}</p>}
                  <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                    <span>{ALERT_LEVELS.find((l) => l.value === r.level)?.label}</span>
                    {!r.show_to_workers && <span className="inline-flex items-center gap-1"><EyeOff className="h-3 w-3" /> Office only</span>}
                    {(r.starts_on || r.ends_on) && <span>{r.starts_on ?? "now"} to {r.ends_on ?? "ongoing"}</span>}
                  </p>
                </div>
                {canEdit && (
                  <Button size="sm" variant="ghost" onClick={() => end.mutate(r.id)} disabled={end.isPending}>End</Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add an alert</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="ca-category">Type</Label>
                <Select value={form.category} onValueChange={(v) => setForm((f) => ({ ...f, category: v }))}>
                  <SelectTrigger id="ca-category"><SelectValue /></SelectTrigger>
                  <SelectContent>{ALERT_CATEGORIES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="ca-level">Level</Label>
                <Select value={form.level} onValueChange={(v) => setForm((f) => ({ ...f, level: v as AlertLevel }))}>
                  <SelectTrigger id="ca-level"><SelectValue /></SelectTrigger>
                  <SelectContent>{ALERT_LEVELS.map((l) => <SelectItem key={l.value} value={l.value}>{l.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label htmlFor="ca-title">What the worker needs to know</Label>
              <Input id="ca-title" maxLength={120} value={form.title} aria-invalid={!!titleError} aria-describedby={titleError ? "ca-title-error" : undefined}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} placeholder="e.g. Falls risk" />
              {titleError && <p id="ca-title-error" className="mt-1 text-xs text-destructive">{titleError}</p>}
            </div>
            <div>
              <Label htmlFor="ca-detail">Details (optional)</Label>
              <Textarea id="ca-detail" maxLength={2000} value={form.detail} onChange={(e) => setForm((f) => ({ ...f, detail: e.target.value }))}
                placeholder="What to do about it" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="ca-from">From (optional)</Label>
                <Input id="ca-from" type="date" value={form.starts_on} onChange={(e) => setForm((f) => ({ ...f, starts_on: e.target.value }))} />
              </div>
              <div>
                <Label htmlFor="ca-until">Until (optional)</Label>
                <Input id="ca-until" type="date" value={form.ends_on} onChange={(e) => setForm((f) => ({ ...f, ends_on: e.target.value }))} />
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={form.show_to_workers} onCheckedChange={(v) => setForm((f) => ({ ...f, show_to_workers: !!v }))} />
              Show to workers on this person's shifts
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={submit} disabled={add.isPending}>Add alert</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
