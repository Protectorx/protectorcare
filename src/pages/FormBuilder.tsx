import { useState } from "react";
import { Helmet } from "react-helmet-async";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Sparkles, AlertTriangle, ShieldAlert, Check, Info } from "lucide-react";
import { validateFormSchema, clinicalFields, type FormSchema } from "@/lib/form-schema";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ResponseDialog } from "@/components/client-management/ClientFormsTab";
import { respondentName, type ResponseRow } from "@/lib/form-responses";
import { format } from "date-fns";

const KINDS = ["intake", "assessment", "checklist", "feedback", "survey"] as const;

/**
 * AI form generation.
 *
 * The model proposes; a person confirms. A generated definition is validated before it is shown,
 * every repair the validator made is displayed, clinical fields are called out explicitly, and the
 * database refuses to publish a generated form with no reviewed_at — so "review" is enforced rather
 * than merely encouraged.
 */
export default function FormBuilder() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [prompt, setPrompt] = useState("");
  const [kind, setKind] = useState<string>("intake");
  const [draft, setDraft] = useState<FormSchema | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [source, setSource] = useState<string>("");
  const [responsesOf, setResponsesOf] = useState<{ id: string; title: string } | null>(null);

  const { data: forms } = useQuery({
    queryKey: ["forms", tenant?.id],
    enabled: !!tenant?.id,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("surveys")
        .select("id, title, form_kind, is_published, generated_by_ai, ai_source, reviewed_at, response_count, created_at")
        .eq("tenant_id", tenant!.id).is("deleted_at", null)
        .order("created_at", { ascending: false }).limit(50);
      if (error) throw error;
      return data ?? [];
    },
  });

  const generate = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("generate-form", {
        body: { prompt, form_kind: kind },
      });
      if (error) throw new Error(error.message);
      if ((data as any)?.error) throw new Error((data as any).error);
      return data as { draft: unknown; source: string; model: string };
    },
    onSuccess: (d) => {
      const r = validateFormSchema(d.draft);
      setWarnings(r.warnings);
      setSource(d.source);
      if (!r.ok || !r.schema) {
        setDraft(null);
        toast.error(`The generated form was unusable: ${r.errors.join(" ")}`);
        return;
      }
      setDraft(r.schema);
      toast.success(`Draft ready — ${r.schema.fields.length} field(s). Review before publishing.`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const save = useMutation({
    mutationFn: async (publish: boolean) => {
      if (!draft) throw new Error("Nothing to save");
      const { error } = await dbUntyped.from("surveys").insert({
        tenant_id: tenant!.id,
        title: draft.title,
        description: draft.description ?? null,
        questions: draft.fields,
        form_kind: kind,
        generated_by_ai: true,
        ai_prompt: prompt.slice(0, 2000),
        ai_source: source,
        generated_at: new Date().toISOString(),
        schema_version: draft.version,
        // Saving from this screen IS the human review — the operator has just read every field.
        reviewed_at: new Date().toISOString(),
        is_published: publish,
        status: publish ? "published" : "draft",
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      setDraft(null); setPrompt(""); setWarnings([]);
      toast.success("Form saved");
      qc.invalidateQueries({ queryKey: ["forms"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const clinical = draft ? clinicalFields(draft) : [];

  return (
    <div className="space-y-4">
      <Helmet><title>Form builder — ProtectorCare</title></Helmet>
      <ModuleHeader
        moduleId="ai-forms"
        title="AI form generation"
        description="Describe the form you need. The model drafts it, you review every field, and only then can it be published."
      />

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Sparkles className="h-4 w-4" /> Describe the form
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-[10rem_1fr] gap-3">
            <div>
              <Label className="text-xs">Kind</Label>
              <Select value={kind} onValueChange={setKind}>
                <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>{KINDS.map((k) => <SelectItem key={k} value={k}>{k}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Purpose</Label>
              <Textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)}
                placeholder="A home-safety check completed by a support worker before the first shift with a new participant." />
            </div>
          </div>
          <Button size="sm" disabled={prompt.trim().length < 10 || generate.isPending}
            onClick={() => generate.mutate()}>
            {generate.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Sparkles className="h-4 w-4 mr-2" />}
            Generate draft
          </Button>
          <p className="text-xs text-muted-foreground">
            If you have connected your own AI, this runs on your account and no allowance applies. If
            your connection fails it is reported rather than quietly falling back to ours.
          </p>
        </CardContent>
      </Card>

      {draft && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              Review draft
              <Badge variant="secondary">{draft.fields.length} fields</Badge>
              {source && <Badge variant="outline" className="text-[10px]">{source}</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {clinical.length > 0 && (
              <div className="flex gap-2 rounded-md border border-warning/40 bg-warning/5 p-3">
                <ShieldAlert className="h-4 w-4 text-warning-emphasis mt-0.5 shrink-0" />
                <div className="text-sm">
                  <p className="font-medium">{clinical.length} clinical field(s)</p>
                  <p className="text-muted-foreground">
                    {clinical.map((f) => f.label).join(", ")} — these capture health information.
                    Confirm you intend to collect them and that you have a basis to.
                  </p>
                </div>
              </div>
            )}

            {warnings.length > 0 && (
              <div className="flex gap-2 rounded-md border bg-muted/40 p-3">
                <AlertTriangle className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                <div className="text-sm">
                  <p className="font-medium">Adjustments made to the model's output</p>
                  <ul className="list-disc pl-4 text-muted-foreground mt-1">
                    {warnings.map((w, i) => <li key={i}>{w}</li>)}
                  </ul>
                </div>
              </div>
            )}

            <div className="rounded border">
              <div className="border-b p-2.5">
                <p className="font-medium text-sm">{draft.title}</p>
                {draft.description && <p className="text-xs text-muted-foreground">{draft.description}</p>}
              </div>
              <div className="divide-y">
                {draft.fields.map((f) => (
                  <div key={f.key} className="p-2.5 flex flex-wrap items-baseline gap-2 text-sm">
                    <span className="font-medium">{f.label}</span>
                    {f.required && <Badge variant="outline" className="text-[10px]">required</Badge>}
                    <Badge variant="secondary" className="text-[10px]">{f.type}</Badge>
                    {f.clinical && <Badge variant="destructive" className="text-[10px]">clinical</Badge>}
                    <code className="text-[11px] text-muted-foreground">{f.key}</code>
                    {f.options && <span className="text-xs text-muted-foreground">— {f.options.join(" / ")}</span>}
                  </div>
                ))}
              </div>
            </div>

            <div className="flex gap-2">
              <Button size="sm" disabled={save.isPending} onClick={() => save.mutate(true)}>
                {save.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Check className="h-4 w-4 mr-2" />}
                Approve and publish
              </Button>
              <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate(false)}>
                Save as draft
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setDraft(null); setWarnings([]); }}>
                Discard
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base font-semibold">Forms</CardTitle></CardHeader>
        <CardContent>
          {!forms?.length ? (
            <p className="text-sm text-muted-foreground">No forms yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b text-xs text-muted-foreground">
                  <th className="text-left py-1.5">Title</th><th className="text-left">Kind</th>
                  <th className="text-left">Origin</th><th className="text-right">Responses</th>
                  <th className="text-right">Status</th>
                </tr></thead>
                <tbody>
                  {forms.map((f: any) => (
                    <tr key={f.id} className="border-b last:border-0">
                      <td className="py-1.5">{f.title}</td>
                      <td className="text-xs">{f.form_kind}</td>
                      <td className="text-xs text-muted-foreground">
                        {f.generated_by_ai ? (f.ai_source ?? "AI") : "manual"}
                      </td>
                      <td className="text-right font-mono tabular-nums">
                        {(f.response_count ?? 0) > 0
                          ? <Button size="sm" variant="link" className="h-auto p-0 font-mono" onClick={() => setResponsesOf({ id: f.id, title: f.title })}
                              aria-label={`${f.response_count} responses to ${f.title}`}>{f.response_count}</Button>
                          : 0}
                      </td>
                      <td className="text-right">
                        <Badge variant={f.is_published ? "secondary" : "outline"}>
                          {f.is_published ? "published" : "draft"}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex gap-2 rounded-md border bg-muted/40 p-2.5 mt-3">
            <Info className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
            <p className="text-xs text-muted-foreground">
              A generated form cannot be published without a recorded review — the database enforces it,
              not just this screen. Published forms are filled in from Client Management &gt; Forms, in the
              worker app during a shift, or sent to a participant or family contact through their app.
            </p>
          </div>
        </CardContent>
      </Card>
      {responsesOf && <SurveyResponses survey={responsesOf} onClose={() => setResponsesOf(null)} />}
    </div>
  );
}

/** Every response to one form, newest first, with the client it is about. */
function SurveyResponses({ survey, onClose }: { survey: { id: string; title: string }; onClose: () => void }) {
  const [viewing, setViewing] = useState<ResponseRow | null>(null);
  const q = useQuery({
    queryKey: ["survey-responses", survey.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("form_responses")
        .select("id, survey_id, client_id, shift_id, respondent_kind, submitted_by, employee_id, family_portal_user_id, form_snapshot, answers, submitted_at, client:clients(name)")
        .eq("survey_id", survey.id).order("submitted_at", { ascending: false }).limit(200);
      if (error) throw error;
      return (data ?? []) as Array<ResponseRow & { client: { name: string } | null }>;
    },
  });
  return (
    <>
      <Dialog open={!viewing} onOpenChange={(o) => { if (!o) onClose(); }}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Responses: {survey.title}</DialogTitle></DialogHeader>
          {q.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p>
            : q.isError ? <p className="text-sm text-destructive">Couldn’t load the responses.</p>
            : !q.data?.length ? <p className="text-sm text-muted-foreground">No responses yet.</p>
            : (
              <table className="w-full text-sm">
                <thead><tr className="border-b text-xs text-muted-foreground">
                  <th className="text-left py-1.5">Client</th><th className="text-left">By</th><th className="text-left">When</th><th className="sr-only">View</th>
                </tr></thead>
                <tbody>
                  {q.data.map((r) => (
                    <tr key={r.id} className="border-b last:border-0">
                      <td className="py-1.5">{r.client?.name ?? "—"}</td>
                      <td className="text-xs capitalize">{r.respondent_kind}</td>
                      <td className="text-xs text-muted-foreground">{format(new Date(r.submitted_at), "d MMM yyyy, h:mm a")}</td>
                      <td className="text-right"><Button size="sm" variant="ghost" onClick={() => setViewing(r)}>View</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
        </DialogContent>
      </Dialog>
      <ResponseDialog response={viewing} who={viewing ? respondentName(viewing, {}, []) : ""} onClose={() => setViewing(null)} />
    </>
  );
}
