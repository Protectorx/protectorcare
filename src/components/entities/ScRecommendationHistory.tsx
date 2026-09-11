import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loader2, AlertTriangle, ListChecks, Info } from "lucide-react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";

/**
 * A support coordinator's own three-option recommendation history, with what the participant chose.
 *
 * The 3-option rule was enforced at write time and then invisible — there was no way for a
 * coordinator (or an auditor sitting with them) to review what had been offered, whether the
 * conflict disclosure was shown, or which option the participant went with. These are the records
 * that evidence a fair choice, so they need to be readable.
 *
 * A pending recommendation can be closed out here when the participant chose over the phone; the
 * method is stamped `recorded_by_coordinator` so it is never mistaken for a self-service choice.
 */

type Option = { provider_id?: string; name?: string; is_affiliated?: boolean };

type Rec = {
  recommendation_id: string;
  participant_id: string;
  participant_name: string | null;
  service_type: string | null;
  service_category: string | null;
  options: Option[] | null;
  options_count: number | null;
  affiliated_options_count: number | null;
  disclosure_shown: boolean | null;
  options_reasoning: string | null;
  ai_quality_verdict: string | null;
  ai_quality_score: number | string | null;
  selected_provider_id: string | null;
  selected_provider_name: string | null;
  selected_affiliated: boolean | null;
  selected_at: string | null;
  selection_method: string | null;
  created_at: string;
};

const VERDICT_STYLE: Record<string, string> = {
  specific: "bg-success/15 text-success border-success/15",
  generic: "bg-destructive/15 text-destructive border-destructive/15",
  templated: "bg-destructive/15 text-destructive border-destructive/15",
};

export default function ScRecommendationHistory() {
  const qc = useQueryClient();

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["my_sc_recommendations"],
    queryFn: async () => {
      const { data, error } = await dbRpc<Rec[]>("get_my_sc_recommendations");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const record = useMutation({
    mutationFn: async ({ recId, providerId }: { recId: string; providerId: string }) => {
      const { error } = await dbRpc("record_participant_provider_choice", {
        _recommendation_id: recId,
        _provider_id: providerId,
        _method: "recorded_by_coordinator",
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["my_sc_recommendations"] });
      toast.success("Participant's choice recorded.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-destructive flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Couldn't load your recommendations: {(error as Error).message}
        </CardContent>
      </Card>
    );
  }

  if (rows.length === 0) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">
          <ListChecks className="h-5 w-5 mx-auto mb-2 opacity-60" />
          No provider recommendations recorded yet. Use "Recommend providers" on a participant to
          offer them a choice of three or more providers.
        </CardContent>
      </Card>
    );
  }

  const awaiting = rows.filter((r) => !r.selected_provider_id).length;
  const undisclosed = rows.filter((r) => (r.affiliated_options_count ?? 0) > 0 && !r.disclosure_shown).length;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="py-4">
            <p className="text-2xl font-semibold tabular-nums">{rows.length}</p>
            <p className="text-xs text-muted-foreground">Recommendations</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-2xl font-semibold tabular-nums">{awaiting}</p>
            <p className="text-xs text-muted-foreground">Awaiting a choice</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-2xl font-semibold tabular-nums">
              {rows.filter((r) => r.selected_affiliated).length}
            </p>
            <p className="text-xs text-muted-foreground">Chose a related provider</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className={`text-2xl font-semibold tabular-nums ${undisclosed > 0 ? "text-destructive" : ""}`}>
              {undisclosed}
            </p>
            <p className="text-xs text-muted-foreground">Missing disclosure</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Offered</TableHead>
                  <TableHead>Participant</TableHead>
                  <TableHead>Service</TableHead>
                  <TableHead>Options</TableHead>
                  <TableHead>Reasoning</TableHead>
                  <TableHead>Participant chose</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.recommendation_id}>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {format(parseISO(r.created_at), "dd MMM yy")}
                    </TableCell>
                    <TableCell className="text-sm">{r.participant_name || "Participant"}</TableCell>
                    <TableCell className="text-xs">
                      {r.service_type || "—"}
                      {r.service_category && (
                        <span className="block text-[11px] text-muted-foreground">{r.service_category}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {r.options_count ?? 0} offered
                      {(r.affiliated_options_count ?? 0) > 0 && (
                        <span className="block mt-0.5">
                          <Badge
                            variant="outline"
                            className={`text-[10px] ${
                              r.disclosure_shown
                                ? "border-destructive/15 bg-destructive/15 text-destructive"
                                : "border-destructive bg-destructive/15 text-destructive"
                            }`}
                          >
                            <Info className="h-3 w-3 mr-0.5" />
                            {r.affiliated_options_count} related
                            {r.disclosure_shown ? " · disclosed" : " · NOT disclosed"}
                          </Badge>
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs max-w-[220px]">
                      {r.ai_quality_verdict ? (
                        <Badge variant="outline" className={`text-[10px] capitalize ${VERDICT_STYLE[r.ai_quality_verdict] ?? ""}`}>
                          {r.ai_quality_verdict}
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">not checked</span>
                      )}
                      {r.options_reasoning && (
                        <span className="block text-[11px] text-muted-foreground truncate mt-0.5">
                          {r.options_reasoning}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {r.selected_provider_id ? (
                        <>
                          <span className="font-medium">{r.selected_provider_name || "Provider"}</span>
                          {r.selected_affiliated && (
                            <Badge variant="outline" className="ml-1 text-[10px] border-destructive bg-destructive/15 text-destructive">
                              related
                            </Badge>
                          )}
                          <span className="block text-[11px] text-muted-foreground">
                            {r.selected_at ? format(parseISO(r.selected_at), "dd MMM yy") : ""}
                            {r.selection_method === "participant_portal"
                              ? " · chosen by participant"
                              : " · recorded by coordinator"}
                          </span>
                        </>
                      ) : (
                        <div className="space-y-1">
                          <span className="text-muted-foreground block">
                            Awaiting their choice — record it if they told you by phone:
                          </span>
                          <div className="flex flex-wrap gap-1">
                            {(r.options ?? [])
                              .filter((o) => o.provider_id)
                              .map((o) => (
                                <Button
                                  key={o.provider_id}
                                  size="sm"
                                  variant="outline"
                                  className="h-6 text-[11px] px-2"
                                  disabled={record.isPending}
                                  onClick={() =>
                                    record.mutate({
                                      recId: r.recommendation_id,
                                      providerId: o.provider_id as string,
                                    })
                                  }
                                >
                                  {o.name || "Provider"}
                                  {o.is_affiliated ? " (related)" : ""}
                                </Button>
                              ))}
                          </div>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <p className="text-[11px] text-muted-foreground">
        Participants choose in their own portal. A choice you record here is stamped as recorded by a
        coordinator, so it is never mistaken for the participant's own selection — and it can only be
        one of the options that were actually offered.
        {undisclosed > 0 &&
          " Recommendations marked NOT disclosed are a reportable conflict-of-interest gap."}
      </p>
    </div>
  );
}
