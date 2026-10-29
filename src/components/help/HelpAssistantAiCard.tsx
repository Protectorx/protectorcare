import { Bot, Loader2, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { MODULE_REGISTRY } from "@/lib/modules";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HELP_STATUS_ROLES, describeHelpStatus } from "@/lib/help/ai-model";
import { useHelpStatus } from "@/lib/help/use-help-status";
import { helpPersonasFor } from "@/lib/help/personas";
import { screensFor } from "@/lib/help/screens";

/**
 * Settings → Profile: what the help assistant's AI actually runs on for this person, as ai-assistant's
 * help_status reports it (the same code path the real calls use) — never a guess made in the browser.
 * If the check fails the card says so. Read-only for everyone; the organisation's own AI is set up by a
 * company admin under AI connection.
 */
export function HelpAssistantAiCard({ canManageAi }: { canManageAi: boolean }) {
  const { roles } = useAuth();
  const { isModuleEnabled, isLoading: modulesLoading, error: modulesError } = useTenantModules();
  // help_status answers organisation staff (and auditors); nobody else uses the assistant from Settings.
  const applies = roles.some((r) => HELP_STATUS_ROLES.includes(r));
  const status = useHelpStatus(applies);
  if (!applies) return null;

  // Written answers also need captured screens of this person's own pages (the browser's half).
  const enabledModules = modulesLoading || modulesError ? null : MODULE_REGISTRY.map((m) => m.id).filter((id) => isModuleEnabled(id));
  const personas = helpPersonasFor({ pathname: "/settings", roles, hasTenant: true, entityTypes: [] });
  const screensCaptured = personas.some((p) => screensFor({ persona: p, roles, enabledModules }).length > 0);
  const view = status.isSuccess ? describeHelpStatus(status.data, screensCaptured) : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Bot className="h-4 w-4" /> Help assistant AI
          {view && (view.anyOn ? <Badge className="ml-1">AI in use</Badge> : <Badge variant="outline" className="ml-1">AI not in use</Badge>)}
        </CardTitle>
        <CardDescription>
          {/* Written answers are only described once there are screens to write them from (never while the library is empty). */}
          {screensCaptured ? (
            <>
              The help assistant (the ? button) answers from built-in guides first. AI is only asked when no guide matches your
              words: to pick the closest guides (it sees the guide list and your question), or to pick the buttons and fields to use
              from screenshots of this app, which the app then writes out as steps (it sees those screens' titles and button
              labels, your question, and your last two questions in the same conversation).
            </>
          ) : (
            <>
              The help assistant (the ? button) answers from built-in guides. AI is only asked when no guide matches your words, to
              pick the closest guides (it sees the guide list and your question).
            </>
          )}{" "}
          Emails, phone, ID and account numbers and dates are removed from questions before the AI sees them, and it never sees
          your organisation's records.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {status.isLoading ? (
          <p className="inline-flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Checking what the help assistant runs on…</p>
        ) : status.isError ? (
          <div role="alert" className="space-y-1.5">
            <p className="text-destructive">Couldn't check which AI the help assistant uses: {(status.error as Error).message}.</p>
            <Button type="button" size="sm" variant="outline" disabled={status.isFetching} onClick={() => void status.refetch()}>
              <RefreshCw className={`mr-1 h-3.5 w-3.5 ${status.isFetching ? "animate-spin" : ""}`} /> Try again
            </Button>
          </div>
        ) : view && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted-foreground">AI used</dt>
            <dd>{view.ai}</dd>
            <dt className="text-muted-foreground">Model</dt>
            <dd className="break-all">{view.model}</dd>
            <dt className="text-muted-foreground">Written answers</dt>
            <dd>{view.written.text}</dd>
            <dt className="text-muted-foreground">Guide picker</dt>
            <dd>{view.picker.text}</dd>
          </dl>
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
