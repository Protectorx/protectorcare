import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { submitPortalRequest } from "@/lib/portal-requests";
import { Helmet } from "react-helmet-async";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Shield, LogOut, CalendarDays, Send, Eye, AlertTriangle, FileText } from "lucide-react";
import { toast } from "sonner";
import { format, parseISO } from "date-fns";
import { Link } from "react-router-dom";
import MessagingLauncher from "@/components/MessagingLauncher";

export default function ClientPortal() {
  const { user, signOut } = useAuth();
  const [tab, setTab] = useState("overview");
  const [requestForm, setRequestForm] = useState<{ type: "additional_hours" | "service" | "update_details"; details: string; hours: string }>(
    { type: "additional_hours", details: "", hours: "" }
  );

  const { data, isLoading, error } = useQuery({
    queryKey: ["client_portal", user?.id],
    queryFn: async () => {
      await (supabase as any).rpc("claim_client_access");
      const { data: clientRows } = await supabase
        .from("clients")
        .select("id, name, segment, status, ndis_number_mask, tenant_id")
        .limit(1);
      const client = (clientRows as any)?.[0];
      if (!client) throw new Error("No client record is linked to your account yet. Please contact your provider.");
      const today = new Date().toISOString().split("T")[0];
      const { data: shifts } = await supabase
        .from("client_shifts")
        .select("id, shift_date, start_time, end_time, status")
        .gte("shift_date", today)
        .in("status", ["scheduled", "approved"])
        .order("shift_date", { ascending: true })
        .limit(20);
      const { data: carePlans } = await supabase
        .from("care_plans")
        .select("id, plan_type, status, plan_start_date, plan_end_date")
        .order("plan_start_date", { ascending: false })
        .limit(5);
      return { client, shifts: shifts || [], carePlans: carePlans || [] };
    },
    enabled: !!user,
    retry: false,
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
          <span className="font-bold text-lg text-foreground">ProtectorCare</span>
          <Badge variant="outline">Client Portal</Badge>
        </div>
        {user && <Button variant="outline" size="sm" onClick={handleSignOut}><LogOut className="h-3.5 w-3.5 mr-1" /> Sign Out</Button>}
      </div>
    </header>
  );

  if (!user) {
    return (
      <div className="min-h-screen bg-background">
        <Helmet><title>Client Portal — ProtectorCare</title></Helmet>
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
        <Helmet><title>Client Portal — ProtectorCare</title></Helmet>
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
      <Helmet><title>Client Portal — ProtectorCare</title></Helmet>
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
                    {client?.segment === "ndis" ? "NDIS Participant" : client?.segment === "aged_care" ? "Aged Care (HCP)" : "Client"}
                    {client?.ndis_number_mask && <> · {client.ndis_number_mask}</>}
                  </p>
                </div>
                <Badge variant={client?.status === "active" ? "default" : "secondary"} className="capitalize">{client?.status || "active"}</Badge>
              </CardContent>
            </Card>

            <Tabs value={tab} onValueChange={setTab}>
              <TabsList>
                <TabsTrigger value="overview" className="gap-1.5 text-xs"><Eye className="h-3.5 w-3.5" /> Overview</TabsTrigger>
                <TabsTrigger value="requests" className="gap-1.5 text-xs"><Send className="h-3.5 w-3.5" /> Requests</TabsTrigger>
              </TabsList>

              <TabsContent value="overview" className="space-y-4">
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
      <MessagingLauncher />
    </div>
  );
}
