import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { submitPortalRequest } from "@/lib/portal-requests";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { Helmet } from "react-helmet-async";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Shield, Heart, CalendarDays, Clock, FileText, MessageSquare,
  LogOut, Eye, CheckCircle2, AlertTriangle, User, Star, Users, Send,
} from "lucide-react";
import FamilyVerificationForm from "@/components/client-management/FamilyVerificationForm";
import ChildcarePortalSection from "@/components/family-portal/ChildcarePortalSection";
import FamilyChatWidget from "@/components/family-portal/FamilyChatWidget";
import { format, parseISO } from "date-fns";
import { segmentOf, terminologyFor } from "@/lib/segment-config";

const TOKEN_KEY = "protectorcare_family_token";

/* ─── Token Entry ─── */
function TokenEntry({ onToken }: { onToken: (t: string) => void }) {
  const [token, setToken] = useState("");
  return (
    <Card className="max-w-md w-full">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Shield className="h-4 w-4 text-primary" /> I Have an Access Token
        </CardTitle>
        <CardDescription>Enter the token you received after verification.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Input
          value={token}
          onChange={e => setToken(e.target.value)}
          placeholder="Paste your access token"
          className="font-mono text-xs"
        />
        <Button className="w-full" disabled={!token.trim()} onClick={() => onToken(token.trim())}>
          Access Portal
        </Button>
      </CardContent>
    </Card>
  );
}

/* ─── Family Referrals Tab ─── */
function FamilyReferralsTab({ accessToken, familyUser }: { accessToken: string | null; familyUser: any }) {
  const [form, setForm] = useState({ name: "", phone: "", address: "", notes: "", care_type: "ndis" });
  const [submitted, setSubmitted] = useState(false);

  const submitReferral = useMutation({
    mutationFn: async () => {
      if (!form.name.trim()) throw new Error("Full name is required");
      const { data, error: invErr } = await supabase.functions.invoke("family-portal-feedback", {
        body: {
          ...(accessToken ? { access_token: accessToken } : {}),
          action: "referral",
          referral: {
            name: form.name.trim(),
            phone: form.phone || null,
            address: form.address || null,
            notes: form.notes || null,
            care_type: form.care_type,
          },
        },
      });
      if (invErr || (data as any)?.error) throw new Error((data as any)?.error || invErr?.message || "Failed to submit");
      return data;
    },
    onSuccess: () => {
      toast.success("Referral submitted! The team will follow up.");
      setForm({ name: "", phone: "", address: "", notes: "", care_type: "ndis" });
      setSubmitted(true);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-sm flex items-center gap-2"><Users className="h-4 w-4" /> Refer a New Client</CardTitle>
          <CardDescription>Know someone who could benefit from our care services? Refer them below.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <Label className="text-xs">Care Type *</Label>
            <Select value={form.care_type} onValueChange={v => setForm(p => ({ ...p, care_type: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ndis">NDIS</SelectItem>
                <SelectItem value="aged_care">Aged Care</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Full Name *</Label>
            <Input value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} placeholder="Full name of person being referred" />
          </div>
          <div>
            <Label className="text-xs">Phone</Label>
            <Input value={form.phone} onChange={e => setForm(p => ({ ...p, phone: e.target.value }))} placeholder="Contact phone number" />
          </div>
          <div>
            <Label className="text-xs">Address</Label>
            <Input value={form.address} onChange={e => setForm(p => ({ ...p, address: e.target.value }))} placeholder="Street address" />
          </div>
          <div>
            <Label className="text-xs">Notes</Label>
            <Textarea value={form.notes} onChange={e => setForm(p => ({ ...p, notes: e.target.value }))} placeholder="Any additional information" rows={2} />
          </div>
          <Button onClick={() => submitReferral.mutate()} disabled={!form.name.trim() || submitReferral.isPending} className="w-full">
            {submitReferral.isPending ? "Submitting…" : "Submit Referral"}
          </Button>
          {submitted && (
            <p className="text-xs text-primary text-center">✓ Your referral has been received. Our team will be in touch.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/* ─── Main Family Portal ─── */
export default function FamilyPortal() {
  const { user, signOut } = useAuth();
  const loggedIn = !!user;
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [view, setView] = useState<"landing" | "token" | "verify">("landing");
  const [tab, setTab] = useState("overview");

  // Token flow: a magic-link (?token=…) from the access email takes priority, then
  // fall back to a previously-saved token. The magic link lets the emailed access
  // code open the portal directly.
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("token");
    if (fromUrl) {
      localStorage.setItem(TOKEN_KEY, fromUrl);
      setAccessToken(fromUrl);
      // Strip the token from the URL so it isn't left in history/shared links.
      window.history.replaceState({}, "", window.location.pathname);
      return;
    }
    const saved = localStorage.getItem(TOKEN_KEY);
    if (saved) setAccessToken(saved);
  }, []);

  const handleSetToken = (t: string) => {
    localStorage.setItem(TOKEN_KEY, t);
    setAccessToken(t);
  };

  const handleSignOut = async () => {
    localStorage.removeItem(TOKEN_KEY);
    setAccessToken(null);
    setView("landing");
    if (loggedIn) await signOut();
  };

  // Fetch portal data. Logged-in family members authenticate by JWT (the edge
  // function resolves their linked client); legacy users pass access_token.
  const { data: portalData, isLoading, error } = useQuery({
    queryKey: ["family_portal_data", loggedIn ? user?.id : accessToken],
    queryFn: async () => {
      if (loggedIn) {
        // Ensure this account is linked to its family record (idempotent).
        await (supabase as any).rpc("claim_family_access");
      }
      const { data, error: invErr } = await supabase.functions.invoke("family-portal-data", {
        body: loggedIn ? {} : { access_token: accessToken },
      });
      if (invErr || (data as any)?.error) {
        throw new Error((data as any)?.error || invErr?.message || "Unable to load your portal");
      }
      return data;
    },
    enabled: loggedIn || !!accessToken,
    retry: false,
  });

  // A bad legacy token must not silently reload next visit; clear it. Logged-in
  // users keep their session and see the explicit error state below.
  useEffect(() => {
    if (error && !loggedIn) localStorage.removeItem(TOKEN_KEY);
  }, [error, loggedIn]);

  // Submit feedback
  const submitFeedback = useMutation({
    mutationFn: async ({ shiftId, rating, comment }: { shiftId: string; rating: string; comment: string }) => {
      const { data, error: invErr } = await supabase.functions.invoke("family-portal-feedback", {
        body: { ...(loggedIn ? {} : { access_token: accessToken }), shift_id: shiftId, rating, comment },
      });
      if (invErr || (data as any)?.error) throw new Error((data as any)?.error || invErr?.message || "Failed to submit");
      return data;
    },
    onSuccess: () => toast.success("Feedback submitted. Thank you!"),
    onError: (e: Error) => toast.error(e.message),
  });

  const [feedbackForm, setFeedbackForm] = useState({ shiftId: "", rating: "positive", comment: "" });

  // Read-only portal: families don't edit data — they file a request the care
  // team reviews. Only available once logged in (needs an authenticated tenant).
  const [requestForm, setRequestForm] = useState<{ type: "update_details" | "service" | "additional_hours"; details: string; hours: string }>(
    { type: "update_details", details: "", hours: "" }
  );
  const submitRequest = useMutation({
    mutationFn: async () => {
      const fu = (portalData as any)?.family_user;
      if (!fu?.tenant_id) throw new Error("We couldn't identify your client record");
      if (!requestForm.details.trim() && requestForm.type !== "additional_hours") throw new Error("Please describe your request");
      const payload: Record<string, unknown> =
        requestForm.type === "additional_hours" ? { hours: requestForm.hours }
        : requestForm.type === "service" ? { service: requestForm.details }
        : { fields: { note: requestForm.details } };
      await submitPortalRequest({
        tenantId: fu.tenant_id,
        clientId: fu.client_id ?? null,
        requesterRole: "family",
        requestType: requestForm.type,
        payload,
        message: requestForm.details || `Requested ${requestForm.hours} additional hours/week`,
      });
    },
    onSuccess: () => {
      toast.success("Request submitted — the care team will review it.");
      setRequestForm({ type: "update_details", details: "", hours: "" });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Landing (not logged in and no token)
  if (!loggedIn && !accessToken) {
    return (
      <div className="min-h-screen bg-background">
        <Helmet>
          <title>Family Portal — Protector & Care</title>
          <meta name="description" content="Access your family member's care information, shift history, and schedule." />
        </Helmet>

        {/* Header */}
        <header className="border-b bg-card">
          <div className="mx-auto max-w-3xl px-4 py-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center">
                <Shield className="h-4 w-4 text-primary-foreground" />
              </div>
              <span className="font-bold text-lg text-foreground">Protector & Care</span>
            </div>
            <Badge variant="outline">Family Portal</Badge>
          </div>
        </header>

        <div className="mx-auto max-w-3xl px-4 py-12">
          <div className="text-center mb-8">
            <Heart className="h-12 w-12 text-primary mx-auto mb-4" />
            <h1 className="text-2xl font-bold text-foreground">Family Portal</h1>
            <p className="text-muted-foreground mt-2">
              View your family member's care information, shift history, and upcoming schedule.
            </p>
          </div>

          {view === "landing" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-lg mx-auto">
              <Card className="cursor-pointer hover:border-primary/40 transition-colors" onClick={() => setView("token")}>
                <CardContent className="py-6 text-center">
                  <Shield className="h-8 w-8 text-primary mx-auto mb-2" />
                  <p className="font-medium text-sm">I Have a Token</p>
                  <p className="text-xs text-muted-foreground mt-1">Enter your access token</p>
                </CardContent>
              </Card>
              <Card className="cursor-pointer hover:border-primary/40 transition-colors" onClick={() => setView("verify")}>
                <CardContent className="py-6 text-center">
                  <User className="h-8 w-8 text-primary mx-auto mb-2" />
                  <p className="font-medium text-sm">Request Access</p>
                  <p className="text-xs text-muted-foreground mt-1">Verify your identity</p>
                </CardContent>
              </Card>
            </div>
          )}

          {view === "token" && (
            <div className="flex flex-col items-center gap-4">
              <TokenEntry onToken={handleSetToken} />
              <Button variant="ghost" size="sm" onClick={() => setView("landing")}>← Back</Button>
            </div>
          )}

          {view === "verify" && (
            <div className="space-y-4">
              <FamilyVerificationForm />
              <div className="text-center">
                <Button variant="ghost" size="sm" onClick={() => setView("landing")}>← Back</Button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Invalid/expired token — explicit error state instead of a silent flash of
  // an empty portal followed by a bounce back to the landing screen.
  if (error) {
    return (
      <div className="min-h-screen bg-background">
        <Helmet>
          <title>Family Portal — Protector & Care</title>
        </Helmet>
        <header className="border-b bg-card">
          <div className="mx-auto max-w-3xl px-4 py-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center">
                <Shield className="h-4 w-4 text-primary-foreground" />
              </div>
              <span className="font-bold text-lg text-foreground">Protector & Care</span>
            </div>
            <Badge variant="outline">Family Portal</Badge>
          </div>
        </header>
        <div className="mx-auto max-w-md px-4 py-16">
          <Card className="border-destructive/30">
            <CardContent className="py-10 text-center">
              <AlertTriangle className="h-10 w-10 text-destructive mx-auto mb-4" />
              <h1 className="text-lg font-semibold text-foreground">Invalid or expired token</h1>
              <p className="text-sm text-muted-foreground mt-2">
                We couldn't verify your access token. It may have expired, been revoked, or
                been entered incorrectly.
              </p>
              {(error as Error)?.message && (error as Error).message !== "Invalid token" && (
                <p className="text-xs text-muted-foreground mt-2">{(error as Error).message}</p>
              )}
              <Button className="mt-6" onClick={handleSignOut}>
                Try a different token
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  // Authenticated portal view
  const clients = portalData?.clients || [];
  const shifts = portalData?.shifts || [];
  const schedule = portalData?.schedule || [];
  const carePlans = portalData?.care_plans || [];
  const feedback = portalData?.feedback || [];
  const familyUser = portalData?.family_user;

  const completedShifts = shifts.filter((s: any) => s.status === "completed");

  return (
    <div className="min-h-screen bg-background">
      <Helmet>
        <title>Family Portal — Protector & Care</title>
      </Helmet>

      {/* Header */}
      <header className="border-b bg-card sticky top-0 z-40">
        <div className="mx-auto max-w-4xl px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="h-7 w-7 rounded-lg bg-primary flex items-center justify-center">
              <Shield className="h-3.5 w-3.5 text-primary-foreground" />
            </div>
            <span className="font-bold text-foreground">Protector & Care</span>
            <Badge variant="outline" className="text-[10px]">Family Portal</Badge>
          </div>
          <div className="flex items-center gap-3">
            {familyUser?.family_name && (
              <span className="text-sm text-muted-foreground hidden sm:inline">{familyUser.family_name}</span>
            )}
            <Button variant="outline" size="sm" onClick={handleSignOut}>
              <LogOut className="h-3.5 w-3.5 mr-1" /> Sign Out
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-4xl px-4 py-6 space-y-6">
        {isLoading ? (
          <div className="flex items-center justify-center h-40">
            <div className="animate-spin h-8 w-8 border-2 border-primary border-t-transparent rounded-full" />
          </div>
        ) : portalData?.kind === "childcare" || (portalData?.enrolments && portalData.enrolments.length > 0) ? (
          <ChildcarePortalSection
            accessToken={accessToken}
            enrolments={portalData.enrolments || []}
            dailyReports={portalData.daily_reports || []}
            healthRecords={portalData.health_records || []}
            bookings={portalData.bookings || []}
            attendance={portalData.attendance || []}
            ccsClaims={portalData.ccs_claims || []}
            invoices={portalData.invoices || []}
          />
        ) : (
          <></>
        )}
        {!isLoading && portalData?.kind !== "childcare" && !(portalData?.enrolments?.length > 0) && (
          <>
            {/* existing NDIS / Aged Care render below */}
            {clients.map((c: any) => (
              <Card key={c.id} className="border-primary/20 bg-primary/5">
                <CardContent className="py-4">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div>
                      <h2 className="font-semibold text-lg">{c.name}</h2>
                      <p className="text-sm text-muted-foreground">
                        {familyUser?.relationship && <span className="capitalize">{familyUser.relationship} • </span>}
                        {/* "HCP" named a scheme that closed to new entrants on 2025-11-01 —
                            the programme is Support at Home. */}
                        {`${terminologyFor(segmentOf(c)).program} ${terminologyFor(segmentOf(c)).personTitle}`}
                      </p>
                    </div>
                    <Badge variant={c.status === "active" ? "default" : "secondary"} className="capitalize">{c.status || "active"}</Badge>
                  </div>
                </CardContent>
              </Card>
            ))}

            <Tabs value={tab} onValueChange={setTab}>
              <TabsList className="flex flex-wrap h-auto gap-1 p-1">
                <TabsTrigger value="overview" className="gap-1.5 text-xs">
                  <Eye className="h-3.5 w-3.5" /> Overview
                </TabsTrigger>
                <TabsTrigger value="history" className="gap-1.5 text-xs">
                  <Clock className="h-3.5 w-3.5" /> Shift History
                </TabsTrigger>
                <TabsTrigger value="schedule" className="gap-1.5 text-xs">
                  <CalendarDays className="h-3.5 w-3.5" /> Schedule
                </TabsTrigger>
                <TabsTrigger value="care" className="gap-1.5 text-xs">
                  <FileText className="h-3.5 w-3.5" /> Care Information
                </TabsTrigger>
                <TabsTrigger value="feedback" className="gap-1.5 text-xs">
                  <MessageSquare className="h-3.5 w-3.5" /> Feedback
                </TabsTrigger>
                <TabsTrigger value="referrals" className="gap-1.5 text-xs">
                  <Users className="h-3.5 w-3.5" /> Referrals
                </TabsTrigger>
                {loggedIn && (
                  <TabsTrigger value="requests" className="gap-1.5 text-xs">
                    <Send className="h-3.5 w-3.5" /> Requests
                  </TabsTrigger>
                )}
              </TabsList>

              {/* Overview */}
              <TabsContent value="overview">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <Card>
                    <CardContent className="pt-4 pb-3 text-center">
                      <p className="text-2xl font-bold">{completedShifts.length}</p>
                      <p className="text-xs text-muted-foreground">Completed Shifts</p>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="pt-4 pb-3 text-center">
                      <p className="text-2xl font-bold">{schedule.length}</p>
                      <p className="text-xs text-muted-foreground">Upcoming Shifts</p>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="pt-4 pb-3 text-center">
                      <p className="text-2xl font-bold">{carePlans.length}</p>
                      <p className="text-xs text-muted-foreground">Care Plans</p>
                    </CardContent>
                  </Card>
                </div>
                {schedule.length > 0 && (
                  <Card className="mt-4">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm">Next Scheduled Shift</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="font-medium">{schedule[0].worker_name || "Worker assigned"}</p>
                          <p className="text-sm text-muted-foreground">
                            {schedule[0].shift_date && format(parseISO(schedule[0].shift_date), "EEEE, dd MMMM")}
                            {" • "}{schedule[0].start_time} – {schedule[0].end_time}
                          </p>
                        </div>
                        <Badge variant="secondary">{schedule[0].status}</Badge>
                      </div>
                    </CardContent>
                  </Card>
                )}
              </TabsContent>

              {/* Shift History */}
              <TabsContent value="history">
                {completedShifts.length === 0 ? (
                  <Card><CardContent className="py-12 text-center text-muted-foreground">
                    <Clock className="h-10 w-10 mx-auto mb-3 opacity-50" />
                    <p>No completed shifts yet</p>
                  </CardContent></Card>
                ) : (
                  <Card><CardContent className="p-0">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Date</TableHead>
                          <TableHead>Worker</TableHead>
                          <TableHead>Time</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {/* Attendance only — shift progress notes are clinical and are no longer
                            sent to the family portal (family-portal-data whitelists the fields). */}
                        {completedShifts.map((s: any) => (
                          <TableRow key={s.id}>
                            <TableCell className="text-sm font-medium">
                              {s.shift_date && format(parseISO(s.shift_date), "dd MMM yyyy")}
                            </TableCell>
                            <TableCell className="text-sm">{s.worker_name || "—"}</TableCell>
                            <TableCell className="text-sm">{s.start_time} – {s.end_time}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </CardContent></Card>
                )}
              </TabsContent>

              {/* Schedule */}
              <TabsContent value="schedule">
                {schedule.length === 0 ? (
                  <Card><CardContent className="py-12 text-center text-muted-foreground">
                    <CalendarDays className="h-10 w-10 mx-auto mb-3 opacity-50" />
                    <p>No upcoming shifts scheduled</p>
                    <p className="text-xs mt-1">Your family member's provider will add shifts here.</p>
                  </CardContent></Card>
                ) : (
                  <div className="space-y-3">
                    {schedule.map((s: any, i: number) => (
                      <Card key={s.id || i}>
                        <CardContent className="py-3">
                          <div className="flex items-center justify-between">
                            <div>
                              <p className="font-medium text-sm">
                                {s.shift_date && format(parseISO(s.shift_date), "EEEE, dd MMMM")}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {s.start_time} – {s.end_time} • {s.worker_name || "Worker to be assigned"}
                              </p>
                            </div>
                            <Badge variant="secondary" className="capitalize">{s.status}</Badge>
                          </div>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                )}
              </TabsContent>

              {/* Care Information */}
              <TabsContent value="care">
                {carePlans.length === 0 ? (
                  <Card><CardContent className="py-12 text-center text-muted-foreground">
                    <FileText className="h-10 w-10 mx-auto mb-3 opacity-50" />
                    <p>No care plans uploaded yet</p>
                    <p className="text-xs mt-1">Care plan information will appear here once added by the provider.</p>
                  </CardContent></Card>
                ) : (
                  <div className="space-y-3">
                    {carePlans.map((cp: any) => (
                      <Card key={cp.id}>
                        <CardContent className="py-4">
                          <div className="flex items-center justify-between mb-2">
                            <Badge variant={cp.plan_type === "ndis" ? "default" : "secondary"}>
                              {cp.plan_type === "ndis" ? "NDIS" : cp.plan_type === "aged_care" ? "Aged Care" : cp.plan_type === "childcare" ? "Early Learning" : (cp.plan_type || "NDIS")}
                            </Badge>
                            <Badge variant={cp.status === "active" ? "default" : "outline"} className="capitalize">{cp.status}</Badge>
                          </div>
                          <p className="text-sm text-muted-foreground">
                            {cp.plan_start_date && format(parseISO(cp.plan_start_date), "dd MMM yyyy")}
                            {" → "}
                            {cp.plan_end_date && format(parseISO(cp.plan_end_date), "dd MMM yyyy")}
                          </p>
                          {/* Plan dates + status only. The plan's clinical narrative is not sent to
                              the family portal — ask the provider for the full plan. */}
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                )}
              </TabsContent>

              {/* Feedback */}
              <TabsContent value="feedback">
                <div className="space-y-4">
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-sm flex items-center gap-2">
                        <MessageSquare className="h-4 w-4" /> Submit Feedback
                      </CardTitle>
                      <CardDescription>Let us know about your experience with a recent shift.</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      {completedShifts.length > 0 ? (
                        <>
                          <div>
                            <Label className="text-xs">Select Shift</Label>
                            <select
                              className="w-full border rounded-md px-3 py-2 text-sm bg-background"
                              value={feedbackForm.shiftId}
                              onChange={e => setFeedbackForm(p => ({ ...p, shiftId: e.target.value }))}
                            >
                              <option value="">Choose a shift...</option>
                              {completedShifts.map((s: any) => (
                                <option key={s.id} value={s.id}>
                                  {s.shift_date} — {s.worker_name || "Worker"} ({s.start_time}–{s.end_time})
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <Label className="text-xs">Was support delivered as expected?</Label>
                            <div className="flex gap-2 mt-1">
                              <Button
                                size="sm"
                                variant={feedbackForm.rating === "positive" ? "default" : "outline"}
                                onClick={() => setFeedbackForm(p => ({ ...p, rating: "positive" }))}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5 mr-1" /> Yes
                              </Button>
                              <Button
                                size="sm"
                                variant={feedbackForm.rating === "issue" ? "destructive" : "outline"}
                                onClick={() => setFeedbackForm(p => ({ ...p, rating: "issue" }))}
                              >
                                <AlertTriangle className="h-3.5 w-3.5 mr-1" /> Issue
                              </Button>
                            </div>
                          </div>
                          <div>
                            <Label className="text-xs">Comment</Label>
                            <Textarea
                              value={feedbackForm.comment}
                              onChange={e => setFeedbackForm(p => ({ ...p, comment: e.target.value }))}
                              placeholder="Optional comment"
                              rows={2}
                            />
                          </div>
                          <Button
                            className="w-full"
                            disabled={!feedbackForm.shiftId || submitFeedback.isPending}
                            onClick={() => submitFeedback.mutate(feedbackForm)}
                          >
                            {submitFeedback.isPending ? "Submitting…" : "Submit Feedback"}
                          </Button>
                        </>
                      ) : (
                        <p className="text-sm text-muted-foreground text-center py-4">
                          No completed shifts to provide feedback on yet.
                        </p>
                      )}
                    </CardContent>
                  </Card>

                  {feedback.length > 0 && (
                    <Card>
                      <CardHeader className="pb-2">
                        <CardTitle className="text-sm">Past Feedback</CardTitle>
                      </CardHeader>
                      <CardContent className="p-0">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Date</TableHead>
                              <TableHead>Rating</TableHead>
                              <TableHead>Comment</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {feedback.map((f: any) => (
                              <TableRow key={f.id}>
                                <TableCell className="text-sm">
                                  {f.created_at && format(parseISO(f.created_at), "dd MMM yyyy")}
                                </TableCell>
                                <TableCell>
                                  <Badge variant={f.rating === "positive" ? "default" : "destructive"} className="text-[10px]">
                                    {f.rating === "positive" ? "✓ Yes" : "⚠ Issue"}
                                  </Badge>
                                </TableCell>
                                <TableCell className="text-xs text-muted-foreground">{f.comment || "—"}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </CardContent>
                    </Card>
                  )}
                </div>
              </TabsContent>

              {/* Referrals */}
              <TabsContent value="referrals">
                <FamilyReferralsTab accessToken={accessToken} familyUser={familyUser} />
              </TabsContent>

              {loggedIn && (
                <TabsContent value="requests">
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-sm flex items-center gap-2"><Send className="h-4 w-4" /> Submit a Request</CardTitle>
                      <CardDescription>
                        This portal is read-only. To change details or ask for a service, send a request — the care team reviews and actions it.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <div>
                        <Label className="text-xs">Request type</Label>
                        <Select value={requestForm.type} onValueChange={(v) => setRequestForm((p) => ({ ...p, type: v as any }))}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="update_details">Update a detail</SelectItem>
                            <SelectItem value="service">Request a service</SelectItem>
                            <SelectItem value="additional_hours">Request additional hours</SelectItem>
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
                        <Label className="text-xs">
                          {requestForm.type === "update_details" ? "What should be updated?" : requestForm.type === "service" ? "What service do you need?" : "Notes (optional)"}
                        </Label>
                        <Textarea
                          value={requestForm.details}
                          onChange={(e) => setRequestForm((p) => ({ ...p, details: e.target.value }))}
                          placeholder={requestForm.type === "update_details" ? "e.g. Update the contact phone number to…" : requestForm.type === "service" ? "e.g. Physiotherapy on Tuesdays" : "Any extra context for the team"}
                          rows={3}
                        />
                      </div>
                      <Button className="w-full" disabled={submitRequest.isPending} onClick={() => submitRequest.mutate()}>
                        {submitRequest.isPending ? "Submitting…" : "Submit Request"}
                      </Button>
                    </CardContent>
                  </Card>
                </TabsContent>
              )}
            </Tabs>
          </>
        )}
      </div>
      <FamilyChatWidget loggedIn={loggedIn} accessToken={accessToken} />
    </div>
  );
}
