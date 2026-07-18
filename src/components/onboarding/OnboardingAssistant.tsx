import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Sparkles, Loader2 } from "lucide-react";

/**
 * F4 — AI-assisted onboarding. Given the current onboarding state (context), asks the AI
 * for a short, friendly checklist of the next steps + anything missing. Works for both
 * client/participant onboarding and subcontractor-employee onboarding. Uses the ai-assistant
 * edge function (currently backed by Ollama).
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

  const subject = kind === "client"
    ? "an NDIS participant / client"
    : "a subcontractor's support worker (employee) joining under the PRTCAS umbrella";

  const run = async () => {
    setLoading(true);
    setError(false);
    try {
      const { data, error } = await supabase.functions.invoke("ai-assistant", {
        body: {
          mode: "chat",
          message: `You are helping Protector & Care staff onboard ${subject}. Based on the current onboarding state below, give a short, friendly, numbered checklist of the NEXT steps to complete onboarding — call out anything missing or incomplete and exactly what to do about it. Be practical and specific to Australian NDIS/care requirements. Under 180 words, plain markdown.`,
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
        <Button size="sm" variant="outline" onClick={run} disabled={loading}>
          {guidance ? "Refresh guidance" : "Get guidance"}
        </Button>
      </CardContent>
    </Card>
  );
}
