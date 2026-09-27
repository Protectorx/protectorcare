import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Webhook, Plus, Trash2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { isDemo, DEMO_WEBHOOK_ENDPOINTS } from "@/lib/demo-data";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { ModuleHeader } from "@/components/ModuleHeader";
import { webhookUrlError } from "@/lib/webhook-url";

const AVAILABLE_EVENTS = [
  "deal_created", "deal_stage_changed", "invoice_created", "invoice_overdue",
  "task_completed", "task_created", "order_created", "employee_added",
  "contact_created", "payment_received",
];

export default function Webhooks() {
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [url, setUrl] = useState("");
  const [selectedEvents, setSelectedEvents] = useState<string[]>([]);
  const demo = isDemo();

  const { data: dbEndpoints = [], isLoading } = useQuery({
    queryKey: ["webhook_endpoints", tenant?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("webhook_endpoints")
        .select("*")
        .order("created_at", { ascending: false });
      return data;
    },
    enabled: !!tenant && !demo,
  });

  const endpoints = demo ? DEMO_WEBHOOK_ENDPOINTS : dbEndpoints;

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!tenant || !user) throw new Error("Not authenticated");
      const urlErr = webhookUrlError(url);
      if (urlErr) throw new Error(urlErr);
      if (selectedEvents.length === 0) throw new Error("Subscribe to at least one event");
      const secret = "whsec_" + crypto.randomUUID().replace(/-/g, "");
      await insertMutation("webhook_endpoints", {
        tenant_id: tenant.id,
        url: url.trim(),
        events: selectedEvents,
        secret,
        created_by: user.id,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["webhook_endpoints"] });
      setShowCreate(false);
      setUrl("");
      setSelectedEvents([]);
      toast.success("Webhook endpoint created");
    },
    onError: (e) => toast.error(e.message),
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      await updateMutation("webhook_endpoints", id, { is_active: active });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["webhook_endpoints"] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await migrateMutation("webhook_endpoints", "delete", {}, { id: id });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["webhook_endpoints"] });
      toast.success("Webhook deleted");
    },
  });

  const toggleEvent = (event: string) => {
    setSelectedEvents(prev => prev.includes(event) ? prev.filter(e => e !== event) : [...prev, event]);
  };

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="webhooks"
        title="Webhooks"
        description="Send real-time notifications to external services"
        actions={
          <Button onClick={() => setShowCreate(true)}>
            <Plus className="h-4 w-4 mr-2" /> Add Endpoint
          </Button>
        }
      />

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2"><Webhook className="h-4 w-4" /> Endpoints</CardTitle>
          <CardDescription>Configure URLs to receive event payloads when actions occur in your workspace.</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : endpoints.length === 0 ? (
            <p className="text-center text-sm text-muted-foreground py-8">No webhook endpoints configured.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>URL</TableHead>
                  <TableHead>Events</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {endpoints.map((ep: any) => (
                  <TableRow key={ep.id}>
                    <TableCell className="font-mono text-xs max-w-[200px] truncate">{ep.url}</TableCell>
                    <TableCell>
                      <div className="flex gap-1 flex-wrap max-w-[200px]">
                        {(ep.events || []).slice(0, 2).map((e: string) => (
                          <Badge key={e} variant="outline" className="text-[10px]">{e}</Badge>
                        ))}
                        {(ep.events || []).length > 2 && (
                          <Badge variant="outline" className="text-[10px]">+{ep.events.length - 2}</Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={ep.is_active}
                        onCheckedChange={(checked) => toggleMutation.mutate({ id: ep.id, active: checked })}
                      />
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{new Date(ep.created_at).toLocaleDateString()}</TableCell>
                    <TableCell>
                      <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => deleteMutation.mutate(ep.id)}>
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add Webhook Endpoint</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Endpoint URL</Label>
              <Input placeholder="https://your-service.com/webhook" value={url} onChange={(e) => setUrl(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Events to subscribe</Label>
              <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto">
                {AVAILABLE_EVENTS.map((event) => (
                  <label key={event} className="flex items-center gap-2 text-sm p-1.5 rounded hover:bg-muted/50 cursor-pointer">
                    <Checkbox checked={selectedEvents.includes(event)} onCheckedChange={() => toggleEvent(event)} />
                    <span className="text-xs">{event}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
            <Button disabled={!url.trim() || selectedEvents.length === 0 || createMutation.isPending} onClick={() => createMutation.mutate()}>
              {createMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Create Endpoint
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
