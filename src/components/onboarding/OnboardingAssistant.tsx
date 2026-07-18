import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Sparkles, Loader2, ThumbsUp, ThumbsDown } from "lucide-react";
import { toast } from "sonner";
import { getAiStats, buildCorrectionHint, recordAiFeedback } from "@/lib/ai-learning";

/**
 * F4 — AI-assisted onboarding. Given the current onboarding state (context), asks the AI
 * for a short, friendly checklist of the next steps + anything missing. Works for both
 * client/participant onboarding and subcontractor-employee onboarding. Uses the ai-assistant
 * edge function (currently backed by Ollama).
 *
 * Plugged into the shared AI learning loop (src/lib/ai-learning.ts): past reviewer corrections
 * are fed back into the prompt, and the 👍/👎 verdict is recorded so the guidance gets better.
 */
export function OnboardingAssistant({
  kind,
  context,
  title,
}: {
  kind: "client" | "worker";
  context: string;
  title?: string;
}) {
  const [loading, setLoading] = useState(false);
  const [guidance, setGuidance] = useState("");
  const [error, setError] = useState(false);
  const [verdict, setVerdict] = useState<null | "up" | "down">(null);
  const [showReason, setShowReason] = useState(false);
  const [reason, setReason] = useState("");

  const flow = `onboarding_${kind}`; // onboarding_client | onboarding_worker

  const subject = kind === "client"
    ? "an NDIS participant / client"
    : "a subcontractor's support worker (employee) joining under the PRTCAS umbrella";

  const run = async () => {
    setLoading(true);
    setError(false);
    setVerdict(null);
    setShowReason(false);
    setReason("");
    try {
      // In-context learning: fold recent "this guidance was off" corrections into the prompt.
      const correctionHint = buildCorrectionHint(
        await getAiStats(flow),
        `past corrections on ${kind} onboarding guidance`,
      );
      const { data, error } = await supabase.functions.invoke("ai-assistant", {
        body: {
          mode: "chat",
          message: `You are helping Protector & Care staff onboard ${subject}. Based on the current onboarding state below, give a short, friendly, numbered checklist of the NEXT steps to complete onboarding — call out anything missing or incomplete and exactly what to do about it. Be practical and specific to Australian NDIS/care requirements. Under 180 words, plain markdown.${correctionHint}`,
          context,
        },
      });
      if (error) throw error;
      const reply = String(data?.reply || "").trim();
      setGuidance(reply || "No guidance returned — try again.");
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  };

  const thumbsUp = async () => {
    setVerdict("up");
    await recordAiFeedback(flow, "approved");
    toast.success("Thanks — the assistant learns from this.");
  };

  const thumbsDown = () => {
    setVerdict("down");
    setShowReason(true);
  };

  const submitReason = async () => {
    await recordAiFeedback(flow, "rejected", { notes: reason.trim() || "marked unhelpful" });
    setShowReason(false);
    toast.success("Thanks — that correction will improve the next suggestion.");
  };

  return (
    <Card className="border-primary/30">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-primary" /> {title || "AI onboarding assistant"}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {!guidance && !loading && (
          <p className="text-xs text-muted-foreground">Get AI-guided next steps for this onboarding.</p>
        )}
        {loading && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Thinking…
          </div>
        )}
        {error && <p className="text-sm text-destructive">Couldn't get guidance right now. Please try again.</p>}
        {guidance && <div className="whitespace-pre-wrap text-sm text-muted-foreground">{guidance}</div>}

        {guidance && !loading && (
          <div className="flex items-center gap-2 border-t pt-2">
            <span className="text-xs text-muted-foreground">Was this helpful?</span>
            <Button
              size="sm" variant={verdict === "up" ? "default" : "outline"}
              className="h-7 px-2" onClick={thumbsUp} disabled={verdict !== null}
            >
              <ThumbsUp className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm" variant={verdict === "down" ? "default" : "outline"}
              className="h-7 px-2" onClick={thumbsDown} disabled={verdict === "up"}
            >
              <ThumbsDown className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}

        {showReason && (
          <div className="space-y-2">
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="What was wrong or missing? (fed back into the next suggestion)"
              rows={2}
            />
            <Button size="sm" onClick={submitReason}>Send correction</Button>
          </div>
        )}

        <Button size="sm" variant="outline" onClick={run} disabled={loading}>
          {guidance ? "Refresh guidance" : "Get guidance"}
        </Button>
      </CardContent>
    </Card>
  );
}
