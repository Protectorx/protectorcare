import { useState } from "react";
import { StubBanner } from "@/components/StubBanner";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { insertMutation } from "@/lib/migrate-mutation";
import { toast } from "sonner";
import { Plus, Send, MessageSquare, Users, TrendingUp, Loader2, Copy } from "lucide-react";
import { dbUntyped } from "@/integrations/supabase/db";

const SMS_TEMPLATES = [
  { label: "Shift reminder", body: "Hi [Name], this is a reminder that your shift with [Client] is scheduled for [Date] at [Time]. Reply STOP to opt out." },
  { label: "Appointment reminder", body: "Hi [Name], your appointment with [Provider] is on [Date] at [Time]. Call us on [Phone] if you need to reschedule." },
  { label: "Service update", body: "Hi [Name], we have an update regarding your services. Please call us on [Phone] or visit [URL] for details." },
  { label: "Welcome message", body: "Welcome to [OrganisationName]! We're delighted to support you. Your coordinator [Coordinator] will be in touch soon." },
  { label: "Compliance due", body: "Hi [Name], your [Document] is due for renewal by [Date]. Please contact your coordinator to arrange this." },
  { label: "Plan review reminder", body: "Hi [Name], your NDIS plan review is coming up on [Date]. Please contact us on [Phone] to prepare." },
];

const AUDIENCE_OPTIONS = [
  { value: "all_participants", label: "All Participants" },
  { value: "all_workers",      label: "All Support Workers" },
  { value: "all_families",     label: "All Family Contacts" },
  { value: "active_clients",   label: "Active Clients Only" },
  { value: "plan_review_due",  label: "Plan Review Due (next 30 days)" },
];

export default function SmsMarketing() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", body: "", audience: "all_participants" });

  const { data: campaigns = [], isLoading } = useQuery({
    queryKey: ["sms_campaigns", tenantId],
    queryFn: async () => {
      const { data } = await dbUntyped.from("email_campaigns")
        .select("*").is("deleted_at", null)
        .ilike("name", "[SMS]%")
        .order("created_at", { ascending: false });
      return data ?? [];
    },
    enabled: !!tenantId,
  });

  const create = useMutation({
    mutationFn: async () => {
      await insertMutation("email_campaigns", {
        name: `[SMS] ${form.name}`,
        subject: form.audience,
        body_html: form.body,
        tenant_id: tenantId!,
        status: "draft",
        sent_count: 0,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sms_campaigns"] });
      setOpen(false);
      setForm({ name: "", body: "", audience: "all_participants" });
      toast.success("SMS campaign created");
    },
  });

  const applyTemplate = (body: string) => setForm(f => ({ ...f, body }));

  const charCount = form.body.length;
  const smsCount  = Math.ceil(charCount / 160) || 1;

  const sent    = campaigns.reduce((s: number, c: any) => s + (c.sent_count ?? 0), 0);
  const draft   = campaigns.filter((c: any) => c.status === "draft").length;

  return (
    <div className="space-y-6">
      <StubBanner title="Not sending yet" message="SMS sending isn't wired up — campaigns are saved as drafts only. No messages are delivered to recipients." />
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <MessageSquare className="h-6 w-6 text-primary" /> SMS Campaigns
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            Send targeted SMS updates to participants, families, and workers
          </p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button><Plus className="h-4 w-4 mr-2" />New Campaign</Button>
          </DialogTrigger>
          <DialogContent className="max-w-lg">
            <DialogHeader><DialogTitle>Create SMS Campaign</DialogTitle></DialogHeader>
            <div className="space-y-4 pt-2">
              <Input placeholder="Campaign name (e.g. July Plan Review Reminder)" value={form.name}
                onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />

              <div>
                <label className="text-xs text-muted-foreground mb-1.5 block">Audience</label>
                <Select value={form.audience} onValueChange={v => setForm(f => ({ ...f, audience: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {AUDIENCE_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>

              <div>
                <label className="text-xs text-muted-foreground mb-1.5 block">Quick templates</label>
                <div className="flex flex-wrap gap-1.5">
                  {SMS_TEMPLATES.map(t => (
                    <button key={t.label} onClick={() => applyTemplate(t.body)}
                      className="text-xs px-2 py-1 rounded border hover:bg-muted transition-colors">
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <Textarea placeholder="SMS message content. Use [Name], [Date], [Time] as merge fields."
                  value={form.body} onChange={e => setForm(f => ({ ...f, body: e.target.value }))} rows={5} />
                <div className="flex justify-between mt-1">
                  <p className="text-xs text-muted-foreground">{charCount} chars · {smsCount} SMS credit{smsCount !== 1 ? "s" : ""}</p>
                  {charCount > 160 && <p className="text-xs text-warning-emphasis">Multi-part message ({smsCount}×160)</p>}
                </div>
              </div>

              <Button onClick={() => create.mutate()} disabled={!form.name || !form.body || create.isPending} className="w-full">
                {create.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                Save Campaign
              </Button>
              <p className="text-xs text-muted-foreground text-center">
                Campaigns are saved as drafts. Review before sending via your SMS provider.
              </p>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-3 gap-4">
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Total Campaigns</p><p className="text-2xl font-bold mt-1">{campaigns.length}</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Drafts</p><p className="text-2xl font-bold mt-1">{draft}</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Total Sent</p><p className="text-2xl font-bold mt-1">{sent.toLocaleString()}</p></CardContent></Card>
      </div>

      <Card><CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Campaign</TableHead>
              <TableHead>Audience</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Sent</TableHead>
              <TableHead>Created</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow><TableCell colSpan={5} className="text-center py-8"><Loader2 className="h-5 w-5 animate-spin mx-auto" /></TableCell></TableRow>
            ) : campaigns.length === 0 ? (
              <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">
                <MessageSquare className="h-8 w-8 mx-auto mb-2 opacity-30" />
                No SMS campaigns yet
              </TableCell></TableRow>
            ) : campaigns.map((c: any) => (
              <TableRow key={c.id}>
                <TableCell className="font-medium">{c.name.replace("[SMS] ", "")}</TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {AUDIENCE_OPTIONS.find(o => o.value === c.subject)?.label ?? c.subject ?? "—"}
                </TableCell>
                <TableCell><Badge variant={c.status === "sent" ? "default" : "secondary"}>{c.status}</Badge></TableCell>
                <TableCell>{c.sent_count?.toLocaleString() ?? 0}</TableCell>
                <TableCell className="text-sm text-muted-foreground">{new Date(c.created_at).toLocaleDateString()}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
    </div>
  );
}
