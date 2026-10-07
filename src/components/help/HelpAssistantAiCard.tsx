import { useQuery } from "@tanstack/react-query";
import { Bot, Loader2 } from "lucide-react";
import { Link } from "react-router-dom";
import { dbRpc } from "@/integrations/supabase/db";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { describeHelpAssistantAi, type AiConnectionStatus } from "@/lib/help/ai-model";

/**
 * Settings → Profile: which AI the help assistant's "AI answers" use. Read-only for everyone; the
 * organisation's own AI is set up by a company admin under AI connection.
 */
export function HelpAssistantAiCard({ canManageAi }: { canManageAi: boolean }) {
  const { isModuleEnabled, isLoading: modulesLoading } = useTenantModules();
  const status = useQuery({
    queryKey: ["ai-connection-status"],
    queryFn: async () => {
      const { data, error } = await dbRpc<AiConnectionStatus>("ai_connection_status");
      if (error) throw new Error(error.message);
      return (data ?? { connected: false }) as AiConnectionStatus;
    },
  });
  const aiOn = !modulesLoading && isModuleEnabled("ai");
  const ai = status.isSuccess ? describeHelpAssistantAi(status.data) : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Bot className="h-4 w-4" /> Help assistant AI
          {!modulesLoading && (aiOn ? <Badge className="ml-1">AI answers on</Badge> : <Badge variant="outline" className="ml-1">AI answers off</Badge>)}
        </CardTitle>
        <CardDescription>
          The help assistant (the ? button) searches the built-in guides. With AI answers on, an AI model picks the guides that match your
          question. It only sees the guide list and your question with emails and numbers removed — never your organisation's records.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {status.isLoading ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : status.isError ? (
          <p role="alert" className="text-destructive">Couldn't check which AI is used: {(status.error as Error).message}</p>
        ) : ai && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted-foreground">AI used</dt>
            <dd>{ai.source === "organisation" ? `Your organisation's own AI connection — ${ai.provider}` : ai.provider}</dd>
            <dt className="text-muted-foreground">Model</dt>
            <dd className="break-all">{ai.model}</dd>
          </dl>
        )}
        {!modulesLoading && !aiOn && (
          <p className="text-xs text-muted-foreground">AI answers are switched off for your organisation (the AI Assistant module). The guide search still works.</p>
        )}
        <p className="text-xs text-muted-foreground">
          {canManageAi
            ? <>To run it on your own AI account instead, set up <Link className="underline" to="/settings/ai-connection">AI connection</Link>.</>
            : "A company admin can switch it to your organisation's own AI account under AI connection."}
        </p>
      </CardContent>
    </Card>
  );
}
