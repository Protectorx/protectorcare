import { useMemo, useState } from "react";
import { QueryError } from "@/components/QueryError";
import { useQuery, useMutation } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { supabase } from "@/integrations/supabase/client";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Loader2, Sparkles, AlertTriangle, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";

type Provider = { provider_id: string; entity_name: string | null; affiliated: boolean };
type Assessment = { score: number; verdict: string; issues: string[]; notes: string };

const VERDICT_STYLE: Record<string, { label: string; cls: string; icon: typeof CheckCircle2 }> = {
  specific: { label: "Specific & participant-centred", cls: "text-success", icon: CheckCircle2 },
  generic: { label: "Reads as generic", cls: "text-warning-emphasis", icon: AlertTriangle },
  templated: { label: "Looks templated", cls: "text-destructive", icon: AlertTriangle },
};

/**
 * Create an SC provider recommendation (>=3 distinct options, disclosure if any affiliated, reasoning
 * >=40 chars — enforced server-side by the enforce_sc_three_option_rule trigger). Runs the AI
 * reasoning-quality hook: the coordinator can check their reasoning before saving, and their response
 * to the critique (revise vs keep) is captured into the learning loop.
 */
export default function ScRecommendationDialog({ participantId, participantName, open, onOpenChange }: {
  participantId: string; participantName: string; open: boolean; onOpenChange: (o: boolean) => void;
}) {
  const [serviceType, setServiceType] = useState("");
  const [serviceCategory, setServiceCategory] = useState("");
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [reasoning, setReasoning] = useState("");
  const [excluded, setExcluded] = useState("");
  const [disclosure, setDisclosure] = useState(false);
  const [filter, setFilter] = useState("");
  const [ai, setAi] = useState<Assessment | null>(null);
  const [reasoningAtCheck, setReasoningAtCheck] = useState<string | null>(null);

  const { data: providers = [], isLoading: lpr, error: providersError, refetch: refetchProviders } = useQuery({
    queryKey: ["selectable_providers"],
    queryFn: async () => { const { data, error } = await dbRpc<Provider[]>("list_selectable_providers"); if (error) throw new Error(error.message); return data ?? []; },
    enabled: open,
  });

  const selectedList = useMemo(() => providers.filter((p) => selected[p.provider_id]), [providers, selected]);
  const anyAffiliated = selectedList.some((p) => p.affiliated);
  const filtered = useMemo(() => providers.filter((p) => (p.entity_name || "").toLowerCase().includes(filter.toLowerCase())), [providers, filter]);

  const reset = () => { setServiceType(""); setServiceCategory(""); setSelected({}); setReasoning(""); setExcluded(""); setDisclosure(false); setFilter(""); setAi(null); setReasoningAtCheck(null); };

  const check = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("score-sc-reasoning", { body: {
        reasoning, service_type: serviceType, participant_name: participantName,
        options: selectedList.map((p) => ({ provider_name: p.entity_name, is_affiliated: p.affiliated })),
      } });
      if (error || (data as { error?: string })?.error) throw new Error((data as { error?: string })?.error || error?.message || "Check failed");
      return data as Assessment;
    },
    onSuccess: (data) => { setAi(data); setReasoningAtCheck(reasoning); },
    onError: (e: Error) => toast.error(e.message),
  });

  const submit = useMutation({
    mutationFn: async () => {
      if (selectedList.length < 3) throw new Error("Select at least 3 distinct providers");
      if (reasoning.trim().length < 40) throw new Error("Reasoning must be at least 40 characters");
      if (anyAffiliated && !disclosure) throw new Error("An affiliated option is selected — confirm the disclosure");
      const options = selectedList.map((p) => ({ provider_id: p.provider_id, provider_name: p.entity_name, is_affiliated: p.affiliated }));
      const { data: id, error } = await dbRpc<string>("create_sc_recommendation", {
        _participant_id: participantId, _service_type: serviceType || "unspecified", _service_category: serviceCategory || null,
        _options: options, _options_reasoning: reasoning, _excluded_options_note: excluded || null, _disclosure_shown: anyAffiliated ? disclosure : false,
      });
      if (error || !id) throw new Error(error?.message || "Could not save");

      // Persist the authoritative AI score onto the new row (best-effort).
      try { await supabase.functions.invoke("score-sc-reasoning", { body: {
        recommendation_id: id, reasoning, service_type: serviceType, participant_name: participantName,
        options: options.map((o) => ({ provider_name: o.provider_name, is_affiliated: o.is_affiliated })),
      } }); } catch { /* non-blocking */ }

      // Learning verdict: if the AI flagged the reasoning and the SC revised it, the critique was
      // useful (approved); if they kept it as-is, they overrode the AI (rejected — the kept text
      // becomes a correction example). No flag / not checked → auto_approved.
      let action = "auto_approved"; let notes: string | null = null;
      if (ai && ai.verdict !== "specific") {
        if (reasoningAtCheck !== null && reasoning !== reasoningAtCheck) { action = "approved"; notes = (ai.issues || []).join("; ").slice(0, 500) || null; }
        else { action = "rejected"; notes = reasoning.slice(0, 500); }
      }
      try { await dbRpc("record_sc_reasoning_feedback", { _recommendation_id: id, _action: action, _notes: notes }); } catch { /* non-blocking */ }
      return id;
    },
    onSuccess: () => { toast.success("Recommendation saved"); reset(); onOpenChange(false); },
    onError: (e: Error) => toast.error(e.message),
  });

  const vstyle = ai ? VERDICT_STYLE[ai.verdict] || VERDICT_STYLE.generic : null;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) reset(); onOpenChange(o); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Recommend providers — {participantName}</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground">Give the participant a genuine, tailored comparison. At least 3 distinct providers, with reasoning specific to their needs. Affiliated options require a disclosure.</p>

        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label className="text-xs">Service type</Label><Input value={serviceType} onChange={(e) => setServiceType(e.target.value)} placeholder="e.g. Physiotherapy" /></div>
            <div className="space-y-1"><Label className="text-xs">Category</Label><Input value={serviceCategory} onChange={(e) => setServiceCategory(e.target.value)} placeholder="e.g. Capacity Building" /></div>
          </div>

          <div className="space-y-1">
            <Label className="text-xs">Provider options ({selectedList.length} selected — need ≥3)</Label>
            <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter providers…" className="h-8" />
            <ScrollArea className="h-40 rounded-md border">
              {lpr ? <div className="py-8 flex justify-center"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
              : providersError ? <div className="p-2"><QueryError compact what="providers" error={providersError} onRetry={() => refetchProviders()} /></div>
              : filtered.length === 0 ? <p className="px-3 py-6 text-center text-xs text-muted-foreground">No providers found.</p>
              : filtered.map((p) => (
                <label key={p.provider_id} className="flex items-center gap-2 px-3 py-1.5 hover:bg-muted/50 cursor-pointer text-sm">
                  <Checkbox checked={!!selected[p.provider_id]} onCheckedChange={(c) => setSelected((s) => ({ ...s, [p.provider_id]: !!c }))} />
                  <span className="flex-1 truncate">{p.entity_name}</span>
                  {p.affiliated && <Badge variant="outline" className="text-[10px] border-warning text-warning-emphasis">Affiliated</Badge>}
                </label>
              ))}
            </ScrollArea>
          </div>

          <div className="space-y-1">
            <Label className="text-xs">Reasoning ({reasoning.length} chars — need ≥40)</Label>
            <Textarea value={reasoning} onChange={(e) => setReasoning(e.target.value)} rows={4} placeholder="Why these options, tailored to this participant's goals and circumstances…" />
            <div className="flex items-center justify-between">
              <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => check.mutate()} disabled={check.isPending || reasoning.trim().length < 5}>
                {check.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 mr-1" />} Check reasoning with AI
              </Button>
            </div>
            {ai && vstyle && (
              <div className={`rounded-md border p-2 text-xs ${ai.verdict === "specific" ? "border-success/15 bg-success/15" : "border-warning/15 bg-warning/15"}`}>
                <p className={`font-medium flex items-center gap-1 ${vstyle.cls}`}><vstyle.icon className="h-3.5 w-3.5" /> {vstyle.label} · score {Math.round(ai.score * 100)}%</p>
                {ai.issues.length > 0 && <ul className="mt-1 list-disc pl-4 text-muted-foreground">{ai.issues.map((s, i) => <li key={i}>{s}</li>)}</ul>}
              </div>
            )}
          </div>

          <div className="space-y-1"><Label className="text-xs">Excluded options note (optional)</Label><Input value={excluded} onChange={(e) => setExcluded(e.target.value)} placeholder="Why any obvious provider was left out" /></div>

          {anyAffiliated && (
            <label className="flex items-start gap-2 rounded-md border border-warning/15 bg-warning/15 p-2 text-xs cursor-pointer">
              <Checkbox checked={disclosure} onCheckedChange={(c) => setDisclosure(!!c)} className="mt-0.5" />
              <span>An affiliated provider is among the options. I confirm the affiliation was <strong>disclosed to the participant</strong>, who remains free to choose any option.</span>
            </label>
          )}
        </div>

        <DialogFooter>
          <Button onClick={() => submit.mutate()} disabled={submit.isPending || selectedList.length < 3 || reasoning.trim().length < 40 || (anyAffiliated && !disclosure)}>
            {submit.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Save recommendation
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
