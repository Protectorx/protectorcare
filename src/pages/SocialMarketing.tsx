import { useState } from "react";
import { StubBanner } from "@/components/StubBanner";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { insertMutation } from "@/lib/migrate-mutation";
import { toast } from "sonner";
import { Plus, Loader2, Megaphone, Share2, Heart, ThumbsUp, MessageSquare } from "lucide-react";
import { dbUntyped } from "@/integrations/supabase/db";

const PLATFORMS = [
  { value: "facebook", label: "Facebook", limit: 63206, color: "text-blue-600" },
  { value: "instagram", label: "Instagram", limit: 2200,  color: "text-pink-600" },
  { value: "linkedin", label: "LinkedIn",  limit: 3000,  color: "text-sky-700" },
  { value: "twitter",  label: "X (Twitter)", limit: 280,  color: "text-slate-800" },
];

const CARE_TEMPLATES = [
  { label: "Recruitment — Support Worker",
    content: "🌟 We're hiring compassionate Support Workers to join our team!\n\nYou'll make a real difference in people's lives every day. We offer:\n✅ Flexible rostering\n✅ SCHADS Award pay rates\n✅ Ongoing training & career growth\n\nApply now 👇 [Link]\n\n#SupportWorker #NDIS #DisabilityServices #CareJobs" },
  { label: "NDIS Awareness",
    content: "Did you know your NDIS plan can fund a wide range of supports to help you live more independently?\n\nOur coordinators can help you understand and make the most of your plan.\n\nDM us or call [Phone] to chat with a team member today. 💙\n\n#NDIS #DisabilitySupport #AustraliaDisability" },
  { label: "Community event",
    content: "📣 Join us at [EventName] on [Date] at [Location]!\n\nA great opportunity to meet our team, learn about our services, and connect with others in the community.\n\nRSVP: [Link] or call [Phone]\n\n#Community #DisabilityServices #NDIS" },
  { label: "Staff spotlight",
    content: "Meet [Name], one of our wonderful Support Workers! 👋\n\n[Name] has been part of our team for [X] years, supporting participants with [Services].\n\nWe're so grateful for the incredible work [Name] and our whole team do every day. 💙\n\n#TeamSpotlight #SupportWorkers #NDIS" },
  { label: "Service highlight",
    content: "Did you know we provide [Service] for NDIS participants?\n\nOur experienced team can support you to [Outcome]. Whether you're looking for in-home support, community access, or [OtherService] — we're here to help.\n\nLearn more: [Link]\n\n#NDIS #DisabilitySupport [Location]" },
];

const STATUS_CONFIG: Record<string, { label: string; variant: "default" | "secondary" | "outline" }> = {
  draft:     { label: "Draft",     variant: "secondary" },
  scheduled: { label: "Scheduled", variant: "outline" },
  published: { label: "Published", variant: "default" },
};

export default function SocialMarketing() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ platform: "facebook", content: "", scheduled_at: "" });

  const { data: posts = [], isLoading } = useQuery({
    queryKey: ["social_posts", tenantId],
    queryFn: async () => {
      const { data } = await dbUntyped.from("social_posts")
        .select("*").order("created_at", { ascending: false });
      return data ?? [];
    },
    enabled: !!tenantId,
  });

  const create = useMutation({
    mutationFn: async () => {
      await insertMutation("social_posts", {
        platform: form.platform,
        content: form.content,
        tenant_id: tenantId!,
        status: form.scheduled_at ? "scheduled" : "draft",
        scheduled_at: form.scheduled_at || null,
        engagement_count: 0,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["social_posts"] });
      setOpen(false);
      setForm({ platform: "facebook", content: "", scheduled_at: "" });
      toast.success("Post saved. Publish when ready via your social media account.");
    },
  });

  const applyTemplate = (content: string) => setForm(f => ({ ...f, content }));

  const selectedPlatform = PLATFORMS.find(p => p.value === form.platform)!;
  const charCount = form.content.length;
  const overLimit = charCount > selectedPlatform.limit;

  const published = posts.filter((p: any) => p.status === "published").length;
  const scheduled = posts.filter((p: any) => p.status === "scheduled").length;
  const totalEngagement = posts.reduce((s: number, p: any) => s + (p.engagement_count ?? 0), 0);

  const platformLabel = (v: string) => PLATFORMS.find(p => p.value === v)?.label ?? v;

  return (
    <div className="space-y-6">
      <StubBanner title="Content planner only" message="This plans and schedules posts locally — it does not publish to Facebook, Instagram, or LinkedIn. Connect a social account is not yet available." />
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Share2 className="h-6 w-6 text-primary" /> Social Marketing
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            Create and manage social posts across all platforms without leaving ProtectorCare
          </p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button><Plus className="h-4 w-4 mr-2" />New Post</Button>
          </DialogTrigger>
          <DialogContent className="max-w-xl">
            <DialogHeader><DialogTitle>Create Social Post</DialogTitle></DialogHeader>
            <div className="space-y-4 pt-2">
              <Select value={form.platform} onValueChange={v => setForm(f => ({ ...f, platform: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PLATFORMS.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
                </SelectContent>
              </Select>

              <div>
                <label className="text-xs text-muted-foreground mb-1.5 block">Care industry templates</label>
                <div className="flex flex-wrap gap-1.5">
                  {CARE_TEMPLATES.map(t => (
                    <button key={t.label} onClick={() => applyTemplate(t.content)}
                      className="text-xs px-2.5 py-1 rounded border hover:bg-muted transition-colors">
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <Textarea
                  placeholder={`Write your ${selectedPlatform.label} post…\n\nUse merge fields like [OrganisationName], [Phone], [Link]`}
                  value={form.content}
                  onChange={e => setForm(f => ({ ...f, content: e.target.value }))}
                  rows={7}
                />
                <div className="flex justify-between mt-1">
                  <p className={`text-xs ${overLimit ? "text-destructive font-medium" : "text-muted-foreground"}`}>
                    {charCount} / {selectedPlatform.limit.toLocaleString()} characters
                  </p>
                  {overLimit && <p className="text-xs text-destructive">Over {selectedPlatform.label} limit</p>}
                </div>
              </div>

              <div>
                <label className="text-xs text-muted-foreground mb-1 block">Schedule for (optional)</label>
                <Input type="datetime-local" value={form.scheduled_at}
                  onChange={e => setForm(f => ({ ...f, scheduled_at: e.target.value }))} />
              </div>

              <Button onClick={() => create.mutate()}
                disabled={!form.content || overLimit || create.isPending} className="w-full">
                {create.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                {form.scheduled_at ? "Schedule Post" : "Save as Draft"}
              </Button>
              <p className="text-xs text-muted-foreground text-center">
                Posts are saved here. Copy content to publish directly on the platform or use a scheduling tool.
              </p>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-3 gap-4">
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Published</p><p className="text-2xl font-bold mt-1">{published}</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Scheduled</p><p className="text-2xl font-bold mt-1">{scheduled}</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Total Engagement</p>
          <p className="text-2xl font-bold mt-1">{totalEngagement.toLocaleString()}</p>
        </CardContent></Card>
      </div>

      {/* Posts grid */}
      {isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : posts.length === 0 ? (
        <Card className="border-dashed"><CardContent className="py-12 text-center text-muted-foreground">
          <Share2 className="h-10 w-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">No posts yet</p>
          <p className="text-sm mt-1">Create your first post using a care industry template.</p>
        </CardContent></Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {posts.map((p: any) => {
            const platform = PLATFORMS.find(pl => pl.value === p.platform);
            return (
              <Card key={p.id} className="hover:shadow-sm transition-shadow">
                <CardContent className="p-4">
                  <div className="flex items-center justify-between mb-2">
                    <Badge variant="outline" className={platform?.color}>{platform?.label ?? p.platform}</Badge>
                    <Badge variant={STATUS_CONFIG[p.status]?.variant ?? "secondary"}>
                      {STATUS_CONFIG[p.status]?.label ?? p.status}
                    </Badge>
                  </div>
                  <p className="text-sm whitespace-pre-line line-clamp-4">{p.content}</p>
                  {p.scheduled_at && (
                    <p className="text-xs text-muted-foreground mt-2">
                      Scheduled: {new Date(p.scheduled_at).toLocaleString()}
                    </p>
                  )}
                  <div className="flex items-center gap-4 mt-3 text-xs text-muted-foreground border-t pt-2">
                    <span className="flex items-center gap-1"><ThumbsUp className="h-3 w-3" />{p.engagement_count ?? 0}</span>
                    <span className="text-muted-foreground/60">{new Date(p.created_at).toLocaleDateString()}</span>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
