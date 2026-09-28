import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useAuth } from "@/contexts/AuthContext";
import { submitPortalRequest } from "@/lib/portal-requests";
import { SpeakUpLinks } from "@/components/SpeakUpLinks";
import ProviderChoicePanel from "@/components/ProviderChoicePanel";
import { Helmet } from "react-helmet-async";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Shield, LogOut, CalendarDays, Send, Eye, AlertTriangle, FileText, Users, Building2 } from "lucide-react";
import { toast } from "sonner";
import { format, parseISO } from "date-fns";
import { Link } from "react-router-dom";
import MessagingLauncher from "@/components/MessagingLauncher";
import { segmentOf, terminologyFor } from "@/lib/segment-config";

const kindLabel = (k: string) => (k === "pm" ? "Plan manager" : k === "sc" ? "Support coordinator" : "Provider");

type ParticipantSubmission = {
  kind: "reimbursement" | "plan_review";
  id: string;
  status: string | null;
  amount_cents: number | null;
  created_at: string;
  doc_name: string | null;
  scan_status: string | null;
};

// Honest wording for the AV quarantine states — a participant should never see raw scanner jargon,
// but should also never be told a document is fine when it isn't. No upload → no attachment line.
const attachmentLabel = (scan: string | null): string | null => {
  if (!scan) return null;
  if (scan === "clean") return "Attachment received";
  if (scan === "pending") return "Attachment being checked";
  if (scan === "infected") return "Attachment blocked by security scan";
  return "Attachment couldn't be checked — your provider will follow up";
};

export default function ClientPortal() {
  const { user, signOut } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState("overview");
  const [pendingDisengage, setPendingDisengage] = useState<{ entity_id: string; name: string } | null>(null);
  const [requestForm, setRequestForm] = useState<{ type: "additional_hours" | "service" | "update_details"; details: string; hours: string }>(
    { type: "additional_hours", details: "", hours: "" }
  );

  const { data, isLoading, error } = useQuery({
    queryKey: ["client_portal", user?.id],
    queryFn: async () => {
      await (supabase as any).rpc("claim_client_access");
      const { data: clientRows, error } = await supabase
        .from("clients")
        .select("id, name, segment, status, ndis_number_mask, aged_care_number_mask, tenant_id")
        .limit(1);
      if (error) throw error;
      const client = (clientRows as any)?.[0];
      if (!client) throw new Error("No client record is linked to your account yet. Please contact your provider.");
      const today = new Date().toISOString().split("T")[0];
      const { data: shifts, error: error2 } = await supabase
        .from("client_shifts")
        .select("id, shift_date, start_time, end_time, status")
        .gte("shift_date", today)
        .in("status", ["scheduled", "approved"])
        .order("shift_date", { ascending: true })
        .limit(20);
      if (error2) throw error2;
      const { data: carePlans, error: error3 } = await supabase
        .from("care_plans")
        .select("id, plan_type, status, plan_start_date, plan_end_date")
        .order("plan_start_date", { ascending: false })
        .limit(5);
      if (error3) throw error3;
      return { client, shifts: shifts || [], carePlans: carePlans || [] };
    },
    enabled: !!user,
    retry: false,
  });

  // Read-back of what the participant has lodged. The portal used to be submit-only: you could file
  // a reimbursement claim or a plan-review request and then had no way to see whether it arrived,
  // let alone what happened to it. Self-scoped RPC — resolves the subject from auth.uid(), no id
  // parameter to tamper with.
  const { data: submissions = [] } = useQuery({
    queryKey: ["client_portal_submissions", user?.id],
    queryFn: async (): Promise<ParticipantSubmission[]> => {
      const { data: rows, error } = await (supabase as any).rpc("get_my_participant_submissions");
      if (error) throw new Error(error.message);
      return (rows as ParticipantSubmission[]) ?? [];
    },
    enabled: !!user,
  });

  const { data: subs = [] } = useQuery({
    queryKey: ["client_portal_subs", user?.id],
    queryFn: async () => {
      const { data: rows, error } = await (supabase as any).rpc("list_participant_subcontractors");
      if (error) throw error;
      return (rows as Array<{ entity_id: string | null; source: string; name: string; kind: string }>) || [];
    },
    enabled: !!user,
  });

  const disengage = useMutation({
    mutationFn: async (entityId: string) => {
      const client = (data as any)?.client;
      if (!client?.id) throw new Error("We couldn't identify your record");
      const { error } = await (supabase as any).rpc("disengage_subcontractor", { _participant_id: client.id, _entity_id: entityId });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client_portal_subs"] });
      toast.success("Done — they can no longer see you or your details.");
      setPendingDisengage(null);
    },
    onError: (e: Error) => { toast.error(e.message); setPendingDisengage(null); },
  });

  const submitRequest = useMutation({
    mutationFn: async () => {
      const client = (data as any)?.client;
      if (!client?.tenant_id) throw new Error("We couldn't identify your record");
      if (requestForm.type !== "additional_hours" && !requestForm.details.trim()) throw new Error("Please describe your request");
      const payload: Record<string, unknown> =
        requestForm.type === "additional_hours" ? { hours: requestForm.hours }
        : requestForm.type === "service" ? { service: requestForm.details }
        : { fields: { note: requestForm.details } };
      await submitPortalRequest({
        tenantId: client.tenant_id,
        clientId: client.id,
        requesterRole: "client",
        requestType: requestForm.type,
        payload,
        message: requestForm.details || `Requested ${requestForm.hours} additional hours/week`,
      });
    },
    onSuccess: () => {
      toast.success("Request submitted — your provider will review it.");
      setRequestForm({ type: "additional_hours", details: "", hours: "" });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const handleSignOut = async () => { await signOut(); };

  const Header = (
    <header className="border-b bg-card">
      <div className="mx-auto max-w-3xl px-4 py-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center">
            <Shield className="h-4 w-4 text-primary-foreground" />
          </div>
          <span className="font-bold text-lg text-foreground">Protector & Care</span>
          <Badge variant="outline">Client Portal</Badge>
        </div>
        {user && <Button variant="outline" size="sm" onClick={handleSignOut}><LogOut className="h-3.5 w-3.5 mr-1" /> Sign Out</Button>}
      </div>
    </header>
  );

  if (!user) {
    return (
      <div className="min-h-screen bg-background">
        <Helmet><title>Client Portal — Protector & Care</title></Helmet>
        {Header}
        <div className="mx-auto max-w-md px-4 py-16 text-center space-y-4">
          <h1 className="text-lg font-semibold">Please sign in</h1>
          <p className="text-sm text-muted-foreground">Sign in with the account your provider set up for you.</p>
          <Button asChild><Link to="/login">Go to sign in</Link></Button>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-background">
        <Helmet><title>Client Portal — Protector & Care</title></Helmet>
        {Header}
        <div className="mx-auto max-w-md px-4 py-16">
          <Card className="border-destructive/30">
            <CardContent className="py-10 text-center">
              <AlertTriangle className="h-10 w-10 text-destructive mx-auto mb-4" />
              <h1 className="text-lg font-semibold text-foreground">Can't load your portal</h1>
              <p className="text-sm text-muted-foreground mt-2">{(error as Error).message}</p>
              <Button className="mt-6" onClick={handleSignOut}>Sign out</Button>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  const client = (data as any)?.client;
  const shifts = (data as any)?.shifts || [];
  const carePlans = (data as any)?.carePlans || [];

  return (
    <div className="min-h-screen bg-background">
      <Helmet><title>Client Portal — Protector & Care</title></Helmet>
      {Header}
      <div className="mx-auto max-w-4xl px-4 py-6 space-y-6">
        {isLoading ? (
          <div className="flex items-center justify-center h-40">
            <div className="animate-spin h-8 w-8 border-2 border-primary border-t-transparent rounded-full" />
          </div>
        ) : (
          <>
            <Card className="border-primary/20 bg-primary/5">
              <CardContent className="py-4 flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h2 className="font-semibold text-lg">{client?.name}</h2>
                  <p className="text-sm text-muted-foreground">
                    {/* "HCP" named a scheme that closed to new entrants on 2025-11-01.
                        The programme is Support at Home — read it from the segment layer. */}
                    {client?.segment
                      ? `${terminologyFor(segmentOf(client)).program} ${terminologyFor(segmentOf(client)).personTitle}`
                      : "Client"}
                    {segmentOf(client ?? null) === "aged_care"
                      ? client?.aged_care_number_mask && <> · {client.aged_care_number_mask}</>
                      : client?.ndis_number_mask && <> · {client.ndis_number_mask}</>}
                  </p>
                </div>
                <Badge variant={client?.status === "active" ? "default" : "secondary"} className="capitalize">{client?.status || "active"}</Badge>
              </CardContent>
            </Card>

            <Tabs value={tab} onValueChange={setTab}>
              <TabsList>
                <TabsTrigger value="overview" className="gap-1.5 text-xs"><Eye className="h-3.5 w-3.5" /> Overview</TabsTrigger>
                <TabsTrigger value="requests" className="gap-1.5 text-xs"><Send className="h-3.5 w-3.5" /> Requests</TabsTrigger>
                <TabsTrigger value="submissions" className="gap-1.5 text-xs"><FileText className="h-3.5 w-3.5" /> Claims &amp; reviews</TabsTrigger>
              </TabsList>

              <TabsContent value="overview" className="space-y-4">
                {/* Provider options the coordinator has offered but the participant hasn't answered
                    yet sit ABOVE the current-providers list — it's the one thing here awaiting them. */}
                <ProviderChoicePanel />
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm flex items-center gap-2"><Users className="h-4 w-4" /> Your providers &amp; coordinators</CardTitle>
                    <CardDescription>The businesses currently supporting you. If you stop working with one, they immediately lose access to you and your details.</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {subs.length === 0 ? (
                      <p className="text-sm text-muted-foreground py-1">No providers or coordinators are currently engaged.</p>
                    ) : (
                      <div className="space-y-2">
                        {subs.map((s) => (
                          <div key={(s.entity_id || s.name) + s.kind} className="flex items-center justify-between gap-3 text-sm border-b border-border/50 pb-2 last:border-0">
                            <div className="min-w-0 flex items-center gap-2">
                              <Building2 className="h-4 w-4 text-muted-foreground shrink-0" />
                              <span className="font-medium truncate">{s.name}</span>
                              <Badge variant="outline" className="capitalize shrink-0">{kindLabel(s.kind)}</Badge>
                            </div>
                            {s.entity_id ? (
                              <Button variant="outline" size="sm" className="text-destructive shrink-0" onClick={() => setPendingDisengage({ entity_id: s.entity_id!, name: s.name })}>
                                Stop working with
                              </Button>
                            ) : (
                              <span className="text-xs text-muted-foreground shrink-0">Managed by PRTCAS</span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><CalendarDays className="h-4 w-4" /> Upcoming support</CardTitle></CardHeader>
                  <CardContent>
                    {shifts.length === 0 ? (
                      <p className="text-sm text-muted-foreground py-2">No upcoming shifts scheduled.</p>
                    ) : (
                      <div className="space-y-2">
                        {shifts.map((s: any) => (
                          <div key={s.id} className="flex items-center justify-between text-sm border-b border-border/50 pb-2 last:border-0">
                            <span className="font-medium">{s.shift_date && format(parseISO(s.shift_date), "EEE, dd MMM")}</span>
                            <span className="text-muted-foreground">{s.start_time} – {s.end_time}</span>
                            <Badge variant="secondary" className="capitalize">{s.status}</Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
                {carePlans.length > 0 && (
                  <Card>
                    <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><FileText className="h-4 w-4" /> Care plans</CardTitle></CardHeader>
                    <CardContent className="space-y-2">
                      {carePlans.map((cp: any) => (
                        <div key={cp.id} className="flex items-center justify-between text-sm">
                          <Badge variant="outline" className="capitalize">{cp.plan_type || "plan"}</Badge>
                          <span className="text-muted-foreground">
                            {cp.plan_start_date && format(parseISO(cp.plan_start_date), "dd MMM yyyy")}
                            {cp.plan_end_date && <> → {format(parseISO(cp.plan_end_date), "dd MMM yyyy")}</>}
                          </span>
                          <Badge variant={cp.status === "active" ? "default" : "outline"} className="capitalize">{cp.status}</Badge>
                        </div>
                      ))}
                    </CardContent>
                  </Card>
                )}
                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><FileText className="h-4 w-4" /> Claims &amp; plan review</CardTitle>
                    <CardDescription>Submit a reimbursement claim or apply for a plan review / reassessment — attach any documents and we'll link them to your record.</CardDescription></CardHeader>
                  <CardContent className="flex flex-wrap gap-2">
                    <Button asChild variant="outline" size="sm"><Link to="/reimbursement">Submit a reimbursement claim</Link></Button>
                    <Button asChild variant="outline" size="sm"><Link to="/request-plan-review">Apply for a plan review</Link></Button>
                  </CardContent>
                </Card>
                <SpeakUpLinks className="mt-2" />
              </TabsContent>

              <TabsContent value="submissions">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-sm flex items-center gap-2"><FileText className="h-4 w-4" /> Your claims &amp; plan reviews</CardTitle>
                    <CardDescription>Everything you've lodged, and where it's up to. Your provider reviews each one.</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {submissions.length === 0 ? (
                      <div className="space-y-3 py-1">
                        <p className="text-sm text-muted-foreground">You haven't lodged anything yet.</p>
                        <div className="flex flex-wrap gap-2">
                          <Button asChild variant="outline" size="sm"><Link to="/reimbursement">Submit a reimbursement claim</Link></Button>
                          <Button asChild variant="outline" size="sm"><Link to="/request-plan-review">Apply for a plan review</Link></Button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {submissions.map((s) => {
                          const attachment = attachmentLabel(s.scan_status);
                          return (
                            <div key={s.kind + s.id} className="flex items-start justify-between gap-3 text-sm border-b border-border/50 pb-2 last:border-0">
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-medium">
                                    {s.kind === "reimbursement" ? "Reimbursement claim" : "Plan review request"}
                                  </span>
                                  {s.amount_cents != null && (
                                    <span className="tabular-nums text-muted-foreground">
                                      ${(s.amount_cents / 100).toFixed(2)}
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                  Lodged {format(parseISO(s.created_at), "dd MMM yyyy")}
                                  {s.doc_name ? ` · ${s.doc_name}` : ""}
                                </p>
                                {attachment && <p className="text-[11px] text-muted-foreground mt-0.5">{attachment}</p>}
                              </div>
                              <Badge variant={s.status === "approved" || s.status === "paid" ? "default" : "secondary"} className="capitalize shrink-0">
                                {(s.status || "received").replace(/_/g, " ")}
                              </Badge>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="requests">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-sm flex items-center gap-2"><Send className="h-4 w-4" /> Request hours or a service</CardTitle>
                    <CardDescription>Ask your provider for additional support hours, a new service, or a detail update. They'll review and action it.</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div>
                      <Label className="text-xs">Request type</Label>
                      <Select value={requestForm.type} onValueChange={(v) => setRequestForm((p) => ({ ...p, type: v as any }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="additional_hours">Additional hours</SelectItem>
                          <SelectItem value="service">A service</SelectItem>
                          <SelectItem value="update_details">Update a detail</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    {requestForm.type === "additional_hours" && (
                      <div>
                        <Label className="text-xs">Hours per week</Label>
                        <Input type="number" min="1" value={requestForm.hours} onChange={(e) => setRequestForm((p) => ({ ...p, hours: e.target.value }))} placeholder="e.g. 4" />
                      </div>
                    )}
                    <div>
                      <Label className="text-xs">{requestForm.type === "additional_hours" ? "Notes (optional)" : requestForm.type === "service" ? "What service do you need?" : "What should be updated?"}</Label>
                      <Textarea value={requestForm.details} onChange={(e) => setRequestForm((p) => ({ ...p, details: e.target.value }))} rows={3}
                        placeholder={requestForm.type === "service" ? "e.g. Physiotherapy on Tuesdays" : requestForm.type === "update_details" ? "e.g. Update my contact phone number to…" : "Any extra context"} />
                    </div>
                    <Button className="w-full" disabled={submitRequest.isPending} onClick={() => submitRequest.mutate()}>
                      {submitRequest.isPending ? "Submitting…" : "Submit Request"}
                    </Button>
                  </CardContent>
                </Card>
              </TabsContent>
            </Tabs>
          </>
        )}
      </div>
      <AlertDialog open={!!pendingDisengage} onOpenChange={(o) => !o && setPendingDisengage(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Stop working with {pendingDisengage?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              They will immediately lose access to your details, your plan and budget, and anyone connected to your care (including any family-portal access they manage for you). You can be re-engaged later if you choose. This does not affect your other providers.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep them</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => pendingDisengage && disengage.mutate(pendingDisengage.entity_id)}
            >
              Yes, stop working with them
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <MessagingLauncher />
    </div>
  );
}
