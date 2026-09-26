import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { WorkspaceCard } from "@/components/workspace/primitives";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import AiConnection from "@/pages/AiConnection";
import { ACCOUNTING_PROVIDERS, useAccountingStatus } from "@/hooks/use-subcontractor-workspace";
import { SubcontractorShell } from "./SubcontractorShell";

// API / MCP connections: bring-your-own Claude / ChatGPT / MCP endpoint (the shared AI connection
// settings, opened in place — it isn't plan-gated for subcontractors) plus a pointer to the
// accounting integrations.
export default function SubApi() {
  const navigate = useNavigate();
  const { hasRole } = useAuth();
  const [managing, setManaging] = useState(false);
  const ai = useQuery({
    queryKey: ["ai-connection-status"],
    queryFn: async () => {
      const { data, error } = await dbRpc<{ connected: boolean; provider?: string }>("ai_connection_status");
      if (error) throw new Error(error.message);
      return data ?? { connected: false };
    },
  });
  const accounting = useAccountingStatus();
  const connectedAccounting = ACCOUNTING_PROVIDERS.filter((p) => (accounting.data ?? []).some((s) => s.provider === p.id && s.connected));
  const aiConnected = !!ai.data?.connected;
  const canManage = hasRole("company_admin") || hasRole("platform_admin");

  return (
    <SubcontractorShell
      title="API / MCP connections"
      description="Connect your own AI (Claude/ChatGPT via MCP or API keys) and accounting software — free for subcontractors."
    >
      <div className="flex flex-col gap-3">
        <WorkspaceCard
          kicker="AI"
          title="Connect your API/MCP"
          meta={`Bring your own Claude or ChatGPT — assisted notes, invoicing checks and reminders run through your connection. ${canManage ? "" : "Your organisation’s owner manages this connection."}`}
          tag={ai.isLoading ? "Checking…" : aiConnected ? "Connected" : "Not connected"}
          tone={aiConnected ? "accent" : "neutral"}
          actions={canManage ? (
            <Button className="min-h-[42px]" variant={aiConnected ? "outline" : "default"} onClick={() => setManaging(true)}>
              {aiConnected ? "Manage or disconnect" : "Connect"}
            </Button>
          ) : undefined}
        />
        <WorkspaceCard
          kicker="Accounting"
          title="Xero · QuickBooks · MYOB"
          meta={`Managed under Finance → Accounting integrations. ${connectedAccounting.length ? `${connectedAccounting.map((p) => p.kicker).join(", ")} currently connected.` : "None connected yet."}`}
          tag={`${connectedAccounting.length} connected`}
          tone="neutral"
          actions={<Button variant="outline" className="min-h-[42px]" onClick={() => navigate("/provider-portal/accounting")}>Open Accounting integrations</Button>}
        />
      </div>

      <Dialog open={managing} onOpenChange={(o) => { setManaging(o); if (!o) void ai.refetch(); }}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <AiConnection />
        </DialogContent>
      </Dialog>
    </SubcontractorShell>
  );
}
