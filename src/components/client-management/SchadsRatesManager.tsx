import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { Plus, Download, DollarSign, Shield } from "lucide-react";
import { DEFAULT_SCHADS_RATES } from "@/lib/schads-engine";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";

export default function SchadsRatesManager() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);

  const { data: rates = [], isLoading } = useQuery({
    queryKey: ["schads_rates", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("schads_pay_rates")
        .select("*")
        .eq("tenant_id", tenantId!)
        .eq("is_active", true)
        .order("classification_level")
        .order("pay_point");
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  const seedRates = useMutation({
    mutationFn: async () => {
      const rows = DEFAULT_SCHADS_RATES.map(r => ({
        tenant_id: tenantId!,
        // Legacy placeholder scale — the real award set is loaded separately and managed via Award Cutover.
        stream: "legacy_placeholder",
        employment_type: "full_time_part_time",
        source: "legacy",
        classification_level: r.level,
        pay_point: r.point,
        description: r.desc,
        base_hourly_rate: r.rate,
      }));
      await insertMutation("schads_pay_rates", rows);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["schads_rates"] });
      toast.success("SCHADS Award rates loaded (FY2025-26)");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const [form, setForm] = useState({
    classification_level: 2,
    pay_point: 1,
    description: "",
    base_hourly_rate: 30.58,
  });

  const addRate = useMutation({
    mutationFn: async () => {
      await insertMutation("schads_pay_rates", {
        tenant_id: tenantId!,
        // A manually-added rate is a tenant override on the legacy scale (the annual award-refresh job
        // leaves source='tenant_override' rows untouched). Full stream/employment_type awareness here
        // is tracked as SCHADS backlog.
        stream: "legacy_placeholder",
        employment_type: "full_time_part_time",
        source: "tenant_override",
        ...form,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["schads_rates"] });
      setAddOpen(false);
      toast.success("Rate added");
    },
  });

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-primary" />
              SCHADS Award Pay Rates
            </CardTitle>
            <CardDescription>
              Social, Community, Home Care and Disability Services Industry Award classification levels and penalty rates
            </CardDescription>
          </div>
          <div className="flex gap-2">
            {rates.length === 0 && (
              <Button variant="outline" onClick={() => seedRates.mutate()} disabled={seedRates.isPending}>
                <Download className="h-4 w-4 mr-2" />
                Load Default Rates
              </Button>
            )}
            <Dialog open={addOpen} onOpenChange={setAddOpen}>
              <DialogTrigger asChild>
                <Button size="sm"><Plus className="h-4 w-4 mr-2" />Add Rate</Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader><DialogTitle>Add SCHADS Rate</DialogTitle></DialogHeader>
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label>Classification Level</Label>
                      <Input type="number" min={1} max={8} value={form.classification_level}
                        onChange={e => setForm(f => ({ ...f, classification_level: Number(e.target.value) }))} />
                    </div>
                    <div className="space-y-2">
                      <Label>Pay Point</Label>
                      <Input type="number" min={1} max={5} value={form.pay_point}
                        onChange={e => setForm(f => ({ ...f, pay_point: Number(e.target.value) }))} />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label>Description</Label>
                    <Input value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} placeholder="e.g. Level 2.1 - Home Care Worker" />
                  </div>
                  <div className="space-y-2">
                    <Label>Base Hourly Rate ($)</Label>
                    <Input type="number" step="0.01" value={form.base_hourly_rate}
                      onChange={e => setForm(f => ({ ...f, base_hourly_rate: Number(e.target.value) }))} />
                  </div>
                  <Button onClick={() => addRate.mutate()} className="w-full" disabled={addRate.isPending}>Add Rate</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Level</TableHead>
              <TableHead>Description</TableHead>
              <TableHead className="text-right">Base Rate</TableHead>
              <TableHead className="text-right">Sat</TableHead>
              <TableHead className="text-right">Sun</TableHead>
              <TableHead className="text-right">PH</TableHead>
              <TableHead className="text-right">Evening</TableHead>
              <TableHead className="text-right">Sleepover</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rates.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="text-center py-8 text-muted-foreground">
                  No SCHADS rates configured. Click "Load Default Rates" to import FY2025-26 award rates.
                </TableCell>
              </TableRow>
            ) : rates.map((r: any) => (
              <TableRow key={r.id}>
                <TableCell>
                  <Badge variant="outline">L{r.classification_level}.{r.pay_point}</Badge>
                </TableCell>
                <TableCell className="font-medium text-sm">{r.description}</TableCell>
                <TableCell className="text-right font-mono">
                  <DollarSign className="h-3 w-3 inline" />{Number(r.base_hourly_rate).toFixed(2)}
                </TableCell>
                <TableCell className="text-right text-sm">×{Number(r.saturday_multiplier).toFixed(2)}</TableCell>
                <TableCell className="text-right text-sm">×{Number(r.sunday_multiplier).toFixed(2)}</TableCell>
                <TableCell className="text-right text-sm">×{Number(r.public_holiday_multiplier).toFixed(2)}</TableCell>
                <TableCell className="text-right text-sm">+{(Number(r.evening_loading) * 100).toFixed(0)}%</TableCell>
                <TableCell className="text-right text-sm">${Number(r.sleepover_allowance).toFixed(2)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
