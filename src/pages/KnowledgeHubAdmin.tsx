import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Loader2, Plus, Sparkles, ExternalLink } from "lucide-react";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, Loading, StatCard, StatGrid, TableEmpty } from "@/components/admin/design";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";

type Row = { id: string; title: string; slug: string | null; category: string | null; is_published: boolean; seo_mode: string | null; enriched_at: string | null; url_path: string | null };

const CATEGORIES = ["Getting Started", "Plan Management", "Support Coordination", "Plan Reassessment", "Supports & Funding", "Your Rights", "Providers & Services", "Housing & SDA", "Employment", "Early Childhood", "Aged Care", "Complaints & Safeguards", "Assistive Technology", "Behaviour Support", "Health & Wellbeing"];
const STATES = ["NSW", "VIC", "QLD", "WA", "SA", "TAS", "NT", "ACT"];
const INTERNAL_PAGES = ["/services/support-coordination", "/services/plan-management", "/ndis-intake-form", "/contact"];

/** Admin console for the public SEO Knowledge Hub. Trigger AI enrichment (enrich a base article or
 *  generate a location variant), review the draft, then publish. Publishing pings IndexNow (server-side). */
export default function KnowledgeHubAdmin() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ mode: "enrich", title: "", category: CATEGORIES[0], raw_content: "", scope: "national", state: "NSW", city: "", mmm: "", base_article_slug: "", auto_publish: false });

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["kh_admin", tenant?.id],
    queryFn: async (): Promise<Row[]> => {
      const { data, error } = await dbUntyped.from("knowledge_articles").select("id, title, slug, category, is_published, seo_mode, enriched_at, url_path")
        .eq("tenant_id", tenant!.id).eq("is_public", true).is("deleted_at", null).order("enriched_at", { ascending: false, nullsFirst: false });
      if (error) throw error;
      return (data ?? []) as Row[];
    },
    enabled: !!tenant,
  });

  const enrich = useMutation({
    mutationFn: async () => {
      if (f.title.trim().length < 3) throw new Error("Title required");
      if (f.raw_content.trim().length < 40) throw new Error("Provide the base article content (min 40 chars)");
      const target_geography = {
        scope: f.scope,
        state: f.scope === "national" ? null : f.state,
        city: f.scope === "city" ? f.city : null,
        mmm_classification: f.scope === "remote" && f.mmm ? Number(f.mmm) : null,
      };
      const body = {
        mode: f.mode, title: f.title.trim(), category: f.category, raw_content: f.raw_content,
        target_geography,
        internal_service_pages: INTERNAL_PAGES,
        existing_related_articles: rows.filter((r) => r.slug).slice(0, 12).map((r) => ({ title: r.title, slug: r.slug })),
        base_article_slug: f.mode === "location_variant" ? (f.base_article_slug || null) : null,
        auto_publish: f.auto_publish,
      };
      const { data, error } = await supabase.functions.invoke("enrich-knowledge-article", { body });
      if (error || (data as { error?: string })?.error) throw new Error((data as { error?: string })?.error || error?.message || "Enrichment failed");
      return data as { slug: string; published: boolean };
    },
    onSuccess: (d) => { qc.invalidateQueries({ queryKey: ["kh_admin"] }); setOpen(false); toast.success(`Enriched "${d.slug}"${d.published ? " and published" : " as a draft — review, then publish"}.`); },
    onError: (e: Error) => toast.error(e.message),
  });

  const togglePublish = useMutation({
    mutationFn: async ({ id, next }: { id: string; next: boolean }) => {
      await dbUntyped.from("knowledge_articles").update({ is_published: next, published_at: next ? new Date().toISOString() : null, updated_at: new Date().toISOString() }).eq("id", id);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["kh_admin"] }); toast.success("Updated"); },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-5">
      <ModuleHeader
        title="Knowledge Hub (SEO)"
        description="Public articles that bring referrals — enrich NDIS articles into schema-rich, sitemap-ready pages. Drafts stay unpublished until you review them."
        actions={
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" /> Enrich article</Button></DialogTrigger>
          <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
            <DialogHeader><DialogTitle>Enrich an NDIS article</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label className="text-xs">Mode</Label>
                  <Select value={f.mode} onValueChange={(v) => setF((s) => ({ ...s, mode: v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="enrich">Enrich base article</SelectItem><SelectItem value="location_variant">Location variant</SelectItem></SelectContent>
                  </Select>
                </div>
                <div className="space-y-1"><Label className="text-xs">Category</Label>
                  <Select value={f.category} onValueChange={(v) => setF((s) => ({ ...s, category: v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{CATEGORIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1"><Label className="text-xs">Title</Label><Input value={f.title} onChange={(e) => setF((s) => ({ ...s, title: e.target.value }))} placeholder="What Does an NDIS Support Coordinator Do?" /></div>
              <div className="space-y-1"><Label className="text-xs">Base content</Label><Textarea rows={6} value={f.raw_content} onChange={(e) => setF((s) => ({ ...s, raw_content: e.target.value }))} placeholder="Paste the raw article body to optimise, or the base content to localise." /></div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label className="text-xs">Geography</Label>
                  <Select value={f.scope} onValueChange={(v) => setF((s) => ({ ...s, scope: v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="national">National</SelectItem><SelectItem value="state">State</SelectItem><SelectItem value="city">City</SelectItem><SelectItem value="remote">Remote / regional</SelectItem></SelectContent>
                  </Select>
                </div>
                {f.scope !== "national" && (
                  <div className="space-y-1"><Label className="text-xs">State</Label>
                    <Select value={f.state} onValueChange={(v) => setF((s) => ({ ...s, state: v }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>{STATES.map((st) => <SelectItem key={st} value={st}>{st}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                )}
              </div>
              {f.scope === "city" && <div className="space-y-1"><Label className="text-xs">City</Label><Input value={f.city} onChange={(e) => setF((s) => ({ ...s, city: e.target.value }))} placeholder="Melbourne" /></div>}
              {f.scope === "remote" && <div className="space-y-1"><Label className="text-xs">MMM classification (1–7)</Label><Input type="number" min={1} max={7} value={f.mmm} onChange={(e) => setF((s) => ({ ...s, mmm: e.target.value }))} /></div>}
              {f.mode === "location_variant" && <div className="space-y-1"><Label className="text-xs">Base article slug (optional)</Label><Input value={f.base_article_slug} onChange={(e) => setF((s) => ({ ...s, base_article_slug: e.target.value }))} placeholder="what-does-an-ndis-support-coordinator-do" /></div>}

              <label className="flex items-center gap-2 text-xs cursor-pointer pt-1">
                <Checkbox checked={f.auto_publish} onCheckedChange={(c) => setF((s) => ({ ...s, auto_publish: !!c }))} />
                Publish immediately (skip review). Leave off for YMYL safety — recommended.
              </label>
            </div>
            <DialogFooter>
              <Button onClick={() => enrich.mutate()} disabled={enrich.isPending}>
                {enrich.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Sparkles className="h-4 w-4 mr-1" />} Enrich
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        }
      />

      {isLoading ? <Loading /> : (
        <>
          <StatGrid>
            <StatCard k="Published" v={rows.filter((r) => r.is_published).length} sub="articles live" />
            <StatCard k="Drafts" v={rows.filter((r) => !r.is_published).length} sub="awaiting review — YMYL" />
            <StatCard k="Location variants" v={rows.filter((r) => r.seo_mode === "location_variant").length} sub="state, city and remote pages" />
            <StatCard k="Categories covered" v={new Set(rows.map((r) => r.category).filter(Boolean)).size} sub={`of ${CATEGORIES.length}`} />
          </StatGrid>
          <DesignTable cols={["Article", "Category", "Enriched", "Status", ""]}
            empty={rows.length === 0 ? <TableEmpty>No SEO articles yet. Enrich one to start building the hub.</TableEmpty> : null}>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <div className="font-semibold">{r.title}</div>
                  <div className="text-[11px] text-foreground/50">/{r.slug}{r.seo_mode === "location_variant" ? " · location variant" : ""}</div>
                </td>
                <td>{r.category ?? "—"}</td>
                <td className="whitespace-nowrap">{r.enriched_at ? new Date(r.enriched_at).toLocaleDateString("en-AU") : "—"}</td>
                <td><Tag tone={r.is_published ? "neutral" : "outline"}>{r.is_published ? "Published" : "Draft"}</Tag></td>
                <td className="text-right">
                  <div className="flex justify-end gap-1.5">
                    {r.slug && <Button size="sm" variant="ghost" asChild><a href={`/knowledge/${r.slug}`} target="_blank" rel="noreferrer">Open <ExternalLink className="ml-1 h-3.5 w-3.5" /></a></Button>}
                    <Button size="sm" variant={r.is_published ? "outline" : "default"} onClick={() => togglePublish.mutate({ id: r.id, next: !r.is_published })}>{r.is_published ? "Unpublish" : "Publish"}</Button>
                  </div>
                </td>
              </tr>
            ))}
          </DesignTable>
        </>
      )}
    </div>
  );
}
