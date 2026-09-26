import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { toast } from "sonner";
import { Eye, Loader2, ShieldAlert, Download } from "lucide-react";
import { exportAuditorCsv } from "@/components/auditor/auditor-export";

type ClientRow = { id: string; name: string; segment: string | null; status: string | null };
type Consent = {
  consent_type: string; share_with_kind: string | null; share_with_name: string | null; scope: unknown;
  purpose: string | null; granted_at: string | null; expires_at: string | null; revoked_at: string | null;
};
type ParticipantRecord = {
  id: string; name: string; preferred_name: string | null; segment: string | null; status: string | null;
  ndis_number_mask: string | null; plan_management_type: string | null; support_level: string | null;
  created_at: string; active_consents: number; consents: Consent[]; bypass_logged_at: string;
};

function fmtDate(v: string | null) {
  return v ? new Date(v).toLocaleDateString("en-AU") : "—";
}
function consentState(c: Consent): string {
  if (c.revoked_at) return "Revoked";
  if (c.expires_at && new Date(c.expires_at) < new Date()) return "Expired";
  return "Active";
}
function scopeText(s: unknown): string {
  if (Array.isArray(s)) return s.join(", ");
  if (s == null) return "—";
  return typeof s === "string" ? s : JSON.stringify(s);
}

/**
 * Clients: All (read-only). Opening a participant record bypasses consent gating for the Tier 1
 * auditor, and the server writes an 'auditor_consent_bypass' audit entry for every open.
 */
export function AuditorParticipantsTab({ tenantId }: { tenantId: string }) {
  const [filter, setFilter] = useState("");
  const [record, setRecord] = useState<ParticipantRecord | null>(null);

  const { data: clients = [], isLoading, error } = useQuery({
    queryKey: ["auditor-participants", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("clients")
        .select("id, name, segment, status")
        .eq("tenant_id", tenantId)
        .order("name")
        .limit(1000);
      if (error) throw error;
      return (data ?? []) as ClientRow[];
    },
  });

  const openMutation = useMutation({
    mutationFn: async (clientId: string) => {
      const { data, error } = await dbRpc<ParticipantRecord>("auditor_open_participant", { _client_id: clientId });
      if (error) throw new Error(error.message);
      if (!data) throw new Error("Participant not found");
      return data;
    },
    onSuccess: (d) => setRecord(d),
    onError: (e: Error) => toast.error(e.message),
  });

  const exportRecord = async () => {
    if (!record) return;
    try {
      await exportAuditorCsv(
        "participant_record", "participant-consents",
        ["Participant", "Consent type", "Shared with", "Scope", "Purpose", "Granted", "Expires", "State"],
        record.consents.map((c) => [
          record.name, c.consent_type, [c.share_with_kind, c.share_with_name].filter(Boolean).join(" · "),
          scopeText(c.scope), c.purpose ?? "", c.granted_at ?? "", c.expires_at ?? "", consentState(c),
        ]),
      );
      toast.success("Export prepared — watermarked and recorded in the audit log");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    }
  };

  const q = filter.trim().toLowerCase();
  const shown = q ? clients.filter((c) => c.name?.toLowerCase().includes(q)) : clients;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Participants</CardTitle>
        <CardDescription>
          All participants, read-only. Consent gates are bypassed for Tier 1 audit — every record you open is logged.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter by name" className="max-w-xs" />
        {isLoading ? (
          <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : error ? (
          <p className="text-sm text-destructive text-center py-6">Couldn't load participants. Refresh to retry.</p>
        ) : (
          <div className="overflow-x-auto border rounded-md">
            <table className="w-full text-sm">
              <thead className="border-b bg-muted/50">
                <tr>
                  <th className="text-left p-3">Participant</th>
                  <th className="text-left p-3">Program</th>
                  <th className="text-left p-3">Status</th>
                  <th className="text-left p-3"></th>
                </tr>
              </thead>
              <tbody>
                {shown.map((c) => (
                  <tr key={c.id} className="border-b">
                    <td className="p-3">{c.name}</td>
                    <td className="p-3">{c.segment ?? "—"}</td>
                    <td className="p-3"><Badge variant="secondary">{c.status ?? "—"}</Badge></td>
                    <td className="p-3 text-right">
                      <Button size="sm" variant="outline" onClick={() => openMutation.mutate(c.id)}
                        disabled={openMutation.isPending && openMutation.variables === c.id}>
                        <Eye className="h-3 w-3 mr-1" /> Open record
                      </Button>
                    </td>
                  </tr>
                ))}
                {shown.length === 0 && (
                  <tr><td colSpan={4} className="p-8 text-center text-muted-foreground">No participants found</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>

      <Dialog open={!!record} onOpenChange={(o) => { if (!o) setRecord(null); }}>
        <DialogContent className="max-w-2xl">
          {record && (
            <>
              <DialogHeader>
                <DialogTitle>{record.name}{record.preferred_name ? ` (${record.preferred_name})` : ""}</DialogTitle>
                <DialogDescription className="flex items-center gap-2 text-destructive">
                  <ShieldAlert className="h-4 w-4" />
                  Consent bypass logged {new Date(record.bypass_logged_at).toLocaleString("en-AU")} — read-only view
                </DialogDescription>
              </DialogHeader>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div><span className="text-muted-foreground">Program: </span>{record.segment ?? "—"}</div>
                <div><span className="text-muted-foreground">Status: </span>{record.status ?? "—"}</div>
                <div><span className="text-muted-foreground">NDIS number: </span>{record.ndis_number_mask ?? "—"}</div>
                <div><span className="text-muted-foreground">Plan management: </span>{record.plan_management_type ?? "—"}</div>
                <div><span className="text-muted-foreground">Support level: </span>{record.support_level ?? "—"}</div>
                <div><span className="text-muted-foreground">Active consents: </span>{record.active_consents}</div>
              </div>
              <div className="border rounded-md overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="border-b bg-muted/50">
                    <tr>
                      <th className="text-left p-2">Consent</th>
                      <th className="text-left p-2">Shared with</th>
                      <th className="text-left p-2">Scope</th>
                      <th className="text-left p-2">Granted</th>
                      <th className="text-left p-2">State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {record.consents.map((c, i) => (
                      <tr key={i} className="border-b">
                        <td className="p-2">{c.consent_type}</td>
                        <td className="p-2">{[c.share_with_kind, c.share_with_name].filter(Boolean).join(" · ") || "—"}</td>
                        <td className="p-2">{scopeText(c.scope)}</td>
                        <td className="p-2">{fmtDate(c.granted_at)}</td>
                        <td className="p-2"><Badge variant={consentState(c) === "Active" ? "default" : "secondary"}>{consentState(c)}</Badge></td>
                      </tr>
                    ))}
                    {record.consents.length === 0 && (
                      <tr><td colSpan={5} className="p-4 text-center text-muted-foreground">No consent records</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="flex justify-end">
                <Button size="sm" variant="outline" onClick={exportRecord} disabled={record.consents.length === 0}>
                  <Download className="h-3 w-3 mr-1" /> Export consents (watermarked CSV)
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
