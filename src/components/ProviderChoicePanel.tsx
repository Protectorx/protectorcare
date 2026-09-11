import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Loader2, ListChecks, AlertTriangle, CheckCircle2, Info } from "lucide-react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";

/**
 * The participant's side of the NDIS three-option rule.
 *
 * The platform already forced a support coordinator to offer at least three distinct providers and
 * to disclose any that Protector & Care is related to. What it never recorded was which one the
 * participant actually picked — so the file proved a fair choice was OFFERED and nothing about
 * whether it was FREELY MADE, which is the evidence an audit actually asks for.
 *
 * This is the participant making that choice themselves. A coordinator can still record a choice made
 * over the phone, and the method is stamped either way so the two are never confused.
 */

type Option = { provider_id?: string; name?: string; is_affiliated?: boolean; note?: string };

type Choice = {
  recommendation_id: string;
  service_type: string | null;
  service_category: string | null;
  options: Option[] | null;
  options_reasoning: string | null;
  affiliated_options_count: number | null;
  disclosure_shown: boolean | null;
  created_at: string;
  selected_provider_id: string | null;
  selected_at: string | null;
  selection_method: string | null;
  coordinator_entity: string | null;
};

const METHOD_LABEL: Record<string, string> = {
  participant_portal: "You chose this here",
  recorded_by_coordinator: "Recorded by your coordinator",
};

export default function ProviderChoicePanel() {
  const qc = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);

  const { data: choices = [], isLoading, error } = useQuery({
    queryKey: ["my_provider_choices"],
    queryFn: async () => {
      const { data, error } = await dbRpc<Choice[]>("get_my_provider_choices");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const choose = useMutation({
    mutationFn: async ({ recId, providerId }: { recId: string; providerId: string }) => {
      const { error } = await dbRpc("record_participant_provider_choice", {
        _recommendation_id: recId,
        _provider_id: providerId,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["my_provider_choices"] });
      setPending(null);
      toast.success("Your choice has been recorded.");
    },
    onError: (e: Error) => {
      setPending(null);
      toast.error(e.message);
    },
  });

  if (isLoading) {
    return (
      <div className="flex justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-destructive flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Couldn't load your provider options: {(error as Error).message}
        </CardContent>
      </Card>
    );
  }

  // Nothing offered yet — don't show an empty card to a participant with no coordinator.
  if (choices.length === 0) return null;

  const open = choices.filter((c) => !c.selected_provider_id);
  const decided = choices.filter((c) => c.selected_provider_id);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <ListChecks className="h-4 w-4" /> Choose your provider
          {open.length > 0 && <Badge variant="secondary">{open.length} to choose</Badge>}
        </CardTitle>
        <CardDescription>
          Your support coordinator must offer you at least three options. The choice is always yours.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {open.map((c) => (
          <div key={c.recommendation_id} className="rounded-lg border p-3 space-y-2">
            <div className="flex items-start justify-between gap-2 flex-wrap">
              <div>
                <p className="text-sm font-medium">{c.service_type || "Support"}</p>
                <p className="text-[11px] text-muted-foreground">
                  Offered {format(parseISO(c.created_at), "dd MMM yyyy")}
                  {c.coordinator_entity ? ` by ${c.coordinator_entity}` : ""}
                </p>
              </div>
              {(c.affiliated_options_count ?? 0) > 0 && (
                <Badge variant="outline" className="border-warning bg-warning/15 text-warning-emphasis text-[10px]">
                  <Info className="h-3 w-3 mr-1" />
                  Includes a provider related to Protector &amp; Care
                </Badge>
              )}
            </div>

            {c.options_reasoning && (
              <p className="text-xs text-muted-foreground">{c.options_reasoning}</p>
            )}

            <div className="space-y-1.5">
              {(c.options ?? []).map((o, i) => (
                <div
                  key={o.provider_id ?? i}
                  className="flex items-center justify-between gap-3 rounded-md border px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{o.name || "Provider"}</p>
                    {o.is_affiliated && (
                      <p className="text-[11px] text-warning-emphasis">
                        Related to Protector &amp; Care — you are free to choose any option
                      </p>
                    )}
                    {o.note && <p className="text-[11px] text-muted-foreground">{o.note}</p>}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    disabled={!o.provider_id || choose.isPending}
                    onClick={() => {
                      if (!o.provider_id) return;
                      setPending(c.recommendation_id + o.provider_id);
                      choose.mutate({ recId: c.recommendation_id, providerId: o.provider_id });
                    }}
                  >
                    {pending === c.recommendation_id + (o.provider_id ?? "") && choose.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      "Choose"
                    )}
                  </Button>
                </div>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">
              Not sure? Talk to your coordinator first — nothing is locked in until you choose.
            </p>
          </div>
        ))}

        {decided.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Your past choices
            </p>
            {decided.map((c) => {
              const picked = (c.options ?? []).find((o) => o.provider_id === c.selected_provider_id);
              return (
                <div
                  key={c.recommendation_id}
                  className="flex items-center justify-between gap-3 text-sm border-b border-border/50 pb-1.5 last:border-0"
                >
                  <div className="min-w-0">
                    <p className="truncate">
                      <span className="font-medium">{picked?.name || "Provider"}</span>
                      <span className="text-muted-foreground"> for {c.service_type || "support"}</span>
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {c.selected_at ? format(parseISO(c.selected_at), "dd MMM yyyy") : ""}
                      {c.selection_method ? ` · ${METHOD_LABEL[c.selection_method] ?? c.selection_method}` : ""}
                    </p>
                  </div>
                  <CheckCircle2 className="h-4 w-4 text-success shrink-0" />
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
