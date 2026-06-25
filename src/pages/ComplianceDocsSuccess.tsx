import { useEffect, useState } from "react";
import { useSearchParams, Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { CheckCircle2, Download, Loader2, ArrowLeft, Building2 } from "lucide-react";
import { toast } from "sonner";
import { BusinessDetailsForm } from "@/components/BusinessDetailsForm";

export default function ComplianceDocsSuccess() {
  const [params] = useSearchParams();
  const initialEmail = params.get("email") || "";
  const [email, setEmail] = useState(initialEmail);
  const [loading, setLoading] = useState(false);
  const [entitlements, setEntitlements] = useState<any[]>([]);
  const [docs, setDocs] = useState<any[]>([]);
  const [polled, setPolled] = useState(0);

  const lookup = async (em: string) => {
    if (!em) return;
    setLoading(true);
    try {
      const { data: ents } = await supabase
        .from("compliance_doc_entitlements")
        .select("*")
        .ilike("email", em)
        .eq("status", "active")
        .order("created_at", { ascending: false });
      setEntitlements(ents || []);

      const { data: allDocs } = await supabase
        .from("compliance_documents")
        .select("id,title,module,category")
        .eq("is_active", true)
        .order("title");
      setDocs(allDocs || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { if (initialEmail) lookup(initialEmail); }, []);

  // Poll a few times after success in case webhook is still landing
  useEffect(() => {
    if (!initialEmail || entitlements.length > 0 || polled >= 6) return;
    const t = setTimeout(() => { lookup(initialEmail); setPolled(p => p + 1); }, 2500);
    return () => clearTimeout(t);
  }, [polled, entitlements.length, initialEmail]);

  const accessibleDocIds = (() => {
    const set = new Set<string>();
    const hasBoth = entitlements.some(e => e.scope === "bundle_both");
    const hasCore = hasBoth || entitlements.some(e => e.scope === "bundle_core");
    const hasSda  = hasBoth || entitlements.some(e => e.scope === "bundle_sda");
    for (const d of docs) {
      if (hasBoth) set.add(d.id);
      else if (hasCore && (d.module === "core" || d.module === "both")) set.add(d.id);
      else if (hasSda && (d.module === "sda" || d.module === "both")) set.add(d.id);
    }
    for (const e of entitlements) if (e.scope === "document" && e.document_id) set.add(e.document_id);
    return set;
  })();

  const accessibleDocs = docs.filter(d => accessibleDocIds.has(d.id));

  const [needsProfile, setNeedsProfile] = useState(false);

  const download = async (docId: string, title: string) => {
    try {
      const { data, error } = await supabase.functions.invoke("compliance-doc-download", {
        body: { documentId: docId, email },
      });
      if (error) {
        const ctx: any = (error as any)?.context;
        if (ctx?.json) {
          try {
            const body = await ctx.json();
            if (body?.error === "profile_required") { setNeedsProfile(true); return; }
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
            <p className="text-muted-foreground mt-2">Enter the email used at checkout to access your documents.</p>
          </div>

          <Card className="mb-8">
            <CardHeader>
              <CardTitle>Find your documents</CardTitle>
              <CardDescription>We've also emailed a copy of this access link.</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={(e) => { e.preventDefault(); lookup(email); setPolled(0); }} className="flex gap-2">
                <div className="flex-1">
                  <Label htmlFor="email" className="sr-only">Email</Label>
                  <Input id="email" type="email" required placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
                </div>
                <Button type="submit" disabled={loading}>
                  {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Find"}
                </Button>
              </form>
            </CardContent>
          </Card>

          {entitlements.length === 0 && initialEmail && polled < 6 && (
            <p className="text-center text-sm text-muted-foreground"><Loader2 className="inline h-4 w-4 animate-spin mr-2" />Confirming your purchase…</p>
          )}

          {accessibleDocs.length > 0 && (
            <div className="space-y-2">
              <h2 className="text-lg font-semibold mb-3">Your library ({accessibleDocs.length})</h2>
              {accessibleDocs.map((d) => (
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
          )}

          {entitlements.length > 0 && accessibleDocs.length === 0 && (
            <p className="text-center text-sm text-muted-foreground">No documents matched your entitlement.</p>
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
          <BusinessDetailsForm email={email} submitLabel="Save details" onSaved={() => { setNeedsProfile(false); toast.success("Details saved — try the download again"); }} />
        </DialogContent>
      </Dialog>
    </>
  );
}
