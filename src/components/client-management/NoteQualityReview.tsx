import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, Brain, Inbox, Sparkles, Check, X } from "lucide-react";
import { toast } from "sonner";
import { getAiStats, buildCorrectionHint, recordAiFeedback, type AiFlowStats } from "@/lib/ai-learning";
import { formatDate } from "@/lib/display-format";

const FLOW = "note_quality";

/**
 * Best-effort human reason out of a supabase.functions.invoke error. FunctionsHttpError
 * puts the real failure in `context` (the Response body); `message` is only ever the
 * generic "Edge Function returned a non-2xx status code".
 */
async function describeFunctionError(error: unknown, fallback: string): Promise<string> {
  const err = error as { message?: string; context?: { text?: () => Promise<string> } } | null;
  let detail = err?.message || fallback;
  const ctx = err?.context;
  if (ctx && typeof ctx.text === "function") {
    try {
      const body = await ctx.text();
      if (body) {
        try {
          const parsed = JSON.parse(body);
          detail = parsed?.error || parsed?.message || body;
        } catch {
          detail = body;
        }
      }
    } catch { /* keep the message we already have */ }
  }
  return String(detail).slice(0, 300);
}

/**
 * Pull {score, feedback} out of whatever the scorer returned. The model is asked for raw
 * JSON but may still fence it in ```json, so: strip a fence, JSON.parse, and only then fall
 * back to a regex scrape.
 */
function parseScorerReply(text: string): { score: number; feedback: string } | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced ? fenced[1] : null, text, text.match(/\{[\s\S]*\}/)?.[0] ?? null]
    .filter((c): c is string => !!c)
    .map((c) => c.trim());

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      const raw = Number(parsed?.score);
      if (Number.isFinite(raw)) {
        return {
          score: raw,
          feedback: typeof parsed?.feedback === "string" ? parsed.feedback : "",
        };
      }
    } catch { /* try the next candidate, then the regex */ }
  }

  const scoreMatch = text.match(/"score"\s*:\s*(\d+)/);
  if (!scoreMatch) return null;
  const fbMatch = text.match(/"feedback"\s*:\s*"([^"]*)"/);
  return { score: parseInt(scoreMatch[1], 10), feedback: fbMatch ? fbMatch[1] : "" };
}

interface NoteRow {
  id: string;
  client_id: string;
  content: string;
  note_type: string | null;
  created_at: string;
  ai_quality_score: number | null;
  ai_quality_feedback: string | null;
  client?: { name: string } | null;
}

/**
 * Supervisor note-quality review — the genuine human verdict that trains the note-quality AI.
 * For each unreviewed note the supervisor scores it with the AI (same rubric as the shift wizard,
 * now with past corrections folded into the prompt), reads the score + feedback, then marks whether
 * the AI got it right. That verdict feeds the 'note_quality' learning flow so scoring calibrates to
 * this organisation's standards over time.
 */
export default function NoteQualityReview() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [scoring, setScoring] = useState<Record<string, boolean>>({});
  const [scores, setScores] = useState<Record<string, { score: number; feedback: string }>>({});
  const [overrideFor, setOverrideFor] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const { data: stats } = useQuery({
    queryKey: ["ai_stats_note_quality", tenant?.id],
    queryFn: async (): Promise<AiFlowStats | null> => getAiStats(FLOW),
    enabled: !!tenant,
  });

  const { data: notes = [], isLoading } = useQuery({
    queryKey: ["note_quality_unreviewed", tenant?.id],
    queryFn: async (): Promise<NoteRow[]> => {
      const { data, error } = await dbUntyped
        .from("client_notes")
        .select("id, client_id, content, note_type, created_at, ai_quality_score, ai_quality_feedback, client:clients!client_notes_client_id_fkey ( name )")
        .eq("tenant_id", tenant!.id)
        .is("quality_reviewed_at", null)
        .not("content", "is", null)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return ((data ?? []) as unknown as NoteRow[]).filter((n) => (n.content ?? "").trim().length >= 50);
    },
    enabled: !!tenant,
  });

  const scoreNote = async (note: NoteRow) => {
    setScoring((s) => ({ ...s, [note.id]: true }));
    try {
      const hint = buildCorrectionHint(await getAiStats(FLOW), "supervisor corrections on note scoring");
      // Single-message + mode call, NOT a messages array. The old shape sent the scoring
      // instruction as a system message — which ai-assistant deliberately DROPS (callers don't
      // own the system prompt) — and the messages-array shape forced an SSE stream this client
      // couldn't parse. Every note therefore scored 0, and reviewer verdicts on that fabricated
      // 0 poisoned the learning ledger. The instruction now lives server-side (mode
      // "note_quality"); the correction hint travels in the message body, capped so a long
      // hint can never push the payload over the function's 8,000-char limit.
      const { data, error } = await supabase.functions.invoke("ai-assistant", {
        body: {
          mode: "note_quality",
          message: `${note.content}\n\n${hint}`.slice(0, 7900),
        },
      });
      if (error) throw new Error(await describeFunctionError(error, "The scorer could not be reached"));
      // data.reply is ALREADY a string. JSON.stringify'ing it wrapped the JSON in quotes and
      // escaped every inner quote, so `"score":` never matched and every note failed to score.
      const payload = data as { reply?: unknown } | string | null;
      const text = typeof payload === "string"
        ? payload
        : typeof payload?.reply === "string"
          ? payload.reply
          : JSON.stringify(payload?.reply ?? payload ?? "");
      const parsed = parseScorerReply(text);
      if (!parsed) throw new Error("The scorer returned no score");
      const score = Math.min(100, Math.max(0, Math.round(parsed.score)));
      setScores((s) => ({ ...s, [note.id]: { score, feedback: parsed.feedback } }));
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : "Couldn't score this note — try again.");
    } finally {
      setScoring((s) => ({ ...s, [note.id]: false }));
    }
  };

  const submitVerdict = useMutation({
    mutationFn: async ({ note, verdict, note_reason }: { note: NoteRow; verdict: "agree" | "override"; note_reason?: string }) => {
      const scored = scores[note.id];
      if (!scored) throw new Error("Score the note first");
      // Persist the review on the note so it drops out of the queue.
      await dbUntyped.from("client_notes").update({
        ai_quality_score: scored.score,
        ai_quality_feedback: scored.feedback,
        quality_verdict: verdict,
        quality_reviewed_by: user?.id ?? null,
        quality_reviewed_at: new Date().toISOString(),
      }).eq("id", note.id).eq("tenant_id", tenant!.id);
      // Learning signal: agree => the AI score was right; override => it was wrong, with a reason.
      await recordAiFeedback(
        FLOW,
        verdict === "agree" ? "approved" : "rejected",
        { confidence: scored.score / 100, notes: note_reason, refId: note.id },
      );
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["note_quality_unreviewed"] });
      qc.invalidateQueries({ queryKey: ["ai_stats_note_quality"] });
      setOverrideFor(null);
      setReason("");
      toast.success("Verdict recorded — the scorer learns from this.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold flex items-center gap-2">
          <Brain className="h-5 w-5 text-primary" /> Note quality review
        </h2>
        <p className="text-sm text-muted-foreground">
          Score a note with the AI, then confirm whether the AI got it right. Your verdict trains the
          scorer to your organisation's standards.
        </p>
        <AccuracyLine stats={stats ?? null} />
      </div>

      {isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : notes.length === 0 ? (
        <Card><CardContent className="py-12 flex flex-col items-center gap-2 text-muted-foreground">
          <Inbox className="h-10 w-10" /><p className="text-sm">No notes awaiting quality review.</p>
        </CardContent></Card>
      ) : (
        <div className="grid gap-2">
          {notes.map((note) => {
            const scored = scores[note.id];
            const busy = scoring[note.id];
            return (
              <Card key={note.id}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center justify-between gap-2">
                    <span>{note.client?.name ?? "Client"} · <span className="text-muted-foreground capitalize">{note.note_type ?? "note"}</span></span>
                    <span className="text-xs font-normal text-muted-foreground">{formatDate(note.created_at)}</span>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  <p className="text-sm whitespace-pre-wrap">{note.content}</p>

                  {!scored ? (
                    <Button size="sm" variant="outline" onClick={() => scoreNote(note)} disabled={busy}>
                      {busy ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 mr-1" />}
                      Score with AI
                    </Button>
                  ) : (
                    <div className="space-y-2 rounded-md border border-border bg-secondary/30 p-3">
                      <div className="flex items-center gap-2 text-sm">
                        <Badge variant={scored.score >= 60 ? "default" : scored.score >= 40 ? "secondary" : "destructive"}>
                          AI score {scored.score}/100
                        </Badge>
                        {scored.feedback && <span className="text-xs text-muted-foreground">{scored.feedback}</span>}
                      </div>
                      <p className="text-xs text-muted-foreground">Did the AI judge this note fairly?</p>
                      <div className="flex gap-2">
                        <Button size="sm" onClick={() => submitVerdict.mutate({ note, verdict: "agree" })} disabled={submitVerdict.isPending}>
                          <Check className="h-3.5 w-3.5 mr-1" /> AI got it right
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setOverrideFor(note.id)} disabled={submitVerdict.isPending}>
                          <X className="h-3.5 w-3.5 mr-1" /> AI was wrong
                        </Button>
                      </div>
                      {overrideFor === note.id && (
                        <div className="space-y-2 pt-1">
                          <Textarea
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="What did the AI get wrong? (too harsh / too lenient / missed context) — fed back into future scoring"
                            rows={2}
                          />
                          <Button
                            size="sm"
                            onClick={() => submitVerdict.mutate({ note, verdict: "override", note_reason: reason.trim() || "AI score was wrong" })}
                            disabled={submitVerdict.isPending}
                          >
                            Send correction
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

function AccuracyLine({ stats }: { stats: AiFlowStats | null }) {
  if (!stats || stats.samples === 0) {
    return <p className="mt-1 text-xs text-muted-foreground">Scorer accuracy: learning — your verdicts calibrate it to your standards.</p>;
  }
  const pct = stats.approval_rate != null ? Math.round(stats.approval_rate * 100) : 0;
  return (
    <p className={`mt-1 text-xs ${stats.is_trained ? "text-success" : "text-muted-foreground"}`}>
      Scorer matches supervisors <span className="font-medium">{pct}%</span> of the time over {stats.samples} review{stats.samples === 1 ? "" : "s"}.
      {stats.is_trained ? " Well-calibrated." : ""}
    </p>
  );
}
