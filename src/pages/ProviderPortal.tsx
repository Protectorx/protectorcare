import { Fragment, useState } from "react";
import { QueryError } from "@/components/QueryError";
import { useAuth } from "@/contexts/AuthContext";
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "react-router-dom";
import { AppLayout } from "@/components/AppLayout";
import { dbRpc } from "@/integrations/supabase/db";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import ParticipantCareLog from "@/components/entities/ParticipantCareLog";
import ParticipantReports from "@/components/entities/ParticipantReports";
import { supabase } from "@/integrations/supabase/client";
import { Helmet } from "react-helmet-async";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import FamilyRequestsPanel from "@/components/entities/FamilyRequestsPanel";
import { Building2, Users, Loader2, LogOut, ShieldAlert, Banknote, HandCoins } from "lucide-react";
import { SpaceCaseloadCard, SubcontractorSpacePanel } from "@/components/subcontractor/SubcontractorRulePanels";
import { useSubContext } from "@/hooks/use-subcontractor-workspace";

interface Participant {
  allocation_id: string;
  participant_id: string;
  name: string;
  ndis_number: string | null;
  plan_management_type: string | null;
  status: string | null;
  suburb: string | null;
  state: string | null;
  allocated_at: string;
}
interface Provider {
  id: string;
  entity_name: string;
  abn: string | null;
  supplier_type: string;
  status: string;
}
interface Remittance {
  id: string;
  gross_amount: number;
  platform_fee_amount: number;
  platform_fee_pct: number;
  remittance_amount: number;
  status: string;
  created_at: string;
}
interface PortalData {
  provider: Provider | null;
  participants: Participant[];
  remittances?: Remittance[];
}

const AUD = (n: number | null | undefined) =>
  n == null ? "—" : new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n));

// Mask the NDIS number in list views — show only the last 3 digits.
function maskNdis(n: string | null): string {
  if (!n) return "—";
  const s = n.replace(/\s+/g, "");
  return s.length <= 3 ? s : `••••${s.slice(-3)}`;
}

const planLabels: Record<string, string> = {
  self_managed: "Self-managed",
  plan_managed: "Plan-managed",
  ndia_managed: "NDIA-managed",
};

export default function ProviderPortal() {
  const { user, signOut, isLoading: authLoading, tenant, roles } = useAuth();
  const [careLogFor, setCareLogFor] = useState<{ id: string; name: string } | null>(null);
  const spaceCtx = useSubContext();
  // Post-approval subcontractors have their own tenant → render inside the full app shell; pre-approval
  // (tenant-less) providers keep the standalone portal.
  const Shell: any = tenant ? AppLayout : Fragment;

  const { data, isLoading, error } = useQuery<PortalData>({
    queryKey: ["provider-portal", user?.id],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("provider-portal", { body: {} });
      if (error) throw error;
      return data as PortalData;
    },
    enabled: !!user?.id,
  });

  const { data: claims = [], error: claimsError, refetch: refetchClaims } = useQuery({
    queryKey: ["my_subcontractor_claims", user?.id],
    queryFn: async (): Promise<Array<{ id: string; participant_name: string; shift_date: string | null; hours: number | null; service_type: string | null; status: string; remittance_amount: number | null; remittance_status: string | null }>> => {
      const { data, error } = await dbRpc<any[]>("get_my_subcontractor_claims");
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!user?.id,
  });

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!user) return <Navigate to="/login?next=/provider-portal" replace />;
  // An approved subcontractor's owner/managers work in the workspace, which opens on My clients
  // (Desktop design); field workers keep this read-only overview.
  if (tenant && roles.some((r) => r === "company_admin" || r === "manager")) return <Navigate to="/provider-portal/clients" replace />;

  const provider = data?.provider ?? null;
  const participants = data?.participants ?? [];
  const remittances = data?.remittances ?? [];

  return (
    <>
      <Helmet><title>Provider Portal | ProtectorCare</title></Helmet>
      <Shell>
      <div className="p-4 md:p-6 space-y-6 max-w-5xl mx-auto">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Building2 className="h-6 w-6 text-primary" /> Provider Portal
            </h1>
            {provider && (
              <p className="text-sm text-muted-foreground">
                {provider.entity_name}
                {provider.abn ? ` • ABN ${provider.abn}` : ""}
                {" • "}
                <span className="capitalize">{provider.supplier_type.replace("_", " ")}</span>
              </p>
            )}
          </div>
          {!tenant && (
            <Button variant="outline" size="sm" onClick={() => signOut()}>
              <LogOut className="h-4 w-4 mr-1" /> Sign out
            </Button>
          )}
        </div>

        {/* BR-1: an approved subcontractor's PRTCAS-managed space (no own tenant). Renders nothing otherwise. */}
        {!tenant && <SubcontractorSpacePanel />}
        {!tenant && <SpaceCaseloadCard />}
        {!tenant && spaceCtx.data?.mode === "space" && (
          <div className="flex justify-end"><Button asChild size="sm"><Link to="/provider-portal/clients">Open my workspace</Link></Button></div>
        )}

        {isLoading ? (
          <div className="flex justify-center py-16">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </div>
        ) : error ? (
          <Card>
            <CardContent className="py-12 text-center text-sm text-destructive">
              Couldn't load your portal. Please try again shortly.
            </CardContent>
          </Card>
        ) : !provider ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center py-16 text-center gap-3">
              <ShieldAlert className="h-12 w-12 text-muted-foreground" />
              <h2 className="text-lg font-semibold">No provider access</h2>
              <p className="text-muted-foreground max-w-md text-sm">
                Your account isn't linked to a provider. If you deliver services under the
                PRTCAS umbrella, contact PRTCAS to be onboarded.
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-6">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <Users className="h-4 w-4" /> My Participants ({participants.length})
              </CardTitle>
            </CardHeader>
            <CardContent>
              {participants.length === 0 ? (
                <p className="text-center text-sm text-muted-foreground py-10">
                  No participants are currently allocated to you.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Participant</TableHead>
                        <TableHead>NDIS number</TableHead>
                        <TableHead>Plan management</TableHead>
                        <TableHead>Location</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Care log</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {participants.map((p) => (
                        <TableRow key={p.allocation_id}>
                          <TableCell className="font-medium">{p.name}</TableCell>
                          <TableCell className="tabular-nums text-muted-foreground">{maskNdis(p.ndis_number)}</TableCell>
                          <TableCell>
                            {p.plan_management_type ? (planLabels[p.plan_management_type] ?? p.plan_management_type) : "—"}
                          </TableCell>
                          <TableCell className="text-muted-foreground">
                            {[p.suburb, p.state].filter(Boolean).join(", ") || "—"}
                          </TableCell>
                          <TableCell>
                            <Badge variant={p.status === "active" ? "default" : "secondary"}>{p.status ?? "—"}</Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setCareLogFor({ id: p.participant_id, name: p.name })}>Notes</Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          <FamilyRequestsPanel />

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base font-semibold flex items-center gap-2"><HandCoins className="h-4 w-4" /> Delivery claims</CardTitle>
            </CardHeader>
            <CardContent>
              {claimsError ? (
                <QueryError compact what="your delivery claims" error={claimsError} onRetry={() => refetchClaims()} />
              ) : claims.length === 0 ? (
                <p className="text-center text-sm text-muted-foreground py-8">No delivery claims yet. Complete a shift for an engaged participant and it's staged for ProtectorCare to review and remit.</p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader><TableRow>
                      <TableHead>Participant</TableHead><TableHead>Date</TableHead><TableHead>Hours</TableHead>
                      <TableHead>Status</TableHead><TableHead>Your remittance</TableHead>
                    </TableRow></TableHeader>
                    <TableBody>
                      {claims.map((c) => (
                        <TableRow key={c.id}>
                          <TableCell className="font-medium">{c.participant_name}</TableCell>
                          <TableCell className="text-muted-foreground">{c.shift_date || "—"}</TableCell>
                          <TableCell className="tabular-nums">{c.hours ?? "—"}</TableCell>
                          <TableCell><Badge variant={c.status === "authorized" ? "default" : c.status === "rejected" ? "destructive" : "secondary"} className="capitalize">{c.status.replace(/_/g, " ")}</Badge></TableCell>
                          <TableCell className="tabular-nums">{c.remittance_amount != null ? AUD(c.remittance_amount) : "—"}{c.remittance_status ? ` (${c.remittance_status})` : ""}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <Banknote className="h-4 w-4" /> Remittances
              </CardTitle>
            </CardHeader>
            <CardContent>
              {remittances.length === 0 ? (
                <p className="text-center text-sm text-muted-foreground py-10">
                  No remittances yet. When PRTCAS bills supports you've delivered, your 82% share appears here.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Billed</TableHead>
                        <TableHead>Platform fee</TableHead>
                        <TableHead>Your share</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {remittances.map((r) => (
                        <TableRow key={r.id}>
                          <TableCell className="text-muted-foreground">{new Date(r.created_at).toLocaleDateString("en-AU")}</TableCell>
                          <TableCell className="tabular-nums">{AUD(r.gross_amount)}</TableCell>
                          <TableCell className="tabular-nums text-muted-foreground">{r.platform_fee_pct}% · {AUD(r.platform_fee_amount)}</TableCell>
                          <TableCell className="tabular-nums font-medium">{AUD(r.remittance_amount)}</TableCell>
                          <TableCell><Badge variant={r.status === "paid" ? "default" : "secondary"}>{r.status}</Badge></TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
          </div>
        )}
      </div>
      <Dialog open={!!careLogFor} onOpenChange={(o) => { if (!o) setCareLogFor(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Care log — {careLogFor?.name}</DialogTitle></DialogHeader>
          {careLogFor && (
            <div className="space-y-4">
              <ParticipantReports participantId={careLogFor.id} />
              <div className="border-t pt-3"><ParticipantCareLog participantId={careLogFor.id} /></div>
            </div>
          )}
        </DialogContent>
      </Dialog>
      </Shell>
    </>
  );
}
