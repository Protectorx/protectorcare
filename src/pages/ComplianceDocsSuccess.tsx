import { useEffect, useState } from "react";
import { useSearchParams, Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { CheckCircle2, Download, Loader2, ArrowLeft, Building2, Mail } from "lucide-react";
import { toast } from "sonner";
import { BusinessDetailsForm } from "@/components/BusinessDetailsForm";

interface AccessibleDoc { id: string; title: string; module: string; category: string }

// Token lasts 24h server-side; keep it in sessionStorage so the profile dialog
// and page refreshes don't force re-verification within the tab.
const SS_KEY = "compliance_access";

export default function ComplianceDocsSuccess() {
  const [params] = useSearchParams();
  const initialEmail = params.get("email") || "";
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code" | "ready">("email");
  const [token, setToken] = useState<string | null>(null);
  const [docs, setDocs] = useState<AccessibleDoc[]>([]);
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [needsProfile, setNeedsProfile] = useState(false);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(SS_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        if (s?.token) { setToken(s.token); setEmail(s.email || initialEmail); setDocs(s.docs || []); setStep("ready"); }
      }
    } catch { /* ignore */ }
  }, []);

  const requestCode = async () => {
    if (!email || !/.+@.+\..+/.test(email)) { toast.error("Enter the email used at checkout"); return; }
    setSending(true);
    try {
      const { error } = await supabase.functions.invoke("compliance-verify-email", {
        body: { action: "request", email },
      });
      if (error) throw new Error(error.message);
      // Response is identical whether or not a code was sent (anti-enumeration),
      // so always advance to the code step.
      setStep("code");
      toast.success("If that email has purchases, a 6-digit code is on its way.");
    } catch (e: any) {
      toast.error(e.message || "Could not send code");
    } finally {
      setSending(false);
    }
  };

  const verifyCode = async () => {
    if (!/^\d{6}$/.test(code)) { toast.error("Enter the 6-digit code"); return; }
    setVerifying(true);
    try {
      const { data, error } = await supabase.functions.invoke("compliance-verify-email", {
        body: { action: "verify", email, code },
      });
      if (error) throw new Error(error.message);
      if (!data?.ok || !data?.token) {
        const reason = data?.reason;
        if (reason === "wrong_code") throw new Error(`Incorrect code. ${data.remaining_attempts ?? 0} attempts left.`);
        if (reason === "locked") throw new Error("Too many attempts. Please try again later.");
        if (reason === "expired" || reason === "no_code") throw new Error("That code expired — request a new one.");
        throw new Error("Verification failed");
      }
      const accessibleDocs: AccessibleDoc[] = data.documents || [];
      setToken(data.token);
      setDocs(accessibleDocs);
      setStep("ready");
      try { sessionStorage.setItem(SS_KEY, JSON.stringify({ token: data.token, email, docs: accessibleDocs })); } catch { /* ignore */ }
    } catch (e: any) {
      toast.error(e.message || "Verification failed");
    } finally {
      setVerifying(false);
    }
  };

  const reset = () => {
    setToken(null); setDocs([]); setCode(""); setStep("email");
    try { sessionStorage.removeItem(SS_KEY); } catch { /* ignore */ }
  };

  const download = async (docId: string, title: string) => {
    if (!token) return;
    try {
      const { data, error } = await supabase.functions.invoke("compliance-doc-download", {
        body: { documentId: docId, token },
      });
      if (error) {
        const ctx: any = (error as any)?.context;
        if (ctx?.json) {
          try {
            const body = await ctx.json();
            if (body?.error === "profile_required") { setNeedsProfile(true); return; }
            if (body?.error === "unauthorized") { toast.error("Your session expired — verify your email again."); reset(); return; }
            throw new Error(body?.error || error.message || "Download failed");
          } catch { throw new Error(error.message || "Download failed"); }
        }
        throw new Error(error.message || "Download failed");
      }
      if (data instanceof Blob) {
        const url = URL.createObjectURL(data);
        const a = document.createElement("a");
        a.href = url; a.download = `${title.replace(/[^a-zA-Z0-9]/g, "_")}.pdf`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } else if ((data as any)?.url) {
        window.open((data as any).url, "_blank");
      } else if ((data as any)?.error === "profile_required") {
        setNeedsProfile(true);
      } else {
        throw new Error("Download failed");
      }
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  return (
    <>
      <Helmet><title>Your Compliance Documents | ProtectorCare</title></Helmet>
      <div className="min-h-screen bg-background">
        <header className="border-b bg-card">
          <div className="mx-auto max-w-4xl px-4 py-4 flex items-center justify-between">
            <Link to="/compliance-docs" className="flex items-center gap-2 text-muted-foreground hover:text-foreground">
              <ArrowLeft className="h-4 w-4" /> Back to library
            </Link>
          </div>
        </header>

        <div className="mx-auto max-w-4xl px-4 py-10">
          <div className="text-center mb-8">
            <div className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 mb-3">
              <CheckCircle2 className="h-6 w-6 text-primary" />
            </div>
            <h1 className="text-3xl font-bold">Thanks — your purchase is confirmed</h1>
            <p className="text-muted-foreground mt-2">Verify the email used at checkout to access your documents.</p>
          </div>

          {step !== "ready" && (
            <Card className="mb-8 max-w-md mx-auto">
              <CardHeader>
                <CardTitle>{step === "email" ? "Verify your email" : "Enter your code"}</CardTitle>
                <CardDescription>
                  {step === "email"
                    ? "We'll email a 6-digit code to confirm it's you."
                    : <>We sent a 6-digit code to <strong>{email}</strong>. It expires in 10 minutes.</>}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {step === "email" ? (
                  <form onSubmit={(e) => { e.preventDefault(); requestCode(); }} className="flex gap-2">
                    <div className="flex-1">
                      <Label htmlFor="email" className="sr-only">Email</Label>
                      <Input id="email" type="email" required placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
                    </div>
                    <Button type="submit" disabled={sending} className="gap-1.5">
                      {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />} Send code
                    </Button>
                  </form>
                ) : (
                  <div className="space-y-3">
                    <form onSubmit={(e) => { e.preventDefault(); verifyCode(); }} className="flex gap-2">
                      <div className="flex-1">
                        <Label htmlFor="code" className="sr-only">6-digit code</Label>
                        <Input id="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                          placeholder="123456" value={code}
                          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} />
                      </div>
                      <Button type="submit" disabled={verifying}>
                        {verifying ? <Loader2 className="h-4 w-4 animate-spin" /> : "Verify"}
                      </Button>
                    </form>
                    <div className="flex justify-between text-sm">
                      <button type="button" className="text-muted-foreground hover:text-foreground" onClick={reset}>Use a different email</button>
                      <button type="button" className="text-muted-foreground hover:text-foreground" onClick={requestCode} disabled={sending}>Resend code</button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {step === "ready" && (
            <>
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-lg font-semibold">Your library ({docs.length})</h2>
                <button type="button" className="text-sm text-muted-foreground hover:text-foreground" onClick={reset}>
                  Not {email}? Switch
                </button>
              </div>
              {docs.length > 0 ? (
                <div className="space-y-2">
                  {docs.map((d) => (
                    <div key={d.id} className="flex items-center justify-between p-3 rounded-lg border bg-card">
                      <div>
                        <p className="font-medium text-sm">{d.title}</p>
                        <p className="text-xs text-muted-foreground uppercase">{d.module} · {d.category}</p>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => download(d.id, d.title)} className="gap-1.5">
                        <Download className="h-4 w-4" /> Download
                      </Button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-center text-sm text-muted-foreground">No documents matched your entitlement yet. If you just paid, give it a minute and switch back in.</p>
              )}
            </>
          )}
        </div>
      </div>

      <Dialog open={needsProfile} onOpenChange={setNeedsProfile}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Building2 className="h-5 w-5" /> Complete your business details</DialogTitle>
            <DialogDescription>
              You opted for pre-filled documents. Add your business details once and every download will be personalised automatically.
            </DialogDescription>
          </DialogHeader>
          <BusinessDetailsForm email={email} token={token ?? undefined} submitLabel="Save details" onSaved={() => { setNeedsProfile(false); toast.success("Details saved — try the download again"); }} />
        </DialogContent>
      </Dialog>
    </>
  );
}
