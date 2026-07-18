import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Loader2, ShieldCheck, X, Sparkles, FileText, Inbox } from "lucide-react";
import { toast } from "sonner";
import { OnboardingAssistant } from "@/components/onboarding/OnboardingAssistant";

// Shape that comes out of ai_extracted_data when CarePlanUpload extracted
// from a PDF/DOCX. Keep this loose; the source is AI output.
interface ExtractedShape {
  client_name?: string;
  ndis_number?: string;
  hcp_level?: number;
  plan_start_date?: string;
  plan_end_date?: string;
  total_budget?: number;
  plan_manager?: string;
  support_coordinator?: string;
  goals?: string[];
  support_categories?: Array<{
    category?: string;
    support_item_number?: string;
    support_item_name?: string;
    unit_price?: number;
    allocated_hours?: number;
    allocated_amount?: number;
  }>;
  notes?: string;
}

interface PendingPlan {
  id: string;
  client_id: string;
  segment: string;
  plan_type: string;
  plan_start_date: string | null;
  plan_end_date: string | null;
  total_budget: number | null;
  notes: string | null;
  ai_extracted_data: ExtractedShape | null;
  extraction_confidence: number | null;
  uploaded_document_path: string | null;
  created_at: string;
  client?: { id: string; name: string } | null;
}

/**
 * Review queue for AI-extracted care plans.
 *
 * Lists rows where review_status = 'pending_review' for the current
 * tenant. Each row expands into a dialog that shows the extracted
 * structured data + (when available) a link to download the source
 * document for cross-checking. Admin clicks Approve or Reject; the
 * RPCs handle the cascade (state flip, downstream event emit, agent
 * memory write on reject).
 *
 * Lives at /client-management → Review Queue (route wiring TBD by the
 * AppLayout owner; this component is route-agnostic).
 */
export default function ClientReviewQueue() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<PendingPlan | null>(null);
  const [rejectionNotes, setRejectionNotes] = useState("");

  const { data: pending = [], isLoading } = useQuery({
    queryKey: ["care_plans_pending_review", tenant?.id],
    queryFn: async () => {
      const { data } = await dbUntyped
        .from("care_plans")
        .select(`
          id, client_id, segment, plan_type, plan_start_date, plan_end_date,
          total_budget, notes, ai_extracted_data, extraction_confidence,
          uploaded_document_path, created_at,
          client:clients!care_plans_client_id_fkey ( id, name )
        `)
        .eq("tenant_id", tenant!.id)
        .eq("review_status", "pending_review")
        .order("created_at", { ascending: false })
        .limit(100);
      return (data ?? []) as unknown as PendingPlan[];
    },
    enabled: !!tenant,
  });

  const approve = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbRpc("approve_pending_care_plan", {
        _care_plan_id: id,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Care plan approved — downstream automations notified.");
      qc.invalidateQueries({ queryKey: ["care_plans_pending_review"] });
      qc.invalidateQueries({ queryKey: ["care_plans"] });
      setSelected(null);
    },
    onError: (e: Error) => toast.error("Approval failed", { description: e.message }),
  });

  const reject = useMutation({
    mutationFn: async ({ id, notes }: { id: string; notes: string }) => {
      const { error } = await dbRpc("reject_pending_care_plan", {
        _care_plan_id: id,
        _notes: notes,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Rejected — feedback saved so the next extraction can learn.");
      qc.invalidateQueries({ queryKey: ["care_plans_pending_review"] });
      setSelected(null);
      setRejectionNotes("");
    },
    onError: (e: Error) => toast.error("Rejection failed", { description: e.message }),
  });

  // Signed-URL helper for the source document.
  const fetchSignedUrl = async (path: string | null): Promise<string | null> => {
    if (!path) return null;
    const { data } = await supabase.storage
      .from("files")
      .createSignedUrl(path, 60 * 10); // 10 minutes
    return data?.signedUrl ?? null;
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (pending.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 flex flex-col items-center gap-2 text-muted-foreground">
          <Inbox className="h-10 w-10" />
          <p className="text-sm">No care plans awaiting review.</p>
          <p className="text-xs">
            AI-extracted plans show up here for admin approval before they go live.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-primary" />
            Care plans awaiting review
          </h2>
          <p className="text-sm text-muted-foreground">
            AI extracted these from uploaded documents. Approve to activate downstream
            automations (rostering, billing, family portal); reject to dismiss and teach
            the model.
          </p>
        </div>
        <Badge variant="secondary">{pending.length} pending</Badge>
      </div>

      <div className="grid gap-2">
        {pending.map((plan) => (
          <Card key={plan.id} className="hover:shadow-sm transition-shadow">
            <CardHeader className="pb-2 flex flex-row items-start justify-between gap-2">
              <div>
                <CardTitle className="text-base flex items-center gap-2">
                  <FileText className="h-4 w-4" />
                  {plan.client?.name ?? "Unknown client"}
                  <Badge variant="outline" className="ml-1 capitalize">
                    {plan.segment}
                  </Badge>
                </CardTitle>
                <CardDescription>
                  Drafted {new Date(plan.created_at).toLocaleDateString("en-AU")}
                  {plan.extraction_confidence != null && (
                    <span className="ml-2">
                      · Confidence {Math.round((plan.extraction_confidence ?? 0) * 100)}%
                    </span>
                  )}
                </CardDescription>
              </div>
              <Dialog
                open={selected?.id === plan.id}
                onOpenChange={(o) => {
                  setSelected(o ? plan : null);
                  setRejectionNotes("");
                }}
              >
                <DialogTrigger asChild>
                  <Button size="sm">Review</Button>
                </DialogTrigger>
                <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
                  <DialogHeader>
                    <DialogTitle>
                      Review extracted {plan.segment === "ndis" ? "NDIS" : "care"} plan
                    </DialogTitle>
                    <DialogDescription>
                      {plan.client?.name ?? "Unknown client"} ·{" "}
                      {plan.plan_start_date} → {plan.plan_end_date}
                    </DialogDescription>
                  </DialogHeader>

                  <ExtractedDetail plan={plan} fetchSignedUrl={fetchSignedUrl} />

                  <div className="mt-3">
                    <OnboardingAssistant
                      kind="client"
                      title="AI onboarding assistant — next steps"
                      context={[
                        "Client/participant onboarding — an AI-extracted care plan is under review (presence only, no PII values):",
                        `- Client name: ${plan.client?.name ? "provided" : "MISSING"}`,
                        `- Segment: ${plan.segment}`,
                        `- Plan dates: ${plan.plan_start_date && plan.plan_end_date ? "provided" : "MISSING"}`,
                        `- Total budget: ${plan.total_budget ? "provided" : "MISSING"}`,
                        `- NDIS number: ${plan.ai_extracted_data?.ndis_number ? "provided" : "MISSING"}`,
                        `- Support categories extracted: ${plan.ai_extracted_data?.support_categories?.length ?? 0}`,
                        `- Goals extracted: ${plan.ai_extracted_data?.goals?.length ?? 0}`,
                        `- Extraction confidence: ${plan.extraction_confidence != null ? Math.round(plan.extraction_confidence * 100) + "%" : "unknown"}`,
                        "Cover: verifying the plan against the source document, recording participant consent, adding contacts, confirming plan-management type, and setting up the service agreement.",
                      ].join("\n")}
                    />
                  </div>

                  <div className="space-y-2 pt-3 border-t">
                    <label className="text-sm font-medium">
                      Notes (required to reject; helps the AI learn)
                    </label>
                    <Textarea
                      value={rejectionNotes}
                      onChange={(e) => setRejectionNotes(e.target.value)}
                      placeholder="e.g. Plan end date was wrong, support items missing pricing..."
                      rows={3}
                    />
                  </div>

                  <DialogFooter className="gap-2 sm:gap-2">
                    <Button
                      variant="outline"
                      onClick={() => reject.mutate({ id: plan.id, notes: rejectionNotes })}
                      disabled={reject.isPending || rejectionNotes.trim().length < 3}
                    >
                      <X className="h-4 w-4 mr-1" />
                      Reject
                    </Button>
                    <Button
                      onClick={() => approve.mutate(plan.id)}
                      disabled={approve.isPending}
                    >
                      <ShieldCheck className="h-4 w-4 mr-1" />
                      Approve & activate
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </CardHeader>
            <CardContent className="pt-0">
              <div className="text-sm text-muted-foreground flex items-center gap-4">
                <span>
                  Budget:{" "}
                  <span className="font-medium text-foreground">
                    ${(plan.total_budget ?? 0).toLocaleString("en-AU")}
                  </span>
                </span>
                <span>
                  Supports:{" "}
                  <span className="font-medium text-foreground">
                    {plan.ai_extracted_data?.support_categories?.length ?? 0}
                  </span>
                </span>
                <span>
                  Goals:{" "}
                  <span className="font-medium text-foreground">
                    {plan.ai_extracted_data?.goals?.length ?? 0}
                  </span>
                </span>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

interface ExtractedDetailProps {
  plan: PendingPlan;
  fetchSignedUrl: (path: string | null) => Promise<string | null>;
}

function ExtractedDetail({ plan, fetchSignedUrl }: ExtractedDetailProps) {
  const [docUrl, setDocUrl] = useState<string | null>(null);
  const extracted = plan.ai_extracted_data;

  return (
    <div className="space-y-3 py-2">
      {plan.uploaded_document_path && (
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
            const url = await fetchSignedUrl(plan.uploaded_document_path);
            if (url) window.open(url, "_blank", "noopener,noreferrer");
            else setDocUrl(null);
          }}
        >
          <FileText className="h-4 w-4 mr-1" />
          Open source document
        </Button>
      )}
      {docUrl === null && plan.uploaded_document_path && (
        <p className="text-xs text-muted-foreground">
          Signed URL expires in 10 min; re-click to refresh.
        </p>
      )}

      {extracted?.goals && extracted.goals.length > 0 && (
        <div>
          <h4 className="text-sm font-medium mb-1">Goals</h4>
          <ul className="list-disc pl-5 text-sm space-y-0.5">
            {extracted.goals.map((g, i) => (
              <li key={i}>{g}</li>
            ))}
          </ul>
        </div>
      )}

      {extracted?.support_categories && extracted.support_categories.length > 0 && (
        <div>
          <h4 className="text-sm font-medium mb-1">Support categories</h4>
          <div className="border rounded-md divide-y">
            {extracted.support_categories.map((cat, i) => (
              <div key={i} className="flex justify-between px-3 py-1.5 text-sm">
                <div>
                  <div className="font-medium">
                    {cat.support_item_name || cat.category || "Support"}
                  </div>
                  {cat.support_item_number && (
                    <div className="text-xs font-mono text-muted-foreground">
                      {cat.support_item_number}
                    </div>
                  )}
                </div>
                <div className="text-right text-sm">
                  {cat.allocated_hours ?? 0}h ·{" "}
                  ${(cat.allocated_amount ?? 0).toLocaleString("en-AU")}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {(extracted?.plan_manager || extracted?.support_coordinator) && (
        <div className="text-sm grid grid-cols-2 gap-2">
          {extracted.plan_manager && (
            <div>
              <span className="text-muted-foreground">Plan manager: </span>
              <span className="font-medium">{extracted.plan_manager}</span>
            </div>
          )}
          {extracted.support_coordinator && (
            <div>
              <span className="text-muted-foreground">Support coordinator: </span>
              <span className="font-medium">{extracted.support_coordinator}</span>
            </div>
          )}
        </div>
      )}

      {plan.notes && (
        <div className="text-sm">
          <span className="text-muted-foreground">Notes: </span>
          <span>{plan.notes}</span>
        </div>
      )}
    </div>
  );
}
